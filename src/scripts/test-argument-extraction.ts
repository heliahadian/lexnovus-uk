#!/usr/bin/env ts-node
/**
 * Simple test script for argument extraction - reads directly from JSONL
 * No database required.
 *
 * Usage: npx ts-node src/scripts/test-argument-extraction.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { OpenAI } from 'openai';
import { ArgumentChunkingStrategy } from '../ai/argument-chunking-strategy';
import { ArgumentDeduplicator } from '../ai/argument-deduplicator';
import { UKLegalPrompts } from '../ai/uk-legal-prompts';
import { Logger } from '../utils/logger';
import {
  normalizeOutcome,
  normalizeDoctrine,
  normalizeStatute,
  normalizeJudgeName,
  normalizeArgumentType,
  normalizePartyType,
} from '../utils/normalize-legal-terms';

// Load environment variables from config/.env
dotenv.config({ path: path.join(__dirname, '../../config/.env') });

const logger = new Logger('TestArgumentExtraction');

interface UKCase {
  neutralCitation: string;
  caseName: string;
  court: string;
  judgmentDate: string;
  fullText: string;
  judges: string[];
  legalAreas?: string[];
  parties?: { appellant?: string; respondent?: string; claimant?: string; defendant?: string };
  casesCited?: string[];
  statutesCited?: string[];
}

async function loadCasesFromJsonl(filePath: string, limit: number): Promise<UKCase[]> {
  const content = await fs.promises.readFile(filePath, 'utf-8');
  const lines = content.split('\n').filter(line => line.trim());

  return lines.slice(0, limit).map(line => {
    const parsed = JSON.parse(line);
    return {
      neutralCitation: parsed.neutralCitation,
      caseName: parsed.caseName,
      court: parsed.court,
      judgmentDate: parsed.judgmentDate,
      fullText: parsed.fullText,
      judges: parsed.judges || [],
      legalAreas: parsed.legalAreas || [],
      parties: parsed.parties || {},
      casesCited: parsed.casesCited || [],
      statutesCited: parsed.statutesCited || [],
    };
  });
}

async function extractArgumentsFromCase(
  openai: OpenAI,
  prompts: UKLegalPrompts,
  chunker: ArgumentChunkingStrategy,
  case_: UKCase,
  model: string
): Promise<{
  arguments: any[];
  tokenUsage: { prompt: number; completion: number; total: number };
  processingTimeMs: number;
}> {
  const startTime = Date.now();
  let totalTokens = { prompt: 0, completion: 0, total: 0 };
  const allArguments: any[] = [];

  // Full document chunking - process entire case text
  const chunks = chunker.chunk(case_.fullText);
  logger.info(`Case ${case_.neutralCitation}: ${case_.fullText.length} chars → ${chunks.length} chunks`);

  // Process chunks in BATCHES for rate limiting (5 concurrent max)
  const systemPrompt = prompts.getSystemPrompt();
  const BATCH_SIZE = 5;
  const allResults: { arguments: any[]; tokens: { prompt: number; completion: number; total: number } }[] = [];

  for (let batchStart = 0; batchStart < chunks.length; batchStart += BATCH_SIZE) {
    const batchChunks = chunks.slice(batchStart, batchStart + BATCH_SIZE);

    const batchPromises = batchChunks.map(async (chunk, batchIdx) => {
      const i = batchStart + batchIdx;
    const chunkText = typeof chunk === 'string' ? chunk : chunk.text;
    const userPrompt = prompts.createArgumentExtractionPrompt(chunkText, {
      neutralCitation: case_.neutralCitation,
      caseName: case_.caseName,
      court: case_.court,
      judgmentDate: new Date(case_.judgmentDate),
      judges: case_.judges,
      legalAreas: case_.legalAreas,
    } as any);

    try {
      const response = await openai.chat.completions.create({
        model: model,
        messages: [
          { role: 'system', content: systemPrompt + '\n\nIMPORTANT: Respond ONLY with valid JSON. No markdown, no explanation.' },
          { role: 'user', content: `Extract arguments from this UK court judgment:\n\n${userPrompt}` },
        ],
        max_tokens: 8000,  // Increased to prevent truncation
        temperature: 0.1,
      });

      let content = response.choices[0]?.message?.content;
      let extractedArgs: any[] = [];
      if (content) {
        content = content.trim();

        // LLM often adds preamble text before JSON - extract just the JSON part
        // Look for JSON object starting with { or array starting with [
        const jsonMatch = content.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
        if (jsonMatch) {
          content = jsonMatch[1];
        }

        // Strip markdown code blocks if present (Groq/Llama wraps JSON in ```json ... ```)
        if (content.startsWith('```')) {
          content = content.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```\s*$/, '');
        }

        // Comprehensive control character and escape sequence handling
        content = content
          // Remove BOM and other zero-width characters
          .replace(/^\uFEFF/, '')
          .replace(/\u200B/g, '')
          // Remove ALL control characters except tab, newline, carriage return
          .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
          // Normalize line endings
          .replace(/\r\n/g, '\n')
          .replace(/\r/g, '\n')
          // Fix invalid escape sequences inside JSON strings (e.g., literal \b, \f)
          // These would appear as backslash followed by a letter inside strings
          .replace(/\\([^"\\\/bfnrtu])/g, '\\\\$1')
          // Remove Unicode control characters (C0 and C1 control codes)
          .replace(/[\u0080-\u009F]/g, '');

        // Fix Python-style values and unquoted keys that break JSON parsing
        content = content
          .replace(/:\s*None\b/g, ': null')
          .replace(/:\s*True\b/g, ': true')
          .replace(/:\s*False\b/g, ': false')
          .replace(/,\s*}/g, '}')  // Remove trailing commas
          .replace(/,\s*]/g, ']')  // Remove trailing commas in arrays
          // Fix unquoted property names (e.g., {startIndex: 1} -> {"startIndex": 1})
          .replace(/\{\s*(\w+):/g, '{"$1":')
          .replace(/,\s*(\w+):/g, ', "$1":');

        // Try to parse, with multiple repair attempts
        let parsed: any = null;
        let attempts = 0;
        let currentContent = content;

        while (!parsed && attempts < 3) {
          attempts++;
          try {
            parsed = JSON.parse(currentContent);
          } catch (parseErr) {
            const errorMsg = (parseErr as Error).message;
            const posMatch = errorMsg.match(/position (\d+)/);

            if (posMatch && attempts < 3) {
              const pos = parseInt(posMatch[1]);

              // Attempt 1: Fix unescaped quotes inside strings
              if (attempts === 1) {
                // Find strings and escape internal quotes
                currentContent = currentContent.replace(
                  /"([^"]*?)(?<!\\)"([^"]*?)"/g,
                  (match, p1, p2) => `"${p1}\\"${p2}"`
                );
                // Also try fixing common patterns like "word "quoted" word"
                currentContent = currentContent.replace(
                  /": "([^"]*)"([^",}\]]+)"([^"]*)",/g,
                  '": "$1\\"$2\\"$3",'
                );
                continue;
              }

              // Attempt 2: Fix malformed structures
              if (attempts === 2) {
                // Remove duplicate braces like { { or } }
                currentContent = currentContent.replace(/\{\s*\{/g, '{');
                currentContent = currentContent.replace(/\}\s*\}/g, '}');
                // Fix missing commas between objects
                currentContent = currentContent.replace(/\}\s*\{/g, '}, {');
                // Fix random braces after commas
                currentContent = currentContent.replace(/,\s*\{(\s*"id")/g, ', {$1');
                continue;
              }
            }

            // Final attempt failed - try to extract partial JSON
            if (attempts >= 3) {
              // Try to find a valid arguments array even if rest is broken
              const argsMatch = currentContent.match(/"arguments"\s*:\s*\[([\s\S]*?)\](?=\s*[,}]|\s*$)/);
              if (argsMatch) {
                try {
                  const partialJson = `{"arguments": [${argsMatch[1]}]}`;
                  // Clean up the partial JSON
                  const cleaned = partialJson
                    .replace(/,\s*$/, '')  // Remove trailing comma
                    .replace(/,\s*\]/, ']'); // Remove comma before ]
                  parsed = JSON.parse(cleaned);
                } catch {
                  // Give up
                  logger.error(`  Chunk ${i + 1} JSON unfixable after ${attempts} attempts`);
                }
              } else {
                logger.error(`  Chunk ${i + 1} JSON unfixable: ${errorMsg.substring(0, 80)}`);
              }
            }
          }
        }

        if (parsed?.arguments && Array.isArray(parsed.arguments)) {
          // Fix ID collision: Generate globally unique IDs
          // LLM returns simple IDs like "1", "2", "3" which collide across chunks
          // Also apply normalization for consistent values
          extractedArgs = parsed.arguments.map((arg: any, argIdx: number) => ({
            ...arg,
            id: `${case_.neutralCitation}_chunk${i}_arg${argIdx}`,
            // Normalize all values for consistency
            type: normalizeArgumentType(arg.type),
            party: normalizePartyType(arg.party),
            outcome: normalizeOutcome(arg.outcome),
            doctrine: normalizeDoctrine(arg.doctrine),
            statute: normalizeStatute(arg.statute),
            judicialResponse: arg.judicialResponse ? {
              ...arg.judicialResponse,
              judgeName: normalizeJudgeName(arg.judicialResponse.judgeName),
            } : undefined,
            // NEW: Counter-argument tracking
            respondsTo: arg.respondsTo || null,
            exchangeSequence: arg.exchangeSequence || 1,
            counterParty: arg.counterParty || null,
            // NEW: Evidence tracking
            evidence: arg.evidence || [],
            // NEW: Winning formulations
            winningPhrase: arg.winningPhrase || null,
            whyEffective: arg.whyEffective || null,
            // NEW: Judicial reasoning analysis
            judicialReasoning: arg.judicialReasoning || null,
            // NEW: Burden of proof
            burden: arg.burden || null,
            // NEW: Damages info
            damages: arg.damages || null,
          }));
        }

        // Extract case-level appeal info and court hierarchy if present
        if (parsed?.appealInfo) {
          // Store at chunk level, will be aggregated at case level
          (extractedArgs as any).appealInfo = parsed.appealInfo;
        }
        if (parsed?.courtHierarchy) {
          (extractedArgs as any).courtHierarchy = parsed.courtHierarchy;
        }
      }

      logger.info(`  Chunk ${i + 1}/${chunks.length}: ${response.usage?.total_tokens} tokens, ${extractedArgs.length} args`);

      return {
        arguments: extractedArgs,
        tokens: {
          prompt: response.usage?.prompt_tokens || 0,
          completion: response.usage?.completion_tokens || 0,
          total: response.usage?.total_tokens || 0,
        }
      };
    } catch (error) {
      logger.error(`  Chunk ${i + 1} failed: ${(error as Error).message}`);
      return { arguments: [], tokens: { prompt: 0, completion: 0, total: 0 } };
    }
    });

    // Wait for batch to complete
    const batchResults = await Promise.all(batchPromises);
    allResults.push(...batchResults);

    // Small delay between batches to respect rate limits
    if (batchStart + BATCH_SIZE < chunks.length) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  // Aggregate results
  for (const result of allResults) {
    allArguments.push(...result.arguments);
    totalTokens.prompt += result.tokens.prompt;
    totalTokens.completion += result.tokens.completion;
    totalTokens.total += result.tokens.total;
  }

  return {
    arguments: allArguments,
    tokenUsage: totalTokens,
    processingTimeMs: Date.now() - startTime,
  };
}

async function main() {
  // Use Groq API (faster & cheaper) - falls back to OpenAI if not available
  const groqKey = process.env.GROQ_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;

  const useGroq = !!groqKey;
  const apiKey = groqKey || openaiKey;

  if (!apiKey) {
    logger.error('GROQ_API_KEY or OPENAI_API_KEY environment variable is required');
    process.exit(1);
  }

  const model = useGroq
    ? (process.env.GROQ_MODEL || 'llama-3.1-8b-instant')
    : (process.env.OPENAI_MODEL || 'gpt-4o');

  logger.info('=== Argument Extraction Test ===');
  logger.info(`Using: ${useGroq ? 'Groq' : 'OpenAI'} (${model})`);
  logger.info('This test reads directly from JSONL files and extracts arguments');

  // Initialize components - Groq uses OpenAI-compatible API
  const openai = new OpenAI({
    apiKey,
    baseURL: useGroq ? 'https://api.groq.com/openai/v1' : undefined,
  });
  const prompts = new UKLegalPrompts();
  const chunker = new ArgumentChunkingStrategy({
    maxChunkSize: 10000,
    overlapSize: 800,
  });
  const deduplicator = new ArgumentDeduplicator();

  // Find a batch file with cases
  const batchDir = path.join(__dirname, '../../rulings/full-download/batches');

  // Use Supreme Court cases (smaller, high-value)
  let batchFile = path.join(batchDir, 'uksc.jsonl');
  if (!fs.existsSync(batchFile)) {
    // Fallback to EWCA
    const files = fs.readdirSync(batchDir).filter(f => f.endsWith('.jsonl'));
    if (files.length === 0) {
      logger.error('No JSONL files found');
      process.exit(1);
    }
    batchFile = path.join(batchDir, files[0]);
  }

  logger.info(`Loading cases from: ${path.basename(batchFile)}`);

  // Load 20 cases for full extraction
  const cases = await loadCasesFromJsonl(batchFile, 20);
  logger.info(`Loaded ${cases.length} cases for testing`);

  let totalCost = 0;
  const results: any[] = [];

  for (const case_ of cases) {
    logger.info(`\n--- Processing: ${case_.neutralCitation} ---`);
    logger.info(`  Case: ${case_.caseName.substring(0, 60)}...`);
    logger.info(`  Court: ${case_.court}`);
    logger.info(`  Text length: ${case_.fullText.length} chars`);

    const result = await extractArgumentsFromCase(openai, prompts, chunker, case_, model);

    // Calculate cost (GPT-4o pricing)
    const inputCost = (result.tokenUsage.prompt / 1_000_000) * 2.50;
    const outputCost = (result.tokenUsage.completion / 1_000_000) * 10.00;
    const caseCost = inputCost + outputCost;
    totalCost += caseCost;

    results.push({
      citation: case_.neutralCitation,
      caseName: case_.caseName,
      court: case_.court,
      judgmentDate: case_.judgmentDate,
      judges: case_.judges,
      parties: case_.parties,
      casesCited: case_.casesCited,
      statutesCited: case_.statutesCited,
      argumentCount: result.arguments.length,
      tokens: result.tokenUsage.total,
      cost: caseCost,
      timeMs: result.processingTimeMs,
      arguments: result.arguments,
    });

    logger.info(`  Arguments extracted: ${result.arguments.length}`);
    logger.info(`  Tokens used: ${result.tokenUsage.total}`);
    logger.info(`  Cost: $${caseCost.toFixed(4)}`);
    logger.info(`  Time: ${result.processingTimeMs}ms`);

    // Show sample arguments
    if (result.arguments.length > 0) {
      logger.info(`  Sample arguments:`);
      result.arguments.slice(0, 3).forEach((arg: any, i: number) => {
        logger.info(`    ${i + 1}. [${arg.type || 'unknown'}] ${arg.summary?.substring(0, 80) || arg.text?.substring(0, 80)}...`);
      });
    }
  }

  // Summary
  logger.info('\n=== Test Summary ===');
  logger.info(`Cases processed: ${results.length}`);
  logger.info(`Total arguments: ${results.reduce((sum, r) => sum + r.argumentCount, 0)}`);
  logger.info(`Total tokens: ${results.reduce((sum, r) => sum + r.tokens, 0)}`);
  logger.info(`Total cost: $${totalCost.toFixed(4)}`);
  logger.info(`Avg arguments/case: ${(results.reduce((sum, r) => sum + r.argumentCount, 0) / results.length).toFixed(1)}`);

  // Save results
  const outputPath = path.join(__dirname, '../../test-extraction-results.json');
  await fs.promises.writeFile(outputPath, JSON.stringify(results, null, 2));
  logger.info(`\nResults saved to: ${outputPath}`);
}

main().catch(error => {
  logger.error('Test failed:', error);
  process.exit(1);
});
