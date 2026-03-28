#!/usr/bin/env ts-node

// AI Processing Demo Script
// Demonstrates production-ready AI argument extraction from UK court cases

import dotenv from 'dotenv';
import { createConnection } from 'typeorm';
import { Logger } from '../utils/logger';
import { UKCourtDecision } from '../database/entities/uk-case.entity';
import { 
  AIExtractionService,
  AIBatchProcessor,
  ArgumentValidator,
  UKLegalPrompts,
  AIProcessingFactory,
  AI_PROCESSING_CONFIG
} from '../ai';
import { JobPriority } from '../services/queue-types';

dotenv.config();

async function demonstrateAIProcessing() {
  logger.info('Starting AI Processing Demonstration for LexNovus UK');

  try {
    // Initialize database connection
    const connection = await createConnection();
    logger.info('Database connected successfully');

    // Create AI processing services
    const extractionService = AIProcessingFactory.createExtractionService();
    const batchProcessor = AIProcessingFactory.createBatchProcessor({
      host: process.env.REDIS_HOST || 'localhost',
      port: parseInt(process.env.REDIS_PORT || '6379'),
      password: process.env.REDIS_PASSWORD
    });
    const validator = AIProcessingFactory.createValidator();
    const prompts = AIProcessingFactory.createPromptService();

    logger.info('AI services initialized successfully');

    // Check service health
    const healthCheck = await AIProcessingFactory.checkServiceHealth(
      extractionService,
      batchProcessor,
      validator
    );
    
    logger.info('Service health check completed', { 
      overallHealth: healthCheck.overallHealth,
      aiServiceHealthy: healthCheck.aiExtractionService.status,
      batchProcessorHealthy: healthCheck.batchProcessor.status
    });

    // Fetch sample cases for processing
    logger.info('Fetching UK court cases for demonstration...');
    const sampleCases = await connection.getRepository(UKCourtDecision)
      .createQueryBuilder('case')
      .where('case.processed = :processed', { processed: false })
      .andWhere('case.fullText IS NOT NULL')
      .andWhere('LENGTH(case.fullText) > :minLength', { minLength: 1000 })
      .orderBy('case.judgmentDate', 'DESC')
      .limit(10) // Small batch for demo
      .getMany();

    if (sampleCases.length === 0) {
      logger.warn('No unprocessed cases found for demonstration');
      return;
    }

    logger.info(`Found ${sampleCases.length} cases for processing demonstration`);

    // Demonstrate single case processing
    logger.info('=== SINGLE CASE PROCESSING DEMONSTRATION ===');
    const firstCase = sampleCases[0];
    logger.info(`Processing single case: ${firstCase.neutralCitation}`);

    const singleCaseStart = Date.now();
    const singleExtraction = await extractionService.extractLegalArguments(firstCase);
    const singleCaseTime = Date.now() - singleCaseStart;

    logger.info('Single case processing completed', {
      caseId: firstCase.id,
      citation: firstCase.neutralCitation,
      processingTime: singleCaseTime,
      accuracy: singleExtraction.metadata.accuracy,
      argumentCount: singleExtraction.arguments.length,
      entityCount: singleExtraction.entities.length,
      precedentCount: singleExtraction.precedentRelationships.length
    });

    // Demonstrate validation
    logger.info('=== ARGUMENT VALIDATION DEMONSTRATION ===');
    const validationResult = await validator.validateExtraction(singleExtraction);
    
    logger.info('Validation completed', {
      accuracy: validationResult.accuracy,
      confidence: validationResult.confidence,
      issueCount: validationResult.issues.length,
      passedChecks: validationResult.passedChecks.length,
      failedChecks: validationResult.failedChecks.length
    });

    if (validationResult.issues.length > 0) {
      logger.info('Validation issues found', {
        criticalIssues: validationResult.issues.filter(i => i.severity === 'critical').length,
        highIssues: validationResult.issues.filter(i => i.severity === 'high').length,
        recommendations: validationResult.recommendations
      });
    }

    // Demonstrate batch processing
    logger.info('=== BATCH PROCESSING DEMONSTRATION ===');
    const batchCases = sampleCases.slice(1, 6); // Process 5 cases in batch
    const batchId = `demo-batch-${Date.now()}`;

    logger.info(`Starting batch processing of ${batchCases.length} cases`, { batchId });

    const batchStart = Date.now();
    const batchCoordination = await batchProcessor.processCaseBatch(
      batchCases,
      batchId,
      JobPriority.HIGH
    );
    
    logger.info('Batch processing initiated', {
      batchId: batchCoordination.batchId,
      totalCases: batchCoordination.totalCases,
      chunksCreated: batchCoordination.chunksCreated,
      estimatedCompletion: batchCoordination.estimatedCompletion,
      status: batchCoordination.status
    });

    // Wait for batch to complete (simplified for demo)
    logger.info('Waiting for batch completion...');
    await new Promise(resolve => setTimeout(resolve, 30000)); // 30 second wait

    // Get processing statistics
    const processingStats = batchProcessor.getProcessingStats();
    logger.info('Current processing statistics', {
      totalCases: processingStats.totalCases,
      processedCases: processingStats.processedCases,
      failedCases: processingStats.failedCases,
      averageProcessingTime: processingStats.averageProcessingTime,
      throughputPerHour: processingStats.throughputPerHour,
      tokensUsed: processingStats.tokensUsed,
      estimatedCost: processingStats.estimatedCost
    });

    // Demonstrate priority-based processing
    logger.info('=== PRIORITY-BASED PROCESSING DEMONSTRATION ===');
    const priorityCases = sampleCases.slice(-3); // Last 3 cases
    logger.info(`Processing ${priorityCases.length} cases by priority`);

    const priorityResults = await batchProcessor.processCasesByPriority(priorityCases);
    logger.info('Priority processing completed', {
      processedCount: priorityResults.length,
      averageAccuracy: priorityResults.reduce((sum, r) => sum + r.metadata.accuracy, 0) / priorityResults.length
    });

    // Demonstrate extraction quality analysis
    logger.info('=== EXTRACTION QUALITY ANALYSIS ===');
    const allExtractions = [singleExtraction, ...priorityResults];
    const qualityMetrics = analyzeExtractionQuality(allExtractions);
    
    logger.info('Quality analysis completed', qualityMetrics);

    // Update database to mark cases as processed
    logger.info('Updating processed cases in database...');
    const processedCaseIds = allExtractions.map(e => e.caseId);
    await connection.getRepository(UKCourtDecision)
      .createQueryBuilder()
      .update()
      .set({ processed: true })
      .whereInIds(processedCaseIds)
      .execute();

    logger.info(`Marked ${processedCaseIds.length} cases as processed`);

    // Final service health check
    const finalHealthCheck = await AIProcessingFactory.checkServiceHealth(
      extractionService,
      batchProcessor,
      validator
    );

    logger.info('Final service health check', {
      overallHealth: finalHealthCheck.overallHealth,
      processingStats: finalHealthCheck.batchProcessor.processingStats
    });

    logger.info('=== AI PROCESSING DEMONSTRATION COMPLETED ===');
    logger.info('Summary', {
      totalCasesProcessed: allExtractions.length,
      averageAccuracy: qualityMetrics.averageAccuracy,
      totalArguments: qualityMetrics.totalArguments,
      totalEntities: qualityMetrics.totalEntities,
      totalPrecedents: qualityMetrics.totalPrecedents,
      demonstrationComplete: true
    });

    await connection.close();

  } catch (error) {
    logger.error('AI processing demonstration failed', { 
      error: error instanceof Error ? error.message : String(error)
    });
    throw error;
  }
}

/**
 * Analyze quality metrics across multiple extractions
 */
function analyzeExtractionQuality(extractions: any[]) {
  const totalArguments = extractions.reduce((sum, e) => sum + e.arguments.length, 0);
  const totalEntities = extractions.reduce((sum, e) => sum + e.entities.length, 0);
  const totalPrecedents = extractions.reduce((sum, e) => sum + e.precedentRelationships.length, 0);
  
  const averageAccuracy = extractions.reduce((sum, e) => sum + e.metadata.accuracy, 0) / extractions.length;
  const averageProcessingTime = extractions.reduce((sum, e) => sum + e.metadata.processingTime, 0) / extractions.length;
  
  const argumentsPerCase = totalArguments / extractions.length;
  const entitiesPerCase = totalEntities / extractions.length;
  const precedentsPerCase = totalPrecedents / extractions.length;

  const highAccuracyCases = extractions.filter(e => e.metadata.accuracy >= AI_PROCESSING_CONFIG.MIN_ACCURACY_THRESHOLD);
  const highQualityPercentage = (highAccuracyCases.length / extractions.length) * 100;

  return {
    totalExtractions: extractions.length,
    totalArguments,
    totalEntities, 
    totalPrecedents,
    averageAccuracy: Math.round(averageAccuracy * 100) / 100,
    averageProcessingTime: Math.round(averageProcessingTime),
    argumentsPerCase: Math.round(argumentsPerCase * 10) / 10,
    entitiesPerCase: Math.round(entitiesPerCase * 10) / 10,
    precedentsPerCase: Math.round(precedentsPerCase * 10) / 10,
    highQualityPercentage: Math.round(highQualityPercentage * 10) / 10,
    productionReady: highQualityPercentage >= 95
  };
}

// Self-executing demonstration
if (require.main === module) {
  demonstrateAIProcessing()
    .then(() => {
      logger.info('Demonstration completed successfully');
      process.exit(0);
    })
    .catch((error) => {
      logger.error('Demonstration failed', { error });
      process.exit(1);
    });
}

export { demonstrateAIProcessing, analyzeExtractionQuality };