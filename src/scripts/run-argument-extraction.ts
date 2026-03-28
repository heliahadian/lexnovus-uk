#!/usr/bin/env ts-node
/**
 * Argument Extraction CLI Script
 *
 * Usage:
 *   npm run argument-extract:pilot     # Run 1,000 case pilot
 *   npm run argument-extract:full      # Full extraction run
 *   npm run argument-extract:resume    # Resume from progress file
 *   npm run argument-extract:dry-run   # Estimate cost without API calls
 *
 * Flags:
 *   --pilot              Run pilot with 1,000 cases
 *   --count <n>          Override pilot case count
 *   --court <code>       Process specific court only
 *   --resume             Resume from progress file
 *   --batch-size <n>     Cases per batch (default: 50)
 *   --dry-run            Estimate cost without making API calls
 *   --model <name>       Model to use (default: gpt-4o)
 *   --no-neo4j           Disable Neo4j sync
 */

import * as dotenv from 'dotenv';
import * as path from 'path';
import { AppDataSource } from '../database/config';
import { ArgumentExtractionPipeline, PipelineConfig } from '../services/argument-extraction-pipeline';
import { Logger } from '../utils/logger';

// Load environment variables
dotenv.config({ path: path.join(__dirname, '../../config/.env') });

const logger = new Logger('ArgumentExtractionCLI');

interface CliOptions {
  pilot: boolean;
  count: number;
  court: string | null;
  resume: boolean;
  batchSize: number;
  dryRun: boolean;
  model: string;
  enableNeo4j: boolean;
}

function parseArgs(): CliOptions {
  const args = process.argv.slice(2);
  const options: CliOptions = {
    pilot: false,
    count: 1000,
    court: null,
    resume: false,
    batchSize: 50,
    dryRun: false,
    model: 'gpt-4o',
    enableNeo4j: true,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    switch (arg) {
      case '--pilot':
        options.pilot = true;
        break;
      case '--count':
        options.count = parseInt(args[++i]) || 1000;
        break;
      case '--court':
        options.court = args[++i];
        break;
      case '--resume':
        options.resume = true;
        break;
      case '--batch-size':
        options.batchSize = parseInt(args[++i]) || 50;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--model':
        options.model = args[++i] || 'gpt-4o';
        break;
      case '--no-neo4j':
        options.enableNeo4j = false;
        break;
      case '--help':
      case '-h':
        printHelp();
        process.exit(0);
    }
  }

  return options;
}

function printHelp(): void {
  console.log(`
Argument Extraction Pipeline CLI

Usage: ts-node run-argument-extraction.ts [options]

Options:
  --pilot              Run pilot extraction with 1,000 cases
  --count <n>          Number of cases for pilot (default: 1000)
  --court <code>       Process specific court only (e.g., UKSC, EWCA_CIV)
  --resume             Resume from last progress checkpoint
  --batch-size <n>     Cases per batch (default: 50)
  --dry-run            Estimate cost without making API calls
  --model <name>       Model to use (default: gpt-4o)
  --no-neo4j           Disable Neo4j synchronization
  --help, -h           Show this help message

Examples:
  # Run pilot with 500 cases
  ts-node run-argument-extraction.ts --pilot --count 500

  # Full run for Supreme Court only
  ts-node run-argument-extraction.ts --court UKSC

  # Resume interrupted run
  ts-node run-argument-extraction.ts --resume

  # Estimate cost without running
  ts-node run-argument-extraction.ts --dry-run

Environment Variables:
  OPENAI_API_KEY       OpenAI API key (required)
  NEO4J_URI            Neo4j connection URI
  NEO4J_USERNAME       Neo4j username
  NEO4J_PASSWORD       Neo4j password
`);
}

function formatCost(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function formatTime(hours: number): string {
  if (hours < 1) {
    return `${Math.round(hours * 60)} minutes`;
  }
  return `${hours.toFixed(1)} hours`;
}

async function main(): Promise<void> {
  const options = parseArgs();

  // Validate environment
  if (!options.dryRun && !process.env.OPENAI_API_KEY) {
    logger.error('OPENAI_API_KEY environment variable is required');
    process.exit(1);
  }

  logger.info('Starting Argument Extraction Pipeline', {
    mode: options.dryRun ? 'dry-run' : options.pilot ? 'pilot' : 'full',
    options,
  });

  try {
    // Initialize database connection
    logger.info('Connecting to database...');
    await AppDataSource.initialize();
    logger.info('Database connected');

    // Create pipeline configuration
    const pipelineConfig: Partial<PipelineConfig> = {
      openaiApiKey: process.env.OPENAI_API_KEY || '',
      model: options.model,
      batchSize: options.batchSize,
      enableNeo4j: options.enableNeo4j,
      neo4jUri: process.env.NEO4J_URI,
      neo4jUsername: process.env.NEO4J_USERNAME,
      neo4jPassword: process.env.NEO4J_PASSWORD,
    };

    // Create pipeline
    const pipeline = new ArgumentExtractionPipeline(AppDataSource, pipelineConfig);
    await pipeline.initialize();

    // Set up event handlers
    pipeline.on('batchComplete', (data) => {
      const { processed, total, stats } = data;
      const percent = Math.round((processed / total) * 100);
      logger.info(`Progress: ${processed}/${total} (${percent}%)`, {
        argumentsExtracted: stats.argumentsExtracted,
        cost: formatCost(stats.totalCostUsd),
      });
    });

    // Handle dry run
    if (options.dryRun) {
      logger.info('Running cost estimation (dry run)...');
      const estimate = await pipeline.estimateCost(options.pilot ? options.count : undefined);

      console.log('\n=== Cost Estimation ===');
      console.log(`Cases to process: ${estimate.estimatedCases.toLocaleString()}`);
      console.log(`Estimated tokens: ${estimate.estimatedTokens.toLocaleString()}`);
      console.log(`Estimated cost: ${formatCost(estimate.estimatedCostUsd)}`);
      console.log(`Estimated time: ${formatTime(estimate.estimatedTimeHours)}`);
      console.log('========================\n');

      await pipeline.close();
      await AppDataSource.destroy();
      return;
    }

    // Run extraction
    let stats;
    const startTime = Date.now();

    if (options.pilot) {
      logger.info(`Starting pilot run with ${options.count} cases`);
      stats = await pipeline.runPilot(options.count);
    } else if (options.resume) {
      logger.info('Resuming from progress file');
      const progress = pipeline.getProgress();
      logger.info(`Resuming from ${progress.processedCases} processed cases`);
      stats = await pipeline.processAllCases();
    } else {
      logger.info('Starting full extraction run');
      stats = await pipeline.processAllCases();
    }

    const duration = (Date.now() - startTime) / 1000;

    // Print results
    console.log('\n=== Extraction Complete ===');
    console.log(`Cases processed: ${stats.processedCases.toLocaleString()}`);
    console.log(`Cases failed: ${stats.failedCases.toLocaleString()}`);
    console.log(`Arguments extracted: ${stats.argumentsExtracted.toLocaleString()}`);
    console.log(`Avg arguments/case: ${stats.avgArgumentsPerCase.toFixed(1)}`);
    console.log(`Total tokens used: ${stats.totalTokensUsed.toLocaleString()}`);
    console.log(`Total cost: ${formatCost(stats.totalCostUsd)}`);
    console.log(`Duration: ${formatTime(duration / 3600)}`);
    console.log(`Throughput: ${Math.round(stats.processedCases / (duration / 3600))} cases/hour`);
    console.log('============================\n');

    // Save final progress
    await pipeline.close();
    await AppDataSource.destroy();

    logger.info('Pipeline completed successfully');
  } catch (error) {
    logger.error('Pipeline failed', { error });
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Received SIGINT, shutting down gracefully...');
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Received SIGTERM, shutting down gracefully...');
  process.exit(0);
});

// Run
main().catch((error) => {
  logger.error('Unhandled error', { error });
  process.exit(1);
});
