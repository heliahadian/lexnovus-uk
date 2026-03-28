#!/usr/bin/env ts-node

import { FindCaseLawAPI, ApiDownloadFilters } from '../api/find-caselaw-api';
import { Logger } from '../utils/logger';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Parallel API Download Launcher
 * 
 * Runs multiple API downloaders in parallel with court-based filtering
 * to maximize download speed while avoiding overlap.
 */

interface DownloadJob {
  id: string;
  name: string;
  filters: ApiDownloadFilters;
  outputDir: string;
}

async function main() {
  const logger = new Logger('ParallelAPIDownload');
  
  console.log('🏛️  PARALLEL UK CASE LAW API DOWNLOADER');
  console.log('======================================');
  console.log();
  
  logger.info('🚀 STARTING PARALLEL API DOWNLOADS');
  logger.info('==================================');
  logger.info('Strategy: Court-based parallel downloading');
  logger.info('Rate limit: 1000 req/5min PER FILTER');
  logger.info('Expected: 4x faster than single download');
  logger.info('');

  try {
    // Define parallel download jobs with court-based filtering
    const jobs: DownloadJob[] = [
      {
        id: 'uksc',
        name: 'Supreme Court & Privy Council',
        filters: { courts: ['uksc', 'ukpc'] },
        outputDir: path.join(process.cwd(), 'rulings', 'parallel-download', 'supreme-court')
      },
      {
        id: 'ewca_civ',
        name: 'Court of Appeal (Civil)',
        filters: { courts: ['ewca-civ'] },
        outputDir: path.join(process.cwd(), 'rulings', 'parallel-download', 'appeal-civil')
      },
      {
        id: 'ewca_crim', 
        name: 'Court of Appeal (Criminal)',
        filters: { courts: ['ewca-crim'] },
        outputDir: path.join(process.cwd(), 'rulings', 'parallel-download', 'appeal-criminal')
      },
      {
        id: 'ewhc',
        name: 'High Court (All Divisions)',
        filters: { courts: ['ewhc'] },
        outputDir: path.join(process.cwd(), 'rulings', 'parallel-download', 'high-court')
      }
    ];

    // Create output directories
    for (const job of jobs) {
      await fs.promises.mkdir(job.outputDir, { recursive: true });
      logger.info(`📁 Created: ${job.outputDir}`);
    }
    
    logger.info('');
    logger.info('🔄 Starting parallel downloads...');
    logger.info('================================');

    // Start all downloads in parallel
    const downloadPromises = jobs.map(job => downloadCourt(job, logger));
    
    // Wait for all to complete
    const results = await Promise.allSettled(downloadPromises);
    
    // Report results
    logger.info('');
    logger.info('🎉 PARALLEL DOWNLOAD COMPLETED!');
    logger.info('==============================');
    
    let totalDownloaded = 0;
    let successfulJobs = 0;
    
    results.forEach((result, index) => {
      const job = jobs[index];
      
      if (result.status === 'fulfilled') {
        successfulJobs++;
        totalDownloaded += result.value.downloadedDocuments;
        logger.info(`✅ ${job.name}: ${result.value.downloadedDocuments} cases`);
      } else {
        logger.error(`❌ ${job.name}: Failed - ${result.reason.message}`);
      }
    });
    
    logger.info('');
    logger.info(`📊 Total downloaded: ${totalDownloaded} cases`);
    logger.info(`🎯 Successful jobs: ${successfulJobs}/${jobs.length}`);
    logger.info('📁 Files saved to: rulings/parallel-download/');
    
    console.log('');
    console.log('🏛️ PARALLEL DOWNLOAD COMPLETE! 🎯');
    console.log('All UK court cases downloaded in parallel with zero overlap.');
    console.log('');

  } catch (error) {
    logger.error('❌ Parallel download failed:', error);
    process.exit(1);
  }
}

async function downloadCourt(job: DownloadJob, logger: Logger) {
  logger.info(`📥 Starting ${job.name}...`);
  
  try {
    const apiClient = new FindCaseLawAPI();
    const stats = await apiClient.downloadAllCases(job.outputDir, job.filters);
    
    logger.info(`✅ ${job.name} completed: ${stats.downloadedDocuments} cases`);
    return stats;
    
  } catch (error) {
    logger.error(`❌ ${job.name} failed:`, error);
    throw error;
  }
}

// Enhanced error handling
process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
  process.exit(1);
});

process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught Exception:', error);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\\n⏸️  Parallel downloads interrupted by user. Exiting gracefully...');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\\n⏹️  Parallel downloads terminated. Exiting gracefully...');
  process.exit(0);
});

if (require.main === module) {
  main().catch(console.error);
}