// AI Processing Module Exports
// Main entry point for UK legal argument extraction services

// Core AI Services
export { AIExtractionService } from '../services/ai-extraction-service';
export { AIBatchProcessor } from './batch-processor';

// AI Types and Interfaces
export * from '../services/ai-types';

// UK Legal Processing Components
export { UKLegalPrompts } from './uk-legal-prompts';
export { ArgumentValidator } from './argument-validator';

// Re-export queue types for AI processing coordination
export {
  QueueType,
  JobPriority,
  JobStatus,
  BatchStatus,
  BatchJob,
  BatchJobData,
  BatchCoordination,
  AIProcessingConfig
} from '../services/queue-types';

// Production-ready configuration constants
export const AI_PROCESSING_CONFIG = {
  // GPT-4o Model Configuration
  MODEL: 'gpt-4o',
  MAX_TOKENS: 16384,
  TEMPERATURE: 0.1, // Low temperature for consistent legal analysis
  
  // Rate Limiting (OpenAI API limits)
  MAX_REQUESTS_PER_MINUTE: 800, // Conservative estimate
  MAX_TOKENS_PER_DAY: 2000000,
  MAX_CONCURRENT_REQUESTS: 20,
  
  // Quality Thresholds
  MIN_ACCURACY_THRESHOLD: 0.95,
  MIN_CONFIDENCE_THRESHOLD: 0.7,
  
  // Batch Processing
  TARGET_THROUGHPUT: 1000, // Cases per hour
  DEFAULT_CHUNK_SIZE: 100,
  
  // Court Priority Chunk Sizes
  COURT_CHUNK_SIZES: {
    'Supreme Court': 25,
    'Court of Appeal (Civil)': 50,
    'Court of Appeal (Criminal)': 50,
    'High Court (King\'s Bench)': 100,
    'High Court (Chancery)': 100,
    'High Court (Family)': 100,
    'High Court (Administrative)': 100
  }
};

// Service Health Check Interface
export interface AIServiceHealth {
  aiExtractionService: {
    status: 'healthy' | 'degraded' | 'unhealthy';
    rateLimiterStatus: any;
    model: string;
    maxTokens: number;
  };
  batchProcessor: {
    status: 'healthy' | 'degraded' | 'unhealthy';
    processingStats: any;
    rateLimitState: any;
    queueHealth: any;
  };
  validator: {
    status: 'healthy' | 'degraded' | 'unhealthy';
    accuracyThreshold: number;
    confidenceThreshold: number;
  };
  overallHealth: 'healthy' | 'degraded' | 'unhealthy';
  lastCheck: Date;
}

// Main AI Processing Factory
export class AIProcessingFactory {
  static createExtractionService(): AIExtractionService {
    return new AIExtractionService();
  }

  static createBatchProcessor(redisConfig: any): AIBatchProcessor {
    return new AIBatchProcessor(redisConfig);
  }

  static createValidator(): ArgumentValidator {
    return new ArgumentValidator();
  }

  static createPromptService(): UKLegalPrompts {
    return new UKLegalPrompts();
  }

  static async checkServiceHealth(
    extractionService: AIExtractionService,
    batchProcessor: AIBatchProcessor,
    validator: ArgumentValidator
  ): Promise<AIServiceHealth> {
    const aiServiceHealth = extractionService.getServiceHealth();
    const batchStats = batchProcessor.getProcessingStats();
    
    const health: AIServiceHealth = {
      aiExtractionService: {
        status: aiServiceHealth.healthy ? 'healthy' : 'unhealthy',
        rateLimiterStatus: aiServiceHealth.rateLimiterStatus,
        model: aiServiceHealth.model,
        maxTokens: aiServiceHealth.maxTokens
      },
      batchProcessor: {
        status: batchStats.throughputPerHour > 0 ? 'healthy' : 'degraded',
        processingStats: batchStats,
        rateLimitState: batchStats.rateLimitState,
        queueHealth: 'healthy' // Would check actual queue health
      },
      validator: {
        status: 'healthy',
        accuracyThreshold: AI_PROCESSING_CONFIG.MIN_ACCURACY_THRESHOLD,
        confidenceThreshold: AI_PROCESSING_CONFIG.MIN_CONFIDENCE_THRESHOLD
      },
      overallHealth: 'healthy', // Would calculate based on component health
      lastCheck: new Date()
    };

    // Determine overall health
    const componentStatuses = [
      health.aiExtractionService.status,
      health.batchProcessor.status,
      health.validator.status
    ];

    if (componentStatuses.every(status => status === 'healthy')) {
      health.overallHealth = 'healthy';
    } else if (componentStatuses.some(status => status === 'unhealthy')) {
      health.overallHealth = 'unhealthy';
    } else {
      health.overallHealth = 'degraded';
    }

    return health;
  }
}

// Export interfaces for other agents
export interface AIProcessingExports {
  // Main Services
  AIExtractionService: typeof AIExtractionService;
  AIBatchProcessor: typeof AIBatchProcessor;
  UKLegalPrompts: typeof UKLegalPrompts;
  ArgumentValidator: typeof ArgumentValidator;
  
  // Types
  LegalArgumentExtraction: any;
  ExtractedArgument: any;
  ExtractedLegalEntity: any;
  PrecedentRelationship: any;
  ValidationResult: any;
  
  // Factory
  AIProcessingFactory: typeof AIProcessingFactory;
  
  // Configuration
  AI_PROCESSING_CONFIG: typeof AI_PROCESSING_CONFIG;
}

// Default export for convenience
export default {
  AIExtractionService,
  AIBatchProcessor,
  UKLegalPrompts,
  ArgumentValidator,
  AIProcessingFactory,
  AI_PROCESSING_CONFIG
};