#!/usr/bin/env ts-node
/**
 * Test enhanced extraction fields on 3 cases
 * Verifies: counter-arguments, evidence, winning formulations, burden, damages, judicial reasoning
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { OpenAI } from 'openai';
import { ArgumentChunkingStrategy } from '../ai/argument-chunking-strategy';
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

dotenv.config({ path: path.join(__dirname, '../../config/.env') });

const logger = new Logger('TestEnhancedExtraction');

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
  appealInfo: any;
  courtHierarchy: any;
  tokenUsage: { prompt: number; completion: number; total: number };
  processingTimeMs: number;
}> {
  const startTime = Date.now();
  let totalTokens = { prompt: 0, completion: 0, total: 0 };
  const allArguments: any[] = [];
  let appealInfo: any = null;
  let courtHierarchy: any = null;

  // Process only first 2 chunks for speed
  const chunks = chunker.chunk(case_.fullText).slice(0, 2);
  logger.info(`Case ${case_.neutralCitation}: ${case_.fullText.length} chars → ${chunks.length} chunks (limited)`);

  const systemPrompt = prompts.getSystemPrompt();

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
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
        max_tokens: 8000,  // Groq limit is 8192
        temperature: 0.1,
      });

      let content = response.choices[0]?.message?.content;
      if (content) {
        content = content.trim();
        const jsonMatch = content.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
        if (jsonMatch) {
          content = jsonMatch[1];
        }
        if (content.startsWith('```')) {
          content = content.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```\s*$/, '');
        }
        content = content
          .replace(/^\uFEFF/, '')
          .replace(/\u200B/g, '')
          .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
          .replace(/\r\n/g, '\n')
          .replace(/\r/g, '\n');

        try {
          const parsed = JSON.parse(content);

          if (parsed?.arguments && Array.isArray(parsed.arguments)) {
            const extractedArgs = parsed.arguments.map((arg: any, argIdx: number) => ({
              ...arg,
              id: `${case_.neutralCitation}_chunk${i}_arg${argIdx}`,
              type: normalizeArgumentType(arg.type),
              party: normalizePartyType(arg.party),
              outcome: normalizeOutcome(arg.outcome),
              doctrine: normalizeDoctrine(arg.doctrine),
              statute: normalizeStatute(arg.statute),
              judicialResponse: arg.judicialResponse ? {
                ...arg.judicialResponse,
                judgeName: normalizeJudgeName(arg.judicialResponse.judgeName),
              } : undefined,
              // NEW fields
              respondsTo: arg.respondsTo || null,
              exchangeSequence: arg.exchangeSequence || 1,
              counterParty: arg.counterParty || null,
              evidence: arg.evidence || [],
              winningPhrase: arg.winningPhrase || null,
              whyEffective: arg.whyEffective || null,
              judicialReasoning: arg.judicialReasoning || null,
              burden: arg.burden || null,
              damages: arg.damages || null,
            }));
            allArguments.push(...extractedArgs);
          }

          if (parsed?.appealInfo && !appealInfo) {
            appealInfo = parsed.appealInfo;
          }
          if (parsed?.courtHierarchy && !courtHierarchy) {
            courtHierarchy = parsed.courtHierarchy;
          }
        } catch (parseErr) {
          logger.error(`  Chunk ${i + 1} JSON parse error: ${(parseErr as Error).message.substring(0, 80)}`);
        }
      }

      totalTokens.prompt += response.usage?.prompt_tokens || 0;
      totalTokens.completion += response.usage?.completion_tokens || 0;
      totalTokens.total += response.usage?.total_tokens || 0;

      logger.info(`  Chunk ${i + 1}/${chunks.length}: ${response.usage?.total_tokens} tokens, ${allArguments.length} args total`);
    } catch (error) {
      logger.error(`  Chunk ${i + 1} failed: ${(error as Error).message}`);
    }

    // Small delay
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  return {
    arguments: allArguments,
    appealInfo,
    courtHierarchy,
    tokenUsage: totalTokens,
    processingTimeMs: Date.now() - startTime,
  };
}

async function main() {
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

  logger.info('=== Enhanced Extraction Test (3 cases) ===');
  logger.info(`Using: ${useGroq ? 'Groq' : 'OpenAI'} (${model})`);
  logger.info('Testing: counter-arguments, evidence, winning formulations, burden, damages, judicial reasoning');

  const openai = new OpenAI({
    apiKey,
    baseURL: useGroq ? 'https://api.groq.com/openai/v1' : undefined,
  });
  const prompts = new UKLegalPrompts();
  const chunker = new ArgumentChunkingStrategy({
    maxChunkSize: 10000,
    overlapSize: 800,
  });

  const batchFile = path.join(__dirname, '../../rulings/full-download/batches/uksc.jsonl');
  const cases = await loadCasesFromJsonl(batchFile, 20);
  logger.info(`Loaded ${cases.length} cases for testing`);

  const results: any[] = [];
  let totalCost = 0;

  // Coverage counters for new fields
  const coverage = {
    respondsTo: 0,
    evidence: 0,
    winningPhrase: 0,
    judicialReasoning: 0,
    burden: 0,
    damages: 0,
    appealInfo: 0,
    courtHierarchy: 0,
  };

  for (const case_ of cases) {
    logger.info(`\n--- Processing: ${case_.neutralCitation} ---`);
    logger.info(`  Case: ${case_.caseName.substring(0, 60)}...`);
    logger.info(`  Text length: ${case_.fullText.length} chars`);

    const result = await extractArgumentsFromCase(openai, prompts, chunker, case_, model);

    // Calculate cost
    const inputCost = (result.tokenUsage.prompt / 1_000_000) * 2.50;
    const outputCost = (result.tokenUsage.completion / 1_000_000) * 10.00;
    const caseCost = inputCost + outputCost;
    totalCost += caseCost;

    results.push({
      citation: case_.neutralCitation,
      caseName: case_.caseName,
      argumentCount: result.arguments.length,
      tokens: result.tokenUsage.total,
      cost: caseCost,
      timeMs: result.processingTimeMs,
      appealInfo: result.appealInfo,
      courtHierarchy: result.courtHierarchy,
      arguments: result.arguments,
    });

    // Count new field coverage
    for (const arg of result.arguments) {
      if (arg.respondsTo) coverage.respondsTo++;
      if (arg.evidence && arg.evidence.length > 0) coverage.evidence++;
      if (arg.winningPhrase) coverage.winningPhrase++;
      if (arg.judicialReasoning) coverage.judicialReasoning++;
      if (arg.burden) coverage.burden++;
      if (arg.damages) coverage.damages++;
    }
    if (result.appealInfo) coverage.appealInfo++;
    if (result.courtHierarchy) coverage.courtHierarchy++;

    logger.info(`  Arguments extracted: ${result.arguments.length}`);
    logger.info(`  Tokens: ${result.tokenUsage.total}, Cost: $${caseCost.toFixed(4)}`);

    // Show sample with new fields
    if (result.arguments.length > 0) {
      const sampleArg = result.arguments[0];
      logger.info(`  Sample argument enhanced fields:`);
      logger.info(`    - respondsTo: ${sampleArg.respondsTo || 'null'}`);
      logger.info(`    - evidence: ${sampleArg.evidence?.length || 0} items`);
      logger.info(`    - winningPhrase: ${sampleArg.winningPhrase ? 'YES' : 'null'}`);
      logger.info(`    - judicialReasoning: ${sampleArg.judicialReasoning ? 'YES' : 'null'}`);
      logger.info(`    - burden: ${sampleArg.burden ? 'YES' : 'null'}`);
      logger.info(`    - damages: ${sampleArg.damages ? 'YES' : 'null'}`);
    }
  }

  // Summary
  const totalArgs = results.reduce((sum, r) => sum + r.argumentCount, 0);
  logger.info('\n=== Test Summary ===');
  logger.info(`Cases processed: ${results.length}`);
  logger.info(`Total arguments: ${totalArgs}`);
  logger.info(`Total cost: $${totalCost.toFixed(4)}`);
  logger.info(`Avg arguments/case: ${(totalArgs / results.length).toFixed(1)}`);

  logger.info('\n=== New Field Coverage ===');
  logger.info(`respondsTo (counter-args): ${coverage.respondsTo}/${totalArgs} (${((coverage.respondsTo/totalArgs)*100).toFixed(0)}%)`);
  logger.info(`evidence: ${coverage.evidence}/${totalArgs} (${((coverage.evidence/totalArgs)*100).toFixed(0)}%)`);
  logger.info(`winningPhrase: ${coverage.winningPhrase}/${totalArgs} (${((coverage.winningPhrase/totalArgs)*100).toFixed(0)}%)`);
  logger.info(`judicialReasoning: ${coverage.judicialReasoning}/${totalArgs} (${((coverage.judicialReasoning/totalArgs)*100).toFixed(0)}%)`);
  logger.info(`burden: ${coverage.burden}/${totalArgs} (${((coverage.burden/totalArgs)*100).toFixed(0)}%)`);
  logger.info(`damages: ${coverage.damages}/${totalArgs} (${((coverage.damages/totalArgs)*100).toFixed(0)}%)`);
  logger.info(`appealInfo (case-level): ${coverage.appealInfo}/${results.length} cases`);
  logger.info(`courtHierarchy (case-level): ${coverage.courtHierarchy}/${results.length} cases`);

  // Save results
  const outputPath = path.join(__dirname, '../../test-enhanced-extraction-results.json');
  await fs.promises.writeFile(outputPath, JSON.stringify(results, null, 2));
  logger.info(`\nResults saved to: ${outputPath}`);
}

main().catch(error => {
  logger.error('Test failed:', error);
  process.exit(1);
});
