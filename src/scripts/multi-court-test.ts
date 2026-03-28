#!/usr/bin/env ts-node
/**
 * Multi-court extraction test - samples from different court types
 * to validate extraction works across the full corpus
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

const logger = new Logger('MultiCourtTest');

interface TestResult {
  court: string;
  citation: string;
  caseName: string;
  textLength: number;
  chunks: number;
  arguments: number;
  tokens: number;
  timeMs: number;
  success: boolean;
  error?: string;
}

// Courts to test with their batch files
const COURT_SAMPLES = [
  { file: 'uksc.jsonl', name: 'Supreme Court', count: 3 },
  { file: 'ewca_civ_2024.jsonl', name: 'EWCA Civil', count: 3 },
  { file: 'ewca_crim_2024.jsonl', name: 'EWCA Criminal', count: 3 },
  { file: 'ewhc_kb_2024_q1.jsonl', name: 'EWHC KB', count: 2 }, // Bigger cases
];

async function main() {
  const groqKey = process.env.GROQ_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const useGroq = !!groqKey;
  const apiKey = groqKey || openaiKey;

  if (!apiKey) {
    logger.error('GROQ_API_KEY or OPENAI_API_KEY required');
    process.exit(1);
  }

  const model = useGroq
    ? (process.env.GROQ_MODEL || 'llama-3.1-8b-instant')
    : (process.env.OPENAI_MODEL || 'gpt-4o');

  logger.info('=== Multi-Court Extraction Test ===');
  logger.info(`Using: ${useGroq ? 'Groq' : 'OpenAI'} (${model})`);

  const openai = new OpenAI({
    apiKey,
    baseURL: useGroq ? 'https://api.groq.com/openai/v1' : undefined,
  });
  const prompts = new UKLegalPrompts();
  const chunker = new ArgumentChunkingStrategy({
    maxChunkSize: 10000,
    overlapSize: 800,
  });

  const batchDir = path.join(__dirname, '../../rulings/full-download/batches');
  const results: TestResult[] = [];
  let totalArgs = 0;
  let totalTokens = 0;

  for (const courtConfig of COURT_SAMPLES) {
    const filePath = path.join(batchDir, courtConfig.file);
    if (!fs.existsSync(filePath)) {
      logger.info(`\n⚠️  ${courtConfig.name}: File not found, skipping`);
      continue;
    }

    logger.info(`\n=== ${courtConfig.name} ===`);

    const lines = fs.readFileSync(filePath, 'utf-8').split('\n').filter(l => l.trim());
    const cases = lines.slice(0, courtConfig.count).map(l => JSON.parse(l));

    for (const case_ of cases) {
      const startTime = Date.now();
      logger.info(`\n📄 ${case_.neutralCitation}`);
      logger.info(`   ${case_.caseName?.substring(0, 50)}...`);
      logger.info(`   ${case_.fullText?.length || 0} chars`);

      try {
        const chunks = chunker.chunk(case_.fullText || '');
        logger.info(`   ${chunks.length} chunks`);

        let caseArgs = 0;
        let caseTokens = 0;
        const systemPrompt = prompts.getSystemPrompt();

        // Process chunks in batches of 5
        const BATCH_SIZE = 5;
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
              judges: case_.judges || [],
              legalAreas: case_.legalAreas || [],
            } as any);

            const response = await openai.chat.completions.create({
              model,
              messages: [
                { role: 'system', content: systemPrompt + '\n\nIMPORTANT: Respond ONLY with valid JSON.' },
                { role: 'user', content: `Extract arguments:\n\n${userPrompt}` },
              ],
              max_tokens: 8000,
              temperature: 0.1,
            });

            let content = response.choices[0]?.message?.content || '';
            let argCount = 0;

            // Parse JSON - extract JSON from response (LLM adds preamble text)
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
              .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
              .replace(/:\s*None\b/g, ': null')
              .replace(/:\s*True\b/g, ': true')
              .replace(/:\s*False\b/g, ': false')
              .replace(/,\s*}/g, '}')
              .replace(/,\s*]/g, ']');

            try {
              const parsed = JSON.parse(content);
              if (parsed?.arguments && Array.isArray(parsed.arguments)) {
                argCount = parsed.arguments.length;
              }
            } catch {
              // JSON parse failed
            }

            return {
              args: argCount,
              tokens: response.usage?.total_tokens || 0,
            };
          });

          const batchResults = await Promise.all(batchPromises);
          for (const r of batchResults) {
            caseArgs += r.args;
            caseTokens += r.tokens;
          }

          if (batchStart + BATCH_SIZE < chunks.length) {
            await new Promise(resolve => setTimeout(resolve, 500));
          }
        }

        const timeMs = Date.now() - startTime;
        logger.info(`   ✅ ${caseArgs} args, ${caseTokens} tokens, ${timeMs}ms`);

        results.push({
          court: courtConfig.name,
          citation: case_.neutralCitation,
          caseName: case_.caseName,
          textLength: case_.fullText?.length || 0,
          chunks: chunks.length,
          arguments: caseArgs,
          tokens: caseTokens,
          timeMs,
          success: true,
        });

        totalArgs += caseArgs;
        totalTokens += caseTokens;

      } catch (error) {
        const timeMs = Date.now() - startTime;
        logger.error(`   ❌ Failed: ${(error as Error).message}`);
        results.push({
          court: courtConfig.name,
          citation: case_.neutralCitation,
          caseName: case_.caseName,
          textLength: case_.fullText?.length || 0,
          chunks: 0,
          arguments: 0,
          tokens: 0,
          timeMs,
          success: false,
          error: (error as Error).message,
        });
      }
    }
  }

  // Summary
  logger.info('\n' + '='.repeat(60));
  logger.info('MULTI-COURT TEST SUMMARY');
  logger.info('='.repeat(60));

  const byCourt = results.reduce((acc, r) => {
    if (!acc[r.court]) acc[r.court] = { cases: 0, args: 0, chars: 0, success: 0 };
    acc[r.court].cases++;
    acc[r.court].args += r.arguments;
    acc[r.court].chars += r.textLength;
    if (r.success) acc[r.court].success++;
    return acc;
  }, {} as Record<string, { cases: number; args: number; chars: number; success: number }>);

  console.log('\n| Court | Cases | Success | Avg Chars | Avg Args | Args/10k chars |');
  console.log('|-------|-------|---------|-----------|----------|----------------|');
  for (const [court, stats] of Object.entries(byCourt)) {
    const avgChars = Math.round(stats.chars / stats.cases / 1000);
    const avgArgs = (stats.args / stats.cases).toFixed(1);
    const density = ((stats.args / stats.chars) * 10000).toFixed(1);
    console.log(`| ${court.padEnd(13)} | ${stats.cases} | ${stats.success}/${stats.cases} | ${avgChars}k | ${avgArgs} | ${density} |`);
  }

  console.log('\n| Metric | Value |');
  console.log('|--------|-------|');
  console.log(`| Total cases | ${results.length} |`);
  console.log(`| Total arguments | ${totalArgs} |`);
  console.log(`| Total tokens | ${totalTokens} |`);
  console.log(`| Success rate | ${results.filter(r => r.success).length}/${results.length} |`);
  console.log(`| Avg args/case | ${(totalArgs / results.length).toFixed(1)} |`);

  // Save results
  const outputPath = path.join(__dirname, '../../multi-court-test-results.json');
  fs.writeFileSync(outputPath, JSON.stringify(results, null, 2));
  logger.info(`\nResults saved to: ${outputPath}`);
}

main().catch(console.error);
