#!/usr/bin/env ts-node
/**
 * Full 71K case extraction with Groq
 * Features: progress tracking, resumability, rate limiting, incremental saves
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

const logger = new Logger('FullExtraction');

// Progress file for resumability
const PROGRESS_FILE = path.join(__dirname, '../../extraction-progress.json');
const OUTPUT_DIR = path.join(__dirname, '../../extracted-arguments');
const BATCH_DIR = path.join(__dirname, '../../rulings/full-download/batches');

// Rate limiting: Groq developer tier allows high throughput
const REQUESTS_PER_MINUTE = 300;  // Aggressive for paid tier
const DELAY_BETWEEN_REQUESTS = Math.ceil(60000 / REQUESTS_PER_MINUTE);  // 200ms
const MAX_RETRIES = 3;
const PARALLEL_CASES = 5;  // Process 5 cases concurrently

interface Progress {
  startedAt: string;
  lastUpdatedAt: string;
  completedBatches: string[];
  currentBatch: string | null;
  currentOffset: number;
  totalCases: number;
  processedCases: number;
  failedCases: number;
  argumentsExtracted: number;
  totalTokens: number;
  estimatedCost: number;
}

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

function loadProgress(): Progress {
  if (fs.existsSync(PROGRESS_FILE)) {
    return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8'));
  }
  return {
    startedAt: new Date().toISOString(),
    lastUpdatedAt: new Date().toISOString(),
    completedBatches: [],
    currentBatch: null,
    currentOffset: 0,
    totalCases: 0,
    processedCases: 0,
    failedCases: 0,
    argumentsExtracted: 0,
    totalTokens: 0,
    estimatedCost: 0,
  };
}

function saveProgress(progress: Progress): void {
  progress.lastUpdatedAt = new Date().toISOString();
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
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
  tokenUsage: number;
  success: boolean;
}> {
  const allArguments: any[] = [];
  let appealInfo: any = null;
  let courtHierarchy: any = null;
  let totalTokens = 0;

  const chunks = chunker.chunk(case_.fullText);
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
        max_tokens: 8000,
        temperature: 0.1,
      });

      totalTokens += response.usage?.total_tokens || 0;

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
          .replace(/\r/g, '\n')
          .replace(/:\s*None\b/g, ': null')
          .replace(/:\s*True\b/g, ': true')
          .replace(/:\s*False\b/g, ': false')
          .replace(/,\s*}/g, '}')
          .replace(/,\s*]/g, ']');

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
          // JSON parse error - continue with other chunks
        }
      }

      // Rate limiting delay
      await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_REQUESTS));

    } catch (error: any) {
      if (error.status === 429) {
        // Rate limited - wait and retry
        logger.warn(`Rate limited, waiting 30s...`);
        await new Promise(resolve => setTimeout(resolve, 30000));
        i--; // Retry this chunk
        continue;
      }
      if (error.message?.includes('Connection') || error.code === 'ECONNRESET') {
        // Connection error - retry up to MAX_RETRIES times
        const retryCount = (error._retryCount || 0) + 1;
        if (retryCount <= MAX_RETRIES) {
          logger.warn(`Connection error, retry ${retryCount}/${MAX_RETRIES}...`);
          await new Promise(resolve => setTimeout(resolve, 5000));
          error._retryCount = retryCount;
          i--; // Retry this chunk
          continue;
        }
      }
      // Other errors - log and continue
      logger.error(`Chunk ${i + 1} error: ${error.message?.substring(0, 50)}`);
    }
  }

  return {
    arguments: allArguments,
    appealInfo,
    courtHierarchy,
    tokenUsage: totalTokens,
    success: allArguments.length > 0,
  };
}

async function processBatch(
  batchFile: string,
  openai: OpenAI,
  prompts: UKLegalPrompts,
  chunker: ArgumentChunkingStrategy,
  model: string,
  progress: Progress,
  startOffset: number
): Promise<any[]> {
  const batchName = path.basename(batchFile, '.jsonl');
  const content = fs.readFileSync(batchFile, 'utf-8');
  const lines = content.split('\n').filter(line => line.trim());

  const results: any[] = [];
  const outputFile = path.join(OUTPUT_DIR, `${batchName}.json`);

  // Load existing results if resuming
  if (fs.existsSync(outputFile) && startOffset > 0) {
    const existing = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));
    results.push(...existing);
  }

  logger.info(`\n📁 Processing ${batchName}: ${lines.length} cases (starting at ${startOffset})`);

  // Process cases in parallel batches
  for (let i = startOffset; i < lines.length; i += PARALLEL_CASES) {
    const batchEnd = Math.min(i + PARALLEL_CASES, lines.length);
    const caseBatch: UKCase[] = [];

    // Parse all cases in this parallel batch
    for (let j = i; j < batchEnd; j++) {
      try {
        const parsed = JSON.parse(lines[j]);
        caseBatch.push({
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
        });
      } catch {
        progress.failedCases++;
      }
    }

    // Process all cases in parallel
    const batchResults = await Promise.all(
      caseBatch.map(case_ => extractArgumentsFromCase(openai, prompts, chunker, case_, model))
    );

    // Collect results
    for (let k = 0; k < batchResults.length; k++) {
      const result = batchResults[k];
      const case_ = caseBatch[k];

      if (result.success) {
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
          appealInfo: result.appealInfo,
          courtHierarchy: result.courtHierarchy,
          arguments: result.arguments,
        });
        progress.argumentsExtracted += result.arguments.length;
      } else {
        progress.failedCases++;
      }

      progress.processedCases++;
      progress.totalTokens += result.tokenUsage;
    }

    progress.estimatedCost = (progress.totalTokens / 1_000_000) * 0.50;
    progress.currentOffset = batchEnd;

    // Save progress after each parallel batch
    saveProgress(progress);
    fs.writeFileSync(outputFile, JSON.stringify(results, null, 2));

    const pct = ((progress.processedCases / progress.totalCases) * 100).toFixed(1);
    logger.info(`  [${pct}%] ${progress.processedCases}/${progress.totalCases} cases, ${progress.argumentsExtracted} args, $${progress.estimatedCost.toFixed(2)}`);
  }

  // Final save for batch
  fs.writeFileSync(outputFile, JSON.stringify(results, null, 2));

  return results;
}

async function main() {
  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) {
    logger.error('GROQ_API_KEY is required');
    process.exit(1);
  }

  const model = process.env.GROQ_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';

  logger.info('=== Full 71K Extraction with Groq ===');
  logger.info(`Model: ${model}`);
  logger.info(`Rate limit: ${REQUESTS_PER_MINUTE} req/min`);

  // Ensure output directory exists
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  const openai = new OpenAI({
    apiKey: groqKey,
    baseURL: 'https://api.groq.com/openai/v1',
  });
  const prompts = new UKLegalPrompts();
  const chunker = new ArgumentChunkingStrategy({
    maxChunkSize: 15000,  // Larger chunks = fewer API calls
    overlapSize: 500,
  });

  // Load progress
  let progress = loadProgress();

  // Get all batch files
  const batchFiles = fs.readdirSync(BATCH_DIR)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => path.join(BATCH_DIR, f))
    .sort();

  // Count total cases if first run
  if (progress.totalCases === 0) {
    for (const file of batchFiles) {
      const content = fs.readFileSync(file, 'utf-8');
      progress.totalCases += content.split('\n').filter(l => l.trim()).length;
    }
    saveProgress(progress);
  }

  logger.info(`Total cases to process: ${progress.totalCases}`);
  logger.info(`Already processed: ${progress.processedCases}`);
  logger.info(`Completed batches: ${progress.completedBatches.length}`);

  // Process each batch
  for (const batchFile of batchFiles) {
    const batchName = path.basename(batchFile, '.jsonl');

    // Skip completed batches
    if (progress.completedBatches.includes(batchName)) {
      continue;
    }

    // Determine start offset
    const startOffset = progress.currentBatch === batchName ? progress.currentOffset : 0;
    progress.currentBatch = batchName;

    await processBatch(batchFile, openai, prompts, chunker, model, progress, startOffset);

    // Mark batch complete
    progress.completedBatches.push(batchName);
    progress.currentBatch = null;
    progress.currentOffset = 0;
    saveProgress(progress);

    logger.info(`✅ Completed batch: ${batchName}`);
  }

  // Final summary
  logger.info('\n=== Extraction Complete ===');
  logger.info(`Total cases: ${progress.processedCases}`);
  logger.info(`Failed cases: ${progress.failedCases}`);
  logger.info(`Arguments extracted: ${progress.argumentsExtracted}`);
  logger.info(`Total tokens: ${progress.totalTokens.toLocaleString()}`);
  logger.info(`Estimated cost: $${progress.estimatedCost.toFixed(2)}`);
  logger.info(`Output directory: ${OUTPUT_DIR}`);
}

main().catch(error => {
  logger.error('Extraction failed:', error);
  process.exit(1);
});
