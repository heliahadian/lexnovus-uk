import IORedis from 'ioredis';
import { EventEmitter } from 'events';
import { 
  QueueType, 
  JobPriority, 
  BatchJobData, 
  SystemHealth,
  QueueConfiguration,
  RetryPolicy,
  CircuitBreakerConfig 
} from './queue-types';
import { UKCourt } from '../scraper/types';
import { QueueService, QueueServiceConfig } from './queue-service';
import { BatchManager, BatchConfiguration, BatchCreationOptions } from './batch-manager';
import { ProgressTracker } from './progress-tracker';
import { RetryManager, RetryManagerConfig } from './retry-manager';
import { QueueMonitor, MonitoringConfig } from './queue-monitor';
import { Logger } from '../utils/logger';

export interface QueueOrchestratorConfig {
  redis: {
    host: string;
    port: number;
    password?: string;
    db?: number;
  };
  
  queues: {
    concurrency: {
      [key in QueueType]: number;
    };
    defaultJobOptions: {
      removeOnComplete: number;
      removeOnFail: number;
      attempts: number;
      backoff: {
        type: 'exponential';
        delay: number;
      };
    };
  };

  batches: {
    defaultChunkSize: number;
    maxConcurrentBatches: number;
    retryFailedChunks: boolean;
    prioritizeCourtOrder: boolean;
  };

  retry: {
    defaultRetryPolicy: RetryPolicy;
    circuitBreakerConfigs: {
      [key in QueueType]: CircuitBreakerConfig;
    };
    deadLetterQueueConfig: {
      enabled: boolean;
      maxRetries: number;
      retentionDays: number;
    };
  };

  monitoring: {
    port: number;
    refreshInterval: number;
    alertThresholds: {
      errorRate: number;
      queueBacklog: number;
      circuitBreakerTrips: number;
      deadLetterJobs: number;
      averageProcessingTime: number;
    };
    dashboard: {
      title: string;
      enableAuth: boolean;
      authToken?: string;
    };
  };

  system: {
    enableHealthChecks: boolean;
    enableProgressTracking: boolean;
    enableMonitoring: boolean;
    cleanupInterval: number;
  };
}

export interface ProcessingStats {
  totalCasesProcessed: number;
  totalBatchesCreated: number;
  totalBatchesCompleted: number;
  averageProcessingTime: number;
  currentThroughput: number;
  systemUptime: number;
}

/**
 * Main orchestrator class that coordinates all queue management components
 * Provides a unified interface for the entire queue processing system
 */
export class QueueOrchestrator extends EventEmitter {
  private config: QueueOrchestratorConfig;
  private redis: IORedis;
  private isInitialized = false;
  private startTime: Date = new Date();
  
  // Core services
  private queueService: QueueService;
  private batchManager: BatchManager;
  private progressTracker: ProgressTracker;
  private retryManager: RetryManager;
  private queueMonitor?: QueueMonitor;
  
  // Cleanup intervals
  private cleanupInterval?: NodeJS.Timeout;

  constructor(config: QueueOrchestratorConfig) {
    super();
    this.config = config;
    
    // Initialize Redis connection
    this.redis = new IORedis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      db: config.redis.db || 0,
      retryDelayOnFailover: 100,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 3,
    });

    this.setupRedisEventHandlers();
  }

  /**
   * Initialize the entire queue processing system
   */
  public async initialize(): Promise<void> {
    if (this.isInitialized) {
      logger.warn('Queue orchestrator already initialized');
      return;
    }

    logger.info('Initializing LexNovus UK Queue Processing System');
    
    try {
      // Step 1: Initialize core queue service
      await this.initializeQueueService();
      
      // Step 2: Initialize batch manager
      await this.initializeBatchManager();
      
      // Step 3: Initialize progress tracker
      if (this.config.system.enableProgressTracking) {
        await this.initializeProgressTracker();
      }
      
      // Step 4: Initialize retry manager
      await this.initializeRetryManager();
      
      // Step 5: Initialize monitoring dashboard
      if (this.config.system.enableMonitoring) {
        await this.initializeMonitoring();
      }
      
      // Step 6: Start system health checks
      if (this.config.system.enableHealthChecks) {
        await this.startHealthChecks();
      }
      
      // Step 7: Start cleanup processes
      this.startCleanupProcesses();
      
      this.isInitialized = true;
      this.emit('system:initialized');
      
      logger.info('Queue orchestrator initialized successfully');
      
    } catch (error) {
      logger.error('Failed to initialize queue orchestrator:', error);
      await this.cleanup();
      throw error;
    }
  }

  /**
   * Start processing all UK courts with the standard configuration
   * This is the main entry point for processing 12,000 cases across 6 courts
   */
  public async startFullCourtProcessing(): Promise<void> {
    if (!this.isInitialized) {
      throw new Error('System not initialized. Call initialize() first.');
    }

    logger.info('Starting full court processing: 6 courts, ~2000 cases each, 120 total chunks');
    
    try {
      // Create batches for all supported courts
      const batches = await this.batchManager.createCourtBatches(2000);
      
      logger.info(`Created ${batches.length} batches for court processing`);
      
      // Emit system event
      this.emit('processing:started', {
        totalBatches: batches.length,
        totalCourts: 6,
        estimatedCases: 12000,
        timestamp: new Date(),
      });

      // Start monitoring if not already started
      if (this.config.system.enableMonitoring && this.queueMonitor) {
        await this.queueMonitor.start();
      }

    } catch (error) {
      logger.error('Failed to start full court processing:', error);
      throw error;
    }
  }

  /**
   * Create a custom batch for specific processing requirements
   */
  public async createCustomBatch(options: BatchCreationOptions): Promise<string> {
    if (!this.isInitialized) {
      throw new Error('System not initialized');
    }

    const batch = await this.batchManager.createBatch(options);
    
    this.emit('batch:created', {
      batchId: batch.batchId,
      court: batch.court,
      totalCases: batch.totalCases,
      chunks: batch.chunksCreated,
    });

    return batch.batchId;
  }

  /**
   * Get comprehensive system status
   */
  public async getSystemStatus(): Promise<{
    initialized: boolean;
    uptime: number;
    systemHealth: SystemHealth;
    processingStats: ProcessingStats;
    activeAlerts: number;
    resourceUsage: {
      redisMemory: number;
      queueBacklog: number;
      activeWorkers: number;
    };
  }> {
    const systemHealth = await this.queueService.getSystemHealth();
    const batchStats = this.batchManager.getBatchStatistics();
    const uptime = Date.now() - this.startTime.getTime();

    const processingStats: ProcessingStats = {
      totalCasesProcessed: batchStats.totalCasesProcessed,
      totalBatchesCreated: batchStats.totalBatches,
      totalBatchesCompleted: batchStats.completedBatches,
      averageProcessingTime: batchStats.averageBatchDuration,
      currentThroughput: systemHealth.performance.throughput,
      systemUptime: uptime,
    };

    let activeAlerts = 0;
    let queueBacklog = 0;
    
    if (this.queueMonitor) {
      activeAlerts = this.queueMonitor.getActiveAlerts().length;
    }
    
    queueBacklog = systemHealth.queues.reduce((sum, queue) => sum + queue.waiting, 0);

    return {
      initialized: this.isInitialized,
      uptime,
      systemHealth,
      processingStats,
      activeAlerts,
      resourceUsage: {
        redisMemory: systemHealth.redis.memory,
        queueBacklog,
        activeWorkers: systemHealth.workers.filter(w => w.status === 'active').length,
      },
    };
  }

  /**
   * Pause all processing
   */
  public async pauseProcessing(): Promise<void> {
    logger.info('Pausing all queue processing');
    
    await this.queueService.pauseAll();
    
    this.emit('processing:paused');
    logger.info('All queues paused');
  }

  /**
   * Resume all processing
   */
  public async resumeProcessing(): Promise<void> {
    logger.info('Resuming all queue processing');
    
    await this.queueService.resumeAll();
    
    this.emit('processing:resumed');
    logger.info('All queues resumed');
  }

  /**
   * Get detailed progress report
   */
  public async getProgressReport(): Promise<{
    overallProgress: number;
    courtProgress: Array<{
      court: UKCourt;
      progress: number;
      status: string;
      estimatedCompletion?: Date;
    }>;
    queueStatus: Array<{
      queue: QueueType;
      active: number;
      waiting: number;
      failed: number;
      throughput: number;
    }>;
    recentIssues: Array<{
      type: string;
      message: string;
      timestamp: Date;
    }>;
  }> {
    if (this.progressTracker) {
      const snapshot = await this.progressTracker.getCurrentSnapshot();
      
      return {
        overallProgress: snapshot.overallProgress.completedJobs > 0 
          ? (snapshot.overallProgress.completedJobs / snapshot.overallProgress.totalJobs) * 100 
          : 0,
        courtProgress: snapshot.courtProgress.map(court => ({
          court: court.court,
          progress: court.progressPercentage,
          status: this.getCourtStatusFromProgress(court),
          estimatedCompletion: court.estimatedCompletion,
        })),
        queueStatus: snapshot.systemHealth.queues.map(queue => ({
          queue: queue.queueName as QueueType,
          active: queue.active,
          waiting: queue.waiting,
          failed: queue.failed,
          throughput: queue.processingRate,
        })),
        recentIssues: snapshot.recentEvents
          .filter(event => event.type === 'job_failed')
          .slice(-10)
          .map(event => ({
            type: event.type,
            message: event.data?.error || 'Unknown error',
            timestamp: event.timestamp,
          })),
      };
    }

    // Fallback if progress tracker not available
    const batchStats = this.batchManager.getBatchStatistics();
    const queueStats = await this.queueService.getQueueStats();

    return {
      overallProgress: batchStats.totalBatches > 0 
        ? (batchStats.completedBatches / batchStats.totalBatches) * 100 
        : 0,
      courtProgress: [],
      queueStatus: queueStats.map(queue => ({
        queue: queue.queueName as QueueType,
        active: queue.active,
        waiting: queue.waiting,
        failed: queue.failed,
        throughput: queue.processingRate,
      })),
      recentIssues: [],
    };
  }

  /**
   * Graceful shutdown of the entire system
   */
  public async shutdown(): Promise<void> {
    logger.info('Shutting down queue orchestrator');

    try {
      // Stop monitoring
      if (this.queueMonitor) {
        await this.queueMonitor.stop();
      }

      // Stop progress tracking
      if (this.progressTracker) {
        this.progressTracker.stopTracking();
      }

      // Stop cleanup processes
      if (this.cleanupInterval) {
        clearInterval(this.cleanupInterval);
      }

      // Shutdown retry manager
      if (this.retryManager) {
        await this.retryManager.shutdown();
      }

      // Shutdown queue service
      if (this.queueService) {
        await this.queueService.shutdown();
      }

      // Close Redis connection
      await this.redis.quit();

      this.isInitialized = false;
      this.emit('system:shutdown');
      
      logger.info('Queue orchestrator shutdown completed');
      
    } catch (error) {
      logger.error('Error during shutdown:', error);
      throw error;
    }
  }

  /**
   * Emergency stop - force shutdown all processing
   */
  public async emergencyStop(): Promise<void> {
    logger.warn('Emergency stop initiated - forcing shutdown of all processing');

    try {
      // Force pause all queues
      await this.queueService.pauseAll();
      
      // Emergency cleanup
      await this.cleanup();
      
      this.emit('system:emergency_stop');
      
    } catch (error) {
      logger.error('Error during emergency stop:', error);
    }
  }

  // Private initialization methods

  private async initializeQueueService(): Promise<void> {
    logger.info('Initializing queue service');
    
    const queueConfig: QueueServiceConfig = {
      redis: this.config.redis,
      defaultJobOptions: this.config.queues.defaultJobOptions,
      concurrency: this.config.queues.concurrency,
    };

    this.queueService = new QueueService(queueConfig);
    await this.queueService.initialize();
    
    // Forward queue events
    this.queueService.on('queue:event', (event) => {
      this.emit('queue:event', event);
    });
    
    logger.info('Queue service initialized');
  }

  private async initializeBatchManager(): Promise<void> {
    logger.info('Initializing batch manager');
    
    const batchConfig: BatchConfiguration = this.config.batches;
    
    this.batchManager = new BatchManager(this.queueService, batchConfig);
    
    // Forward batch events
    this.batchManager.on('batch:created', (data) => {
      this.emit('batch:created', data);
    });
    
    this.batchManager.on('batch:completed', (data) => {
      this.emit('batch:completed', data);
    });
    
    logger.info('Batch manager initialized');
  }

  private async initializeProgressTracker(): Promise<void> {
    logger.info('Initializing progress tracker');
    
    this.progressTracker = new ProgressTracker(this.redis, this.queueService, this.batchManager);
    
    await this.progressTracker.startTracking();
    
    // Forward progress events
    this.progressTracker.on('snapshot:updated', (snapshot) => {
      this.emit('progress:updated', snapshot);
    });
    
    logger.info('Progress tracker initialized');
  }

  private async initializeRetryManager(): Promise<void> {
    logger.info('Initializing retry manager');
    
    const retryConfig: RetryManagerConfig = {
      redis: this.config.redis,
      defaultRetryPolicy: this.config.retry.defaultRetryPolicy,
      circuitBreakerConfigs: new Map(Object.entries(this.config.retry.circuitBreakerConfigs)) as Map<QueueType, CircuitBreakerConfig>,
      deadLetterQueueConfig: this.config.retry.deadLetterQueueConfig,
    };

    this.retryManager = new RetryManager(this.queueService, retryConfig);
    await this.retryManager.initialize();
    
    // Forward retry events
    this.retryManager.on('circuit_breaker:opened', (data) => {
      this.emit('circuit_breaker:opened', data);
    });
    
    this.retryManager.on('dead_letter:added', (data) => {
      this.emit('dead_letter:added', data);
    });
    
    logger.info('Retry manager initialized');
  }

  private async initializeMonitoring(): Promise<void> {
    logger.info('Initializing monitoring dashboard');
    
    if (!this.progressTracker) {
      throw new Error('Progress tracker required for monitoring');
    }

    const monitorConfig: MonitoringConfig = this.config.monitoring;
    
    this.queueMonitor = new QueueMonitor(
      monitorConfig,
      this.queueService,
      this.batchManager,
      this.progressTracker,
      this.retryManager,
      this.redis
    );
    
    // Forward monitoring events
    this.queueMonitor.on('alert:created', (alert) => {
      this.emit('alert:created', alert);
    });
    
    logger.info('Monitoring dashboard initialized');
  }

  private async startHealthChecks(): Promise<void> {
    logger.info('Starting system health checks');
    
    // Perform initial health check
    const health = await this.queueService.getSystemHealth();
    this.emit('health:check', health);
    
    // Schedule regular health checks
    setInterval(async () => {
      try {
        const health = await this.queueService.getSystemHealth();
        this.emit('health:check', health);
        
        // Check for critical issues
        if (health.redis.status !== 'connected') {
          this.emit('health:critical', { issue: 'Redis disconnected' });
        }
        
        const highBacklogQueues = health.queues.filter(q => q.waiting > 1000);
        if (highBacklogQueues.length > 0) {
          this.emit('health:warning', { 
            issue: 'High queue backlog',
            queues: highBacklogQueues.map(q => q.queueName)
          });
        }
        
      } catch (error) {
        logger.error('Health check failed:', error);
        this.emit('health:error', { error });
      }
    }, 60000); // Every minute
  }

  private startCleanupProcesses(): void {
    logger.info('Starting cleanup processes');
    
    this.cleanupInterval = setInterval(async () => {
      try {
        // Cleanup old jobs
        await this.queueService.cleanupJobs();
        
        // Cleanup retry data
        await this.retryManager.cleanup();
        
        logger.debug('Cleanup cycle completed');
        
      } catch (error) {
        logger.error('Cleanup failed:', error);
      }
    }, this.config.system.cleanupInterval);
  }

  private setupRedisEventHandlers(): void {
    this.redis.on('connect', () => {
      logger.info('Redis connected');
      this.emit('redis:connected');
    });

    this.redis.on('error', (error) => {
      logger.error('Redis error:', error);
      this.emit('redis:error', error);
    });

    this.redis.on('close', () => {
      logger.warn('Redis connection closed');
      this.emit('redis:disconnected');
    });

    this.redis.on('reconnecting', () => {
      logger.info('Redis reconnecting...');
      this.emit('redis:reconnecting');
    });
  }

  private async cleanup(): Promise<void> {
    // Internal cleanup method for error recovery
    try {
      if (this.cleanupInterval) {
        clearInterval(this.cleanupInterval);
      }
    } catch (error) {
      logger.error('Error during cleanup:', error);
    }
  }

  private getCourtStatusFromProgress(courtProgress: any): string {
    if (courtProgress.progressPercentage >= 100) return 'Completed';
    if (courtProgress.progressPercentage > 0) return 'In Progress';
    if (courtProgress.casesInProgress > 0) return 'Starting';
    return 'Queued';
  }
}

// Export default configuration for easy setup
export const DefaultQueueOrchestratorConfig: QueueOrchestratorConfig = {
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379'),
    password: process.env.REDIS_PASSWORD,
    db: parseInt(process.env.REDIS_DB || '0'),
  },
  
  queues: {
    concurrency: {
      [QueueType.SCRAPING]: 10,
      [QueueType.AI_PROCESSING]: 5,
      [QueueType.NEO4J_IMPORT]: 3,
      [QueueType.BATCH_COORDINATION]: 2,
      [QueueType.PRIORITY_PROCESSING]: 8,
    },
    defaultJobOptions: {
      removeOnComplete: 100,
      removeOnFail: 50,
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000,
      },
    },
  },

  batches: {
    defaultChunkSize: 100,
    maxConcurrentBatches: 10,
    retryFailedChunks: true,
    prioritizeCourtOrder: true,
  },

  retry: {
    defaultRetryPolicy: {
      maxAttempts: 3,
      backoffStrategy: {
        type: 'exponential',
        delay: 2000,
        backoffExponent: 2,
        maxDelay: 300000,
      },
      deadLetterQueue: true,
    },
    circuitBreakerConfigs: {
      [QueueType.SCRAPING]: {
        enabled: true,
        failureThreshold: 5,
        recoveryTimeout: 60000,
        monitoringWindow: 300000,
        halfOpenMaxCalls: 3,
      },
      [QueueType.AI_PROCESSING]: {
        enabled: true,
        failureThreshold: 3,
        recoveryTimeout: 120000,
        monitoringWindow: 300000,
        halfOpenMaxCalls: 2,
      },
      [QueueType.NEO4J_IMPORT]: {
        enabled: true,
        failureThreshold: 3,
        recoveryTimeout: 90000,
        monitoringWindow: 300000,
        halfOpenMaxCalls: 2,
      },
      [QueueType.BATCH_COORDINATION]: {
        enabled: false,
        failureThreshold: 10,
        recoveryTimeout: 30000,
        monitoringWindow: 300000,
        halfOpenMaxCalls: 5,
      },
      [QueueType.PRIORITY_PROCESSING]: {
        enabled: true,
        failureThreshold: 2,
        recoveryTimeout: 30000,
        monitoringWindow: 300000,
        halfOpenMaxCalls: 1,
      },
    },
    deadLetterQueueConfig: {
      enabled: true,
      maxRetries: 3,
      retentionDays: 7,
    },
  },

  monitoring: {
    port: parseInt(process.env.MONITOR_PORT || '3001'),
    refreshInterval: 5000,
    alertThresholds: {
      errorRate: 0.1, // 10%
      queueBacklog: 100,
      circuitBreakerTrips: 1,
      deadLetterJobs: 10,
      averageProcessingTime: 600000, // 10 minutes
    },
    dashboard: {
      title: 'LexNovus UK Queue Monitor',
      enableAuth: false,
      authToken: process.env.MONITOR_AUTH_TOKEN,
    },
  },

  system: {
    enableHealthChecks: true,
    enableProgressTracking: true,
    enableMonitoring: true,
    cleanupInterval: 24 * 60 * 60 * 1000, // 24 hours
  },
};