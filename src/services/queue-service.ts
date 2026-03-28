import Bull, { Queue, Job, JobOptions as BullJobOptions, QueueOptions } from 'bull';
import IORedis from 'ioredis';
import { EventEmitter } from 'events';
import {
  QueueType,
  BatchJob,
  BatchJobData,
  JobPriority,
  JobStatus,
  QueueConfiguration,
  QueueStats,
  SystemHealth,
  WorkerInfo,
  QueueEvent,
  COURT_PRIORITIES,
  CourtProcessingPriority
} from './queue-types';
import { UKCourt } from '../scraper/types';
import { Logger } from '../utils/logger';

export interface QueueServiceConfig {
  redis: {
    host: string;
    port: number;
    password?: string;
    db?: number;
    maxRetriesPerRequest?: number;
    retryDelayOnFailover?: number;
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
  concurrency: {
    [key in QueueType]: number;
  };
}

export class QueueService extends EventEmitter {
  private redis: IORedis;
  private queues: Map<QueueType, Queue> = new Map();
  private workers: Map<string, WorkerInfo> = new Map();
  private config: QueueServiceConfig;
  private isInitialized = false;
  private healthCheckInterval?: NodeJS.Timeout;
  private systemStats: SystemHealth;

  constructor(config: QueueServiceConfig) {
    super();
    this.config = config;
    this.systemStats = this.initializeSystemStats();
    this.redis = new IORedis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      db: config.redis.db || 0,
      maxRetriesPerRequest: config.redis.maxRetriesPerRequest || 3,
      retryDelayOnFailover: config.redis.retryDelayOnFailover || 100,
      lazyConnect: true,
    });

    this.redis.on('connect', () => {
      logger.info('Redis connection established');
      this.emit('redis:connected');
    });

    this.redis.on('error', (error) => {
      logger.error('Redis connection error:', error);
      this.emit('redis:error', error);
    });
  }

  private initializeSystemStats(): SystemHealth {
    return {
      redis: {
        status: 'disconnected',
        memory: 0,
        connectedClients: 0,
        commandsProcessed: 0,
      },
      queues: [],
      workers: [],
      performance: {
        cpuUsage: 0,
        memoryUsage: 0,
        totalCasesProcessed: 0,
        errorRate: 0,
        throughput: 0,
      },
      uptime: 0,
      lastHealthCheck: new Date(),
    };
  }

  /**
   * Initialize all queues with their specific configurations
   */
  public async initialize(): Promise<void> {
    try {
      await this.redis.connect();
      logger.info('Redis connected successfully');

      // Create queues for each type
      const queueTypes = Object.values(QueueType);
      
      for (const queueType of queueTypes) {
        const queue = new Bull(queueType, {
          redis: {
            host: this.config.redis.host,
            port: this.config.redis.port,
            password: this.config.redis.password,
            db: this.config.redis.db,
          },
          defaultJobOptions: this.config.defaultJobOptions,
        });

        // Setup queue event handlers
        this.setupQueueEventHandlers(queue, queueType);
        
        // Setup workers with concurrency limits
        await this.setupWorkers(queue, queueType);
        
        this.queues.set(queueType, queue);
        logger.info(`Queue '${queueType}' initialized with concurrency: ${this.config.concurrency[queueType]}`);
      }

      // Start health monitoring
      this.startHealthMonitoring();
      
      this.isInitialized = true;
      logger.info('Queue service fully initialized');
      
    } catch (error) {
      logger.error('Failed to initialize queue service:', error);
      throw error;
    }
  }

  /**
   * Setup event handlers for queue monitoring and debugging
   */
  private setupQueueEventHandlers(queue: Queue, queueType: QueueType): void {
    queue.on('active', (job: Job) => {
      logger.debug(`Job ${job.id} started processing in queue '${queueType}'`);
      this.updateWorkerActivity(job);
      this.emitQueueEvent('job_started', { jobId: job.id, queueType, job: job.data });
    });

    queue.on('completed', (job: Job, result: any) => {
      logger.debug(`Job ${job.id} completed in queue '${queueType}'`);
      this.updateJobMetrics(job, 'completed');
      this.emitQueueEvent('job_completed', { jobId: job.id, queueType, result });
    });

    queue.on('failed', (job: Job, error: Error) => {
      logger.error(`Job ${job.id} failed in queue '${queueType}':`, error);
      this.updateJobMetrics(job, 'failed');
      this.emitQueueEvent('job_failed', { jobId: job.id, queueType, error: error instanceof Error ? error.message : String(error) });
    });

    queue.on('stalled', (job: Job) => {
      logger.warn(`Job ${job.id} stalled in queue '${queueType}'`);
      this.emitQueueEvent('job_stalled', { jobId: job.id, queueType });
    });

    queue.on('progress', (job: Job, progress: number) => {
      logger.debug(`Job ${job.id} progress: ${progress}%`);
      this.emitQueueEvent('job_progress', { jobId: job.id, queueType, progress });
    });
  }

  /**
   * Setup workers with appropriate concurrency for each queue type
   */
  private async setupWorkers(queue: Queue, queueType: QueueType): Promise<void> {
    const concurrency = this.config.concurrency[queueType];
    
    queue.process(concurrency, async (job: Job<BatchJobData>) => {
      const workerId = `${queueType}-${process.pid}-${Date.now()}`;
      
      // Register worker
      this.workers.set(workerId, {
        workerId,
        queueName: queueType,
        concurrency,
        currentJobs: 1,
        totalProcessed: 0,
        totalErrors: 0,
        startTime: new Date(),
        lastActivity: new Date(),
        status: 'active',
      });

      try {
        logger.info(`Worker ${workerId} processing job ${job.id}`);
        
        // Process job based on type
        const result = await this.processJob(job, queueType);
        
        // Update worker stats
        const worker = this.workers.get(workerId)!;
        worker.totalProcessed++;
        worker.lastActivity = new Date();
        worker.currentJobs = 0;
        worker.status = 'idle';
        
        return result;
        
      } catch (error) {
        const worker = this.workers.get(workerId);
        if (worker) {
          worker.totalErrors++;
          worker.currentJobs = 0;
          worker.status = 'error';
        }
        
        logger.error(`Worker ${workerId} error processing job ${job.id}:`, error);
        throw error;
      }
    });
  }

  /**
   * Process a job based on its queue type
   */
  private async processJob(job: Job<BatchJobData>, queueType: QueueType): Promise<any> {
    const { data } = job;
    
    switch (queueType) {
      case QueueType.SCRAPING:
        return await this.processScrapeJob(job, data);
      
      case QueueType.AI_PROCESSING:
        return await this.processAIJob(job, data);
      
      case QueueType.NEO4J_IMPORT:
        return await this.processImportJob(job, data);
      
      case QueueType.BATCH_COORDINATION:
        return await this.processBatchCoordinationJob(job, data);
      
      case QueueType.PRIORITY_PROCESSING:
        return await this.processPriorityJob(job, data);
      
      default:
        throw new Error(`Unknown queue type: ${queueType}`);
    }
  }

  /**
   * Process scraping jobs - extract case data from UK courts
   */
  private async processScrapeJob(job: Job<BatchJobData>, data: BatchJobData): Promise<any> {
    const { court, chunkInfo, metadata } = data;
    
    job.progress(10);
    logger.info(`Starting scrape job for court ${court}, chunk ${chunkInfo.chunkIndex}/${chunkInfo.totalChunks}`);
    
    try {
      // Import scraper dynamically to avoid circular dependencies
      const { UKCaselawScraper } = await import('../scraper/uk-caselaw-scraper');
      const scraper = new UKCaselawScraper();
      
      job.progress(25);
      
      // Calculate date range or use provided case IDs
      const scrapingOptions = {
        court: court.toString(),
        dateFrom: data.dateRange?.from,
        dateTo: data.dateRange?.to,
        maxPages: Math.ceil(chunkInfo.chunkSize / 10), // Assuming 10 cases per page
      };
      
      job.progress(50);
      
      // Perform scraping
      const cases = await scraper.scrapeCases(scrapingOptions);
      
      job.progress(75);
      
      // Filter to chunk size
      const chunkCases = cases.slice(0, chunkInfo.chunkSize);
      
      job.progress(90);
      
      // Queue AI processing for scraped cases
      if (chunkCases.length > 0) {
        await this.queueAIProcessing(data.court, chunkCases, data.chunkInfo.chunkIndex);
      }
      
      job.progress(100);
      
      return {
        success: true,
        casesScraped: chunkCases.length,
        chunkIndex: chunkInfo.chunkIndex,
        court,
      };
      
    } catch (error) {
      logger.error(`Scraping job failed for chunk ${chunkInfo.chunkIndex}:`, error);
      throw error;
    }
  }

  /**
   * Process AI enhancement jobs - extract legal concepts and embeddings
   */
  private async processAIJob(job: Job<BatchJobData>, data: BatchJobData): Promise<any> {
    const { cases, chunkInfo } = data;
    
    if (!cases || cases.length === 0) {
      throw new Error('No cases provided for AI processing');
    }
    
    job.progress(10);
    logger.info(`Starting AI processing for ${cases.length} cases, chunk ${chunkInfo.chunkIndex}`);
    
    try {
      // Process cases with AI (mock implementation - replace with actual AI service)
      const enhancedCases = [];
      
      for (let i = 0; i < cases.length; i++) {
        const case_ = cases[i];
        
        // Update progress
        const progress = 10 + ((i / cases.length) * 70);
        job.progress(progress);
        
        // Mock AI processing - replace with actual implementation
        const enhancedCase = {
          ...case_,
          keywords: this.extractMockKeywords(case_.fullText),
          summary: this.generateMockSummary(case_.fullText),
          embedding: this.generateMockEmbedding(),
          legalAreas: this.identifyMockLegalAreas(case_.fullText),
        };
        
        enhancedCases.push(enhancedCase);
        
        // Add small delay to prevent overwhelming the AI service
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      
      job.progress(80);
      
      // Queue for Neo4j import
      await this.queueNeo4jImport(data.court, enhancedCases, chunkInfo.chunkIndex);
      
      job.progress(100);
      
      return {
        success: true,
        casesProcessed: enhancedCases.length,
        chunkIndex: chunkInfo.chunkIndex,
        court: data.court,
      };
      
    } catch (error) {
      logger.error(`AI processing job failed for chunk ${chunkInfo.chunkIndex}:`, error);
      throw error;
    }
  }

  /**
   * Process Neo4j import jobs - store enhanced cases in graph database
   */
  private async processImportJob(job: Job<BatchJobData>, data: BatchJobData): Promise<any> {
    const { cases, chunkInfo } = data;
    
    if (!cases || cases.length === 0) {
      throw new Error('No cases provided for import');
    }
    
    job.progress(10);
    logger.info(`Starting Neo4j import for ${cases.length} cases, chunk ${chunkInfo.chunkIndex}`);
    
    try {
      // Mock import implementation - replace with actual Neo4j service
      let imported = 0;
      
      for (let i = 0; i < cases.length; i++) {
        const case_ = cases[i];
        
        // Update progress
        const progress = 10 + ((i / cases.length) * 80);
        job.progress(progress);
        
        // Mock import logic - replace with actual Neo4j operations
        await this.mockImportCase(case_);
        imported++;
        
        // Add small delay
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      
      job.progress(100);
      
      return {
        success: true,
        casesImported: imported,
        chunkIndex: chunkInfo.chunkIndex,
        court: data.court,
      };
      
    } catch (error) {
      logger.error(`Import job failed for chunk ${chunkInfo.chunkIndex}:`, error);
      throw error;
    }
  }

  /**
   * Process batch coordination jobs - manage overall batch progress
   */
  private async processBatchCoordinationJob(job: Job<BatchJobData>, data: BatchJobData): Promise<any> {
    logger.info(`Processing batch coordination for court ${data.court}`);
    
    // This would coordinate with the BatchManager
    // Implementation depends on batch coordination requirements
    
    return {
      success: true,
      court: data.court,
      message: 'Batch coordination completed',
    };
  }

  /**
   * Process priority jobs - handle high-priority court cases
   */
  private async processPriorityJob(job: Job<BatchJobData>, data: BatchJobData): Promise<any> {
    logger.info(`Processing priority job for court ${data.court}`);
    
    // Priority jobs get expedited processing
    // Route to appropriate queue with higher priority
    
    return {
      success: true,
      court: data.court,
      priority: JobPriority.CRITICAL,
      message: 'Priority processing completed',
    };
  }

  /**
   * Add a batch job to the appropriate queue
   */
  public async addBatchJob(
    queueType: QueueType,
    data: BatchJobData,
    options: Partial<BullJobOptions> = {}
  ): Promise<Job<BatchJobData>> {
    if (!this.isInitialized) {
      throw new Error('Queue service not initialized');
    }

    const queue = this.queues.get(queueType);
    if (!queue) {
      throw new Error(`Queue '${queueType}' not found`);
    }

    // Determine priority based on court
    const courtPriority = COURT_PRIORITIES.find(cp => cp.court === data.court);
    const priority = courtPriority ? courtPriority.priority : JobPriority.NORMAL;

    // Configure job options
    const jobOptions: BullJobOptions = {
      priority,
      delay: options.delay || 0,
      attempts: options.attempts || this.config.defaultJobOptions.attempts,
      backoff: options.backoff || this.config.defaultJobOptions.backoff,
      removeOnComplete: options.removeOnComplete || this.config.defaultJobOptions.removeOnComplete,
      removeOnFail: options.removeOnFail || this.config.defaultJobOptions.removeOnFail,
      ...options,
    };

    const job = await queue.add(data, jobOptions);
    
    logger.info(`Added job ${job.id} to queue '${queueType}' with priority ${priority}`);
    this.emitQueueEvent('job_created', { jobId: job.id, queueType, data });
    
    return job;
  }

  /**
   * Queue AI processing for scraped cases
   */
  private async queueAIProcessing(court: UKCourt, cases: any[], chunkIndex: number): Promise<Job<BatchJobData>> {
    const data: BatchJobData = {
      court,
      cases,
      chunkInfo: {
        chunkIndex,
        totalChunks: 0, // Will be set by batch manager
        chunkSize: cases.length,
        totalCases: cases.length,
      },
    };

    return await this.addBatchJob(QueueType.AI_PROCESSING, data);
  }

  /**
   * Queue Neo4j import for AI-processed cases
   */
  private async queueNeo4jImport(court: UKCourt, cases: any[], chunkIndex: number): Promise<Job<BatchJobData>> {
    const data: BatchJobData = {
      court,
      cases,
      chunkInfo: {
        chunkIndex,
        totalChunks: 0, // Will be set by batch manager
        chunkSize: cases.length,
        totalCases: cases.length,
      },
    };

    return await this.addBatchJob(QueueType.NEO4J_IMPORT, data);
  }

  /**
   * Get comprehensive queue statistics
   */
  public async getQueueStats(): Promise<QueueStats[]> {
    const stats: QueueStats[] = [];
    
    for (const [queueType, queue] of this.queues) {
      const waiting = await queue.getWaiting();
      const active = await queue.getActive();
      const completed = await queue.getCompleted();
      const failed = await queue.getFailed();
      const delayed = await queue.getDelayed();
      const paused = await queue.isPaused();
      
      stats.push({
        queueName: queueType,
        waiting: waiting.length,
        active: active.length,
        completed: completed.length,
        failed: failed.length,
        delayed: delayed.length,
        paused: paused ? 1 : 0,
        totalJobs: waiting.length + active.length + completed.length + failed.length,
        processingRate: this.calculateProcessingRate(queueType),
        averageProcessingTime: this.calculateAverageProcessingTime(queueType),
        lastUpdated: new Date(),
      });
    }
    
    return stats;
  }

  /**
   * Get system health information
   */
  public async getSystemHealth(): Promise<SystemHealth> {
    try {
      const redisInfo = await this.redis.info('memory');
      const queueStats = await this.getQueueStats();
      
      this.systemStats.redis.status = 'connected';
      this.systemStats.redis.memory = this.parseRedisMemory(redisInfo);
      this.systemStats.queues = queueStats;
      this.systemStats.workers = Array.from(this.workers.values());
      this.systemStats.lastHealthCheck = new Date();
      
      return this.systemStats;
      
    } catch (error) {
      this.systemStats.redis.status = 'error';
      this.systemStats.lastHealthCheck = new Date();
      return this.systemStats;
    }
  }

  /**
   * Pause all queues
   */
  public async pauseAll(): Promise<void> {
    for (const [queueType, queue] of this.queues) {
      await queue.pause();
      logger.info(`Queue '${queueType}' paused`);
    }
  }

  /**
   * Resume all queues
   */
  public async resumeAll(): Promise<void> {
    for (const [queueType, queue] of this.queues) {
      await queue.resume();
      logger.info(`Queue '${queueType}' resumed`);
    }
  }

  /**
   * Clean up completed and failed jobs
   */
  public async cleanupJobs(): Promise<void> {
    for (const [queueType, queue] of this.queues) {
      await queue.clean(24 * 60 * 60 * 1000, 'completed'); // 24 hours
      await queue.clean(7 * 24 * 60 * 60 * 1000, 'failed'); // 7 days
      logger.info(`Cleaned up jobs in queue '${queueType}'`);
    }
  }

  /**
   * Graceful shutdown
   */
  public async shutdown(): Promise<void> {
    logger.info('Shutting down queue service...');
    
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
    }
    
    // Close all queues
    for (const [queueType, queue] of this.queues) {
      await queue.close();
      logger.info(`Queue '${queueType}' closed`);
    }
    
    // Close Redis connection
    await this.redis.quit();
    logger.info('Redis connection closed');
    
    this.isInitialized = false;
  }

  // Helper methods
  private updateWorkerActivity(job: Job): void {
    // Update worker activity tracking
  }

  private updateJobMetrics(job: Job, status: string): void {
    // Update job metrics for monitoring
  }

  private emitQueueEvent(type: string, data: any): void {
    const event: QueueEvent = {
      type: type as any,
      data,
      timestamp: new Date(),
    };
    this.emit('queue:event', event);
  }

  private calculateProcessingRate(queueType: QueueType): number {
    // Calculate jobs per hour for this queue
    return 0; // Placeholder
  }

  private calculateAverageProcessingTime(queueType: QueueType): number {
    // Calculate average processing time in ms
    return 0; // Placeholder
  }

  private parseRedisMemory(info: string): number {
    // Parse Redis memory usage from info command
    return 0; // Placeholder
  }

  private startHealthMonitoring(): void {
    this.healthCheckInterval = setInterval(async () => {
      try {
        await this.getSystemHealth();
        this.emitQueueEvent('system_health', this.systemStats);
      } catch (error) {
        logger.error('Health check failed:', error);
      }
    }, 30000); // Every 30 seconds
  }

  // Mock methods for AI processing (replace with actual implementations)
  private extractMockKeywords(text: string): string[] {
    return ['contract', 'liability', 'damages'];
  }

  private generateMockSummary(text: string): string {
    return 'Mock case summary generated by AI processing.';
  }

  private generateMockEmbedding(): number[] {
    return Array.from({ length: 384 }, () => Math.random());
  }

  private identifyMockLegalAreas(text: string): string[] {
    return ['Contract Law', 'Tort Law'];
  }

  private async mockImportCase(case_: any): Promise<void> {
    // Mock Neo4j import - replace with actual implementation
    logger.debug(`Mock importing case: ${case_.neutralCitation}`);
  }
}