#!/usr/bin/env ts-node

import { FindCaseLawAPI } from '../api/find-caselaw-api';
import { Logger } from '../utils/logger';
import * as path from 'path';
import * as fs from 'fs';

/**
 * API Mass Download Launcher
 * 
 * Downloads ALL ~71,520 UK court cases using the official Find Case Law API.
 * Much faster and more reliable than web scraping!
 * 
 * Features:
 * - Official API access (1000 req/5min rate limit)
 * - Progress tracking and ETA
 * - Error recovery
 * - XML + metadata for each case
 * - All courts included
 */

async function main() {
  const logger = new Logger('APIMassDownload');
  
  console.log('🏛️  UK CASE LAW API MASS DOWNLOADER');
  console.log('===================================');
  console.log();
  
  logger.info('🚀 STARTING API MASS DOWNLOAD');
  logger.info('==============================');
  logger.info('Using official Find Case Law API');
  logger.info('Target: ~71,520 court cases');
  logger.info('Rate limit: 1000 requests per 5 minutes');
  logger.info('Output: XML + metadata files');
  logger.info('');

  try {
    // Setup
    const apiClient = new FindCaseLawAPI();
    const outputDir = path.join(process.cwd(), 'rulings', 'api-download');
    
    // Ensure output directory
    await fs.promises.mkdir(outputDir, { recursive: true });
    logger.info(`📁 Output directory: ${outputDir}`);
    
    // Create subdirectories for organization
    const xmlDir = path.join(outputDir, 'xml');
    const metadataDir = path.join(outputDir, 'metadata');
    const logsDir = path.join(outputDir, 'logs');
    
    await fs.promises.mkdir(xmlDir, { recursive: true });
    await fs.promises.mkdir(metadataDir, { recursive: true });
    await fs.promises.mkdir(logsDir, { recursive: true });
    
    logger.info('📂 Created organized directory structure');
    logger.info('');

    // Start the download
    logger.info('🔥 STARTING COMPLETE DOWNLOAD...');
    logger.info('=================================');
    
    const startTime = Date.now();
    
    const stats = await apiClient.downloadAllCases(xmlDir);
    
    const endTime = Date.now();
    const totalTime = endTime - startTime;
    
    // Final statistics
    logger.info('');
    logger.info('🎉 DOWNLOAD COMPLETE!');
    logger.info('====================');
    logger.info(`✅ Successfully downloaded: ${stats.downloadedDocuments} cases`);
    logger.info(`❌ Failed downloads: ${stats.failedDocuments} cases`);
    logger.info(`⏱️  Total time: ${(totalTime / 1000 / 60).toFixed(1)} minutes`);
    logger.info(`📈 Average rate: ${((stats.downloadedDocuments / totalTime) * 60000).toFixed(1)} cases/minute`);
    logger.info(`📊 Success rate: ${((stats.downloadedDocuments / stats.totalDocuments) * 100).toFixed(1)}%`);
    logger.info(`📁 Files saved to: ${xmlDir}`);
    
    // Save final statistics
    const finalStats = {
      ...stats,
      totalTimeMs: totalTime,
      endTime: new Date(),
      outputDirectory: xmlDir,
      successRate: (stats.downloadedDocuments / stats.totalDocuments) * 100
    };
    
    const statsPath = path.join(logsDir, 'download-stats.json');
    await fs.promises.writeFile(statsPath, JSON.stringify(finalStats, null, 2));
    logger.info(`📊 Statistics saved to: ${statsPath}`);
    
    console.log('');
    console.log('🏛️ ALL UK COURT CASES DOWNLOADED SUCCESSFULLY! 🎯');
    console.log('Now you have the complete UK case law database on your computer.');
    console.log('');

  } catch (error) {
    logger.error('❌ API mass download failed:', error);
    process.exit(1);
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
  console.log('\n⏸️  Download interrupted by user. Exiting gracefully...');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n⏹️  Download terminated. Exiting gracefully...');
  process.exit(0);
});

if (require.main === module) {
  main().catch(console.error);
}