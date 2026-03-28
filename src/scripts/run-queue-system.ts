#!/usr/bin/env ts-node

/**
 * LexNovus UK Queue System - Production Example
 * 
 * This script demonstrates how to start and manage the complete queue processing system
 * for handling 12,000 case processing jobs across 6 UK courts.
 * 
 * Features demonstrated:
 * - Redis-based job queuing with Bull
 * - Batch processing with 20 chunks of 100 cases each per court
 * - Load balancing across 60 concurrent scrapers
 * - Court prioritization (UKSC > EWCA > EWHC)
 * - Circuit breakers and dead letter queues
 * - Real-time progress tracking
 * - Web-based monitoring dashboard
 */

import { QueueOrchestrator, DefaultQueueOrchestratorConfig } from '../services/queue-orchestrator';
import { UKCourt } from '../scraper/types';
import { Logger } from '../utils/logger';

async function runQueueSystem() {
  logger.info('🚀 Starting LexNovus UK Queue Processing System');
  
  // Create orchestrator with default configuration
  const orchestrator = new QueueOrchestrator(DefaultQueueOrchestratorConfig);

  // Set up event listeners for monitoring
  setupEventListeners(orchestrator);

  try {
    // Step 1: Initialize the entire system
    logger.info('📋 Initializing queue processing system...');
    await orchestrator.initialize();
    
    // Step 2: Display system status
    const status = await orchestrator.getSystemStatus();
    logger.info('✅ System initialized successfully');
    logger.info(`📊 System Status: ${JSON.stringify({
      uptime: `${Math.round(status.uptime / 1000)}s`,
      redisMemory: `${Math.round(status.resourceUsage.redisMemory / 1024 / 1024)}MB`,
      activeWorkers: status.resourceUsage.activeWorkers
    }, null, 2)}`);

    // Step 3: Start processing all 6 courts with standard configuration
    // This creates 120 total chunks (20 chunks × 6 courts)
    logger.info('🏛️  Starting full court processing (6 courts, ~2000 cases each)');
    await orchestrator.startFullCourtProcessing();

    // Step 4: Monitor progress
    logger.info('📈 Starting progress monitoring...');
    await monitorProgress(orchestrator);

    // Step 5: Handle graceful shutdown
    setupShutdownHandlers(orchestrator);

    logger.info('🌐 Queue system is running!');
    logger.info(`📱 Monitor dashboard: http://localhost:${DefaultQueueOrchestratorConfig.monitoring.port}/dashboard`);
    logger.info(`🔧 Bull board: http://localhost:${DefaultQueueOrchestratorConfig.monitoring.port}/admin/queues`);
    logger.info('Press Ctrl+C to stop');

  } catch (error) {
    logger.error('❌ Failed to start queue system:', error);
    await orchestrator.shutdown();
    process.exit(1);
  }
}

/**
 * Set up event listeners for system monitoring
 */
function setupEventListeners(orchestrator: QueueOrchestrator) {
  orchestrator.on('system:initialized', () => {
    logger.info('✨ Queue orchestrator fully initialized');
  });

  orchestrator.on('processing:started', (data) => {
    logger.info(`🎯 Processing started: ${data.totalBatches} batches, ${data.totalCourts} courts, ~${data.estimatedCases} cases`);
  });

  orchestrator.on('batch:created', (data) => {
    logger.info(`📦 Batch created: ${data.batchId} for ${data.court} (${data.chunks} chunks, ${data.totalCases} cases)`);
  });

  orchestrator.on('batch:completed', (data) => {
    const successRate = data.chunksCompleted / (data.chunksCompleted + data.chunksFailed) * 100;
    logger.info(`✅ Batch completed: ${data.batchId} for ${data.court} (${successRate.toFixed(1)}% success rate)`);
  });

  orchestrator.on('circuit_breaker:opened', (data) => {
    logger.warn(`⚠️  Circuit breaker opened for ${data.queueType}: ${data.failureCount} failures`);
  });

  orchestrator.on('dead_letter:added', (data) => {
    logger.warn(`💀 Job moved to dead letter queue: ${data.jobId} (${data.reason})`);
  });

  orchestrator.on('alert:created', (alert) => {
    const emoji = alert.severity === 'critical' ? '🚨' : alert.severity === 'high' ? '⚠️' : '📋';
    logger.warn(`${emoji} Alert: [${alert.severity.toUpperCase()}] ${alert.message}`);
  });

  orchestrator.on('health:critical', (data) => {
    logger.error(`🚨 CRITICAL HEALTH ISSUE: ${data.issue}`);
  });

  orchestrator.on('health:warning', (data) => {
    logger.warn(`⚠️  Health warning: ${data.issue}`);
    if (data.queues) {
      logger.warn(`   Affected queues: ${data.queues.join(', ')}`);
    }
  });

  orchestrator.on('redis:error', (error) => {
    logger.error('🔴 Redis connection error:', error);
  });

  orchestrator.on('redis:reconnecting', () => {
    logger.warn('🟡 Redis reconnecting...');
  });

  orchestrator.on('redis:connected', () => {
    logger.info('🟢 Redis connected');
  });
}

/**
 * Monitor and display progress periodically
 */
async function monitorProgress(orchestrator: QueueOrchestrator) {
  const progressInterval = setInterval(async () => {
    try {
      const report = await orchestrator.getProgressReport();
      const status = await orchestrator.getSystemStatus();
      
      // Display progress summary
      logger.info('📊 PROGRESS REPORT');
      logger.info(`   Overall Progress: ${report.overallProgress.toFixed(1)}%`);
      logger.info(`   Cases Processed: ${status.processingStats.totalCasesProcessed.toLocaleString()}`);
      logger.info(`   Throughput: ${status.processingStats.currentThroughput} cases/hour`);
      logger.info(`   Active Batches: ${status.processingStats.totalBatchesCreated - status.processingStats.totalBatchesCompleted}`);
      
      // Display court progress
      logger.info('🏛️  COURT PROGRESS:');
      for (const court of report.courtProgress.slice(0, 6)) { // Show first 6 courts
        const eta = court.estimatedCompletion 
          ? ` (ETA: ${court.estimatedCompletion.toLocaleTimeString()})`
          : '';
        logger.info(`   ${court.court}: ${court.progress.toFixed(1)}% - ${court.status}${eta}`);
      }

      // Display queue status
      logger.info('⚙️  QUEUE STATUS:');
      for (const queue of report.queueStatus) {
        logger.info(`   ${queue.queue}: ${queue.active} active, ${queue.waiting} waiting, ${queue.failed} failed`);
      }

      // Display recent issues
      if (report.recentIssues.length > 0) {
        logger.info('🚨 RECENT ISSUES:');
        for (const issue of report.recentIssues.slice(0, 3)) {
          logger.warn(`   ${issue.timestamp.toLocaleTimeString()}: ${issue.message}`);
        }
      }

      logger.info('─'.repeat(80));

    } catch (error) {
      logger.error('Failed to get progress report:', error);
    }
  }, 30000); // Every 30 seconds

  // Clean up interval on shutdown
  process.on('SIGINT', () => {
    clearInterval(progressInterval);
  });
}

/**
 * Set up graceful shutdown handlers
 */
function setupShutdownHandlers(orchestrator: QueueOrchestrator) {
  const shutdown = async (signal: string) => {
    logger.info(`🛑 Received ${signal}, shutting down gracefully...`);
    
    try {
      await orchestrator.shutdown();
      logger.info('✅ Graceful shutdown completed');
      process.exit(0);
    } catch (error) {
      logger.error('❌ Error during shutdown:', error);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Handle uncaught exceptions
  process.on('uncaughtException', async (error) => {
    logger.error('💥 Uncaught exception:', error);
    try {
      await orchestrator.emergencyStop();
    } catch (shutdownError) {
      logger.error('Failed to emergency stop:', shutdownError);
    }
    process.exit(1);
  });

  process.on('unhandledRejection', async (reason, promise) => {
    logger.error('💥 Unhandled rejection at:', promise, 'reason:', reason);
    try {
      await orchestrator.emergencyStop();
    } catch (shutdownError) {
      logger.error('Failed to emergency stop:', shutdownError);
    }
    process.exit(1);
  });
}

/**
 * Demo function to show custom batch creation
 */
async function demoCustomBatch(orchestrator: QueueOrchestrator) {
  logger.info('🎯 Creating custom batch for UKSC cases');
  
  const batchId = await orchestrator.createCustomBatch({
    court: UKCourt.UKSC,
    totalCases: 500,
    chunkSize: 50, // Smaller chunks for high-priority court
    dateRange: {
      from: new Date('2024-01-01'),
      to: new Date('2024-12-31'),
    },
  });

  logger.info(`✅ Custom batch created: ${batchId}`);
  return batchId;
}

/**
 * Main execution
 */
if (require.main === module) {
  runQueueSystem().catch((error) => {
    logger.error('💥 Fatal error:', error);
    process.exit(1);
  });
}

export { runQueueSystem };