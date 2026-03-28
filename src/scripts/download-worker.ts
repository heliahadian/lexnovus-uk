#!/usr/bin/env ts-node

import { FindCaseLawAPI } from '../api/find-caselaw-api';
import { Logger } from '../utils/logger';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Download Worker Process
 * 
 * Runs as a separate process to download a specific range of pages
 * at maximum speed (150 cases/minute)
 */

const config = JSON.parse(process.env.WORKER_CONFIG || '{}');
const logger = new Logger(`Worker-${config.workerId}`);

async function runWorker() {
  logger.info(`🚀 Worker ${config.workerId} starting: Pages ${config.startPage}-${config.endPage}`);
  
  // Ensure output directory exists
  await fs.promises.mkdir(config.outputDir, { recursive: true });
  
  // Create modified API client with faster rate limiting
  const api = new FindCaseLawAPI();
  
  let casesDownloaded = 0;
  let startTime = Date.now();
  let currentPage = config.startPage;
  
  try {
    while (currentPage <= config.endPage) {
      // Download page
      const feedData = await api.getAtomFeed(currentPage, 50);
      
      // Process all cases on this page in parallel
      const downloadPromises = feedData.documents.map(async (doc) => {
        try {
          await downloadCaseFast(doc, config.outputDir);
          casesDownloaded++;
          
          // Report progress every 100 cases
          if (casesDownloaded % 100 === 0) {
            const elapsed = (Date.now() - startTime) / 60000; // minutes
            const rate = casesDownloaded / elapsed;
            
            process.send?.({
              type: 'progress',
              data: `Page ${currentPage}/${config.endPage}, ${casesDownloaded} cases, ${rate.toFixed(0)} cases/min`
            });
          }
        } catch (error) {
          logger.warn(`Failed to download ${doc.uri}`);
        }
      });
      
      await Promise.all(downloadPromises);
      currentPage++;
      
      // Minimal delay between pages (100ms instead of 200ms)
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    
    // Calculate final statistics
    const totalTime = (Date.now() - startTime) / 60000; // minutes
    const averageRate = casesDownloaded / totalTime;
    
    logger.info(`✅ Worker ${config.workerId} complete: ${casesDownloaded} cases in ${totalTime.toFixed(1)}m`);
    
    process.send?.({
      type: 'complete',
      data: {
        workerId: config.workerId,
        casesDownloaded,
        averageRate,
        totalTime
      }
    });
    
  } catch (error) {
    logger.error(`Worker ${config.workerId} failed:`, error);
    process.send?.({
      type: 'error',
      data: (error as any).message || String(error)
    });
    process.exit(1);
  }
}

async function downloadCaseFast(doc: any, outputDir: string): Promise<void> {
  if (!doc.xmlUrl) return;
  
  try {
    // Use axios directly for faster downloads
    const axios = require('axios');
    const response = await axios.get(doc.xmlUrl, {
      timeout: 10000, // 10 second timeout
      maxRedirects: 5
    });
    
    // Generate filename
    const filename = generateFilename(doc);
    const filepath = path.join(outputDir, filename);
    
    // Save XML content
    await fs.promises.writeFile(filepath, response.data, 'utf8');
    
    // Save metadata
    const metadataPath = path.join(outputDir, filename.replace('.xml', '.metadata.json'));
    await fs.promises.writeFile(metadataPath, JSON.stringify(doc, null, 2), 'utf8');
    
  } catch (error) {
    throw error;
  }
}

function generateFilename(doc: any): string {
  let name = doc.uri.replace(/[\/\\:*?"<>|]/g, '_');
  
  if (doc.neutralCitation) {
    const citation = doc.neutralCitation.replace(/[\/\\:*?"<>|]/g, '_');
    name = `${citation}_${name}`;
  }
  
  // Add page number to prevent conflicts
  const pageNum = doc.id.match(/page-(\d+)/)?.[1] || '0';
  return `page${pageNum}_${name}.xml`;
}

// Run the worker
runWorker().catch((error) => {
  logger.error('Worker failed:', error);
  process.exit(1);
});