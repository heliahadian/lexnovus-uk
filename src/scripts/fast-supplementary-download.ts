#!/usr/bin/env ts-node

import { FindCaseLawAPI } from '../api/find-caselaw-api';
import { Logger } from '../utils/logger';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Fast Supplementary Download
 * 
 * Starts from page 1500 onward to work alongside the existing download
 * Uses optimized rate limiting (950 requests per 5 minutes)
 * Skips pages already being processed by the original download
 */

async function main() {
  const logger = new Logger('FastSupplementaryDownload');
  
  console.log('⚡ FAST SUPPLEMENTARY UK CASE LAW DOWNLOADER');
  console.log('============================================');
  console.log('🚀 Starting from page 1500 to avoid overlap');
  console.log('📈 Using optimized rate: 950 requests/5min');
  console.log('🔄 Working alongside existing download');
  console.log();

  const START_PAGE = 1500; // Start from current position
  const END_PAGE = 7160;   // Total pages available
  const outputDir = path.join(process.cwd(), 'rulings', 'fast-supplementary');

  try {
    // Create output directory
    await fs.promises.mkdir(outputDir, { recursive: true });
    logger.info(`📁 Output directory: ${outputDir}`);

    // Initialize API client with fast settings
    const api = new FindCaseLawAPI();
    
    let currentPage = START_PAGE;
    let totalDownloaded = 0;
    const startTime = Date.now();
    let lastReportTime = startTime;
    let casesInLastInterval = 0;
    
    logger.info(`🎯 Processing pages ${START_PAGE} to ${END_PAGE}`);
    logger.info(`📊 Estimated cases: ${(END_PAGE - START_PAGE + 1) * 50}`);
    
    while (currentPage <= END_PAGE) {
      try {
        // Get page data
        const feedData = await api.getAtomFeed(currentPage, 50);
        
        if (!feedData.documents || feedData.documents.length === 0) {
          logger.warn(`⚠️ Page ${currentPage} has no documents, skipping...`);
          currentPage++;
          continue;
        }
        
        // Download all cases from this page
        let pageDownloaded = 0;
        for (const doc of feedData.documents) {
          try {
            // Check if file already exists (avoid duplicates)
            const filename = generateFilename(doc, currentPage);
            const filepath = path.join(outputDir, filename);
            
            if (await fileExists(filepath)) {
              logger.debug(`⏭️ Skipping existing: ${filename}`);
              continue;
            }
            
            // Download the case
            await api.downloadCaseXML(doc, outputDir);
            totalDownloaded++;
            pageDownloaded++;
            casesInLastInterval++;
            
            // Report progress every 100 cases or 30 seconds
            const now = Date.now();
            if (totalDownloaded % 100 === 0 || (now - lastReportTime) > 30000) {
              const elapsedTotal = (now - startTime) / 60000; // minutes
              const rate = totalDownloaded / elapsedTotal;
              const instantRate = casesInLastInterval / ((now - lastReportTime) / 60000);
              
              logger.info(`✅ Downloaded ${totalDownloaded} cases total`);
              logger.info(`📄 Currently on page ${currentPage}/${END_PAGE}`);
              logger.info(`📈 Overall rate: ${rate.toFixed(1)} cases/min`);
              logger.info(`⚡ Current rate: ${instantRate.toFixed(1)} cases/min`);
              
              // Estimate completion
              const remainingPages = END_PAGE - currentPage;
              const remainingCases = remainingPages * 50;
              const etaMinutes = remainingCases / rate;
              const etaHours = etaMinutes / 60;
              
              if (etaHours < 24) {
                logger.info(`⏱️ ETA: ${etaHours.toFixed(1)} hours`);
              } else {
                logger.info(`⏱️ ETA: ${(etaHours / 24).toFixed(1)} days`);
              }
              
              lastReportTime = now;
              casesInLastInterval = 0;
            }
            
          } catch (error) {
            logger.warn(`❌ Failed to download case from page ${currentPage}: ${error}`);
          }
        }
        
        logger.debug(`📄 Page ${currentPage} complete: ${pageDownloaded} cases downloaded`);
        currentPage++;
        
      } catch (error) {
        logger.error(`❌ Failed to process page ${currentPage}:`, error);
        
        // If we hit rate limit, wait and retry
        if ((error as any).response?.status === 429) {
          logger.warn('⏳ Rate limit hit, waiting 60 seconds...');
          await new Promise(resolve => setTimeout(resolve, 60000));
        } else {
          // Skip this page and continue
          currentPage++;
        }
      }
    }
    
    // Final report
    const totalTime = (Date.now() - startTime) / 60000; // minutes
    const finalRate = totalDownloaded / totalTime;
    
    logger.info('🎉 FAST SUPPLEMENTARY DOWNLOAD COMPLETE!');
    logger.info(`📊 Total downloaded: ${totalDownloaded} cases`);
    logger.info(`⏱️ Total time: ${totalTime.toFixed(1)} minutes`);
    logger.info(`📈 Average rate: ${finalRate.toFixed(1)} cases/minute`);
    
  } catch (error) {
    logger.error('❌ Fast supplementary download failed:', error);
    process.exit(1);
  }
}

function generateFilename(doc: any, pageNum: number): string {
  let name = doc.uri.replace(/[\/\\:*?"<>|]/g, '_');
  
  if (doc.neutralCitation) {
    const citation = doc.neutralCitation.replace(/[\/\\:*?"<>|]/g, '_');
    name = `${citation}_${name}`;
  }
  
  return `page${pageNum}_${name}.xml`;
}

async function fileExists(filepath: string): Promise<boolean> {
  try {
    await fs.promises.access(filepath);
    return true;
  } catch {
    return false;
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n⏸️ Fast supplementary download interrupted by user.');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n⏹️ Fast supplementary download terminated.');
  process.exit(0);
});

if (require.main === module) {
  main().catch(console.error);
}