#!/usr/bin/env ts-node

/**
 * Batched API Download Script
 *
 * Downloads UK court cases from National Archives API into JSONL batch files,
 * then optionally imports into PostgreSQL using existing BatchOperationService.
 *
 * Uses existing infrastructure:
 * - FindCaseLawAPI for API access with rate limiting
 * - AkomaNtosoParser for XML parsing into UKCase objects
 * - BatchOperationService for database operations
 *
 * Usage:
 *   npm run batched-download              # Download all courts
 *   npm run batched-download -- --court uksc  # Download specific court
 *   npm run batched-download -- --import      # Download and import to DB
 *   npm run batched-download -- --resume      # Resume from progress file
 */

import { FindCaseLawAPI, BatchDownloadProgress } from '../api/find-caselaw-api';
import { BatchOperationService } from '../database/services/batch-operations';
import { Logger } from '../utils/logger';
import { AppDataSource } from '../database/config';
import * as fs from 'fs';
import * as path from 'path';

interface DownloadOptions {
  outputDir: string;
  court?: string;
  maxPages?: number;
  importToDb: boolean;
  resume: boolean;
  batchSize: number;
}

const logger = new Logger('BatchedAPIDownload');

async function main() {
  console.log('🏛️  UK CASE LAW BATCHED DOWNLOADER');
  console.log('===================================');
  console.log('');

  // Parse command line arguments
  const options = parseArgs();

  logger.info(`Output directory: ${options.outputDir}`);
  logger.info(`Court filter: ${options.court || 'all'}`);
  logger.info(`Import to DB: ${options.importToDb}`);
  logger.info(`Resume mode: ${options.resume}`);
  logger.info('');

  const api = new FindCaseLawAPI();

  // Check for resume
  let startPage = 1;
  if (options.resume) {
    const progressFile = path.join(options.outputDir, 'progress.json');
    if (fs.existsSync(progressFile)) {
      const progress = JSON.parse(fs.readFileSync(progressFile, 'utf-8'));
      logger.info(`📂 Resuming from previous session: ${progress.successfulCases} cases already downloaded`);
      // We would need to track page in progress for proper resume
      // For now, resume just continues adding to existing files
    }
  }

  // Setup progress callback
  const onProgress = (progress: BatchDownloadProgress) => {
    const percent = ((progress.currentPage / progress.totalPages) * 100).toFixed(1);
    process.stdout.write(
      `\r📊 Page ${progress.currentPage}/${progress.totalPages} (${percent}%) | ` +
      `Cases: ${progress.casesProcessed} ✅ ${progress.casesFailedTotal} ❌ | ` +
      `Batch files: ${progress.batchFilesCreated}    `
    );
  };

  try {
    // Download to JSONL batch files
    logger.info('📥 Starting download...');
    const downloadResult = await api.downloadAllToJsonl(
      options.outputDir,
      options.court ? { courts: [options.court] } : undefined,
      {
        onProgress,
        maxPages: options.maxPages,
        startPage
      }
    );

    console.log('\n');
    logger.info('✅ Download complete!');
    logger.info(`   Total cases: ${downloadResult.successfulCases}`);
    logger.info(`   Failed: ${downloadResult.failedCases}`);
    logger.info(`   Batch files: ${downloadResult.batchFiles.length}`);
    logger.info(`   Duration: ${Math.round((downloadResult.endTime.getTime() - downloadResult.startTime.getTime()) / 1000)}s`);

    // Print batch files
    console.log('\n📁 Batch files created:');
    for (const batchFile of downloadResult.batchFiles) {
      const stats = fs.statSync(batchFile);
      const sizeMB = (stats.size / 1024 / 1024).toFixed(2);
      console.log(`   ${path.basename(batchFile)}: ${sizeMB} MB`);
    }

    // Import to database if requested
    if (options.importToDb) {
      console.log('\n');
      logger.info('💾 Importing to PostgreSQL...');
      await importBatchesToDatabase(downloadResult.batchFiles, api, options.batchSize);
    }

  } catch (error) {
    logger.error('❌ Download failed:', error);
    process.exit(1);
  }
}

/**
 * Import JSONL batch files to PostgreSQL using BatchOperationService
 */
async function importBatchesToDatabase(batchFiles: string[], api: FindCaseLawAPI, batchSize: number) {
  // Initialize database connection
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
    logger.info('📊 Database connection established');
  }

  const batchService = new BatchOperationService(AppDataSource, {
    defaultBatchSize: batchSize,
    maxConcurrentConnections: 10,
    enableMetrics: true
  });

  let totalImported = 0;
  let totalFailed = 0;

  for (const batchFile of batchFiles) {
    logger.info(`📥 Importing: ${path.basename(batchFile)}`);

    try {
      // Stream cases from file to avoid loading all into memory
      const cases = [];
      for await (const ukCase of api.streamBatchFile(batchFile)) {
        cases.push(ukCase);

        // Process in batches
        if (cases.length >= batchSize) {
          const result = await batchService.processBatch(cases);
          totalImported += result.casesProcessed;
          if (!result.success) {
            totalFailed += cases.length - result.casesProcessed;
          }
          cases.length = 0; // Clear array
        }
      }

      // Process remaining cases
      if (cases.length > 0) {
        const result = await batchService.processBatch(cases);
        totalImported += result.casesProcessed;
        if (!result.success) {
          totalFailed += cases.length - result.casesProcessed;
        }
      }

      logger.info(`   ✅ Imported from ${path.basename(batchFile)}`);

    } catch (error) {
      logger.error(`   ❌ Failed to import ${path.basename(batchFile)}:`, error);
    }
  }

  // Get final metrics
  const metrics = batchService.getMetrics();
  logger.info('');
  logger.info('📊 Import Summary:');
  logger.info(`   Total imported: ${totalImported}`);
  logger.info(`   Failed: ${totalFailed}`);
  logger.info(`   Throughput: ${metrics.throughputPerHour.toFixed(0)} cases/hour`);
  logger.info(`   Error rate: ${(metrics.errorRate * 100).toFixed(2)}%`);

  await batchService.shutdown();
  await AppDataSource.destroy();
}

/**
 * Parse command line arguments
 */
function parseArgs(): DownloadOptions {
  const args = process.argv.slice(2);
  const options: DownloadOptions = {
    outputDir: path.join(process.cwd(), 'rulings'),
    importToDb: false,
    resume: false,
    batchSize: 100
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '--court' && args[i + 1]) {
      options.court = args[++i];
    } else if (arg === '--output' && args[i + 1]) {
      options.outputDir = args[++i];
    } else if (arg === '--max-pages' && args[i + 1]) {
      options.maxPages = parseInt(args[++i]);
    } else if (arg === '--import') {
      options.importToDb = true;
    } else if (arg === '--resume') {
      options.resume = true;
    } else if (arg === '--batch-size' && args[i + 1]) {
      options.batchSize = parseInt(args[++i]);
    } else if (arg === '--help') {
      printHelp();
      process.exit(0);
    }
  }

  return options;
}

function printHelp() {
  console.log(`
UK Case Law Batched Downloader

Downloads court cases from National Archives API into JSONL batch files.

Usage:
  npx ts-node src/scripts/batched-api-download.ts [options]

Options:
  --court <code>     Filter by court (uksc, ewca-civ, ewca-crim, ewhc, ukut, ukftt)
  --output <dir>     Output directory (default: ./rulings)
  --max-pages <n>    Limit to first N pages (for testing)
  --import           Also import to PostgreSQL database
  --resume           Resume from previous progress
  --batch-size <n>   Database batch size (default: 100)
  --help             Show this help

Examples:
  # Download all courts to JSONL files
  npx ts-node src/scripts/batched-api-download.ts

  # Download only Supreme Court cases
  npx ts-node src/scripts/batched-api-download.ts --court uksc

  # Download and import to database
  npx ts-node src/scripts/batched-api-download.ts --import

  # Test with first 5 pages
  npx ts-node src/scripts/batched-api-download.ts --max-pages 5

Output:
  rulings/
  ├── batches/
  │   ├── uksc.jsonl           # Supreme Court cases
  │   ├── ewca_civ_2024.jsonl  # Court of Appeal by year
  │   ├── ewhc_kb_2024_q1.jsonl # High Court by quarter
  │   └── ...
  └── progress.json            # Download progress for resume
`);
}

// Enhanced error handling
process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection:', reason);
  process.exit(1);
});

process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught Exception:', error);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n⏸️  Download interrupted. Progress saved to progress.json');
  process.exit(0);
});

if (require.main === module) {
  main().catch(console.error);
}

export { main as runBatchedDownload };
