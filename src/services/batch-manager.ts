import { EventEmitter } from 'events';
import {
  BatchCoordination,
  ChunkInfo,
  BatchStatus,
  QueueType,
  JobPriority,
  BatchJobData,
  JobStatus,
  COURT_PRIORITIES,
  CourtProcessingPriority
} from './queue-types';
import { UKCourt, UKCase } from '../scraper/types';
import { QueueService } from './queue-service';
import { Logger } from '../utils/logger';

export interface BatchConfiguration {
  defaultChunkSize: number;
  maxConcurrentBatches: number;
  retryFailedChunks: boolean;
  prioritizeCourtOrder: boolean;
}

export interface BatchCreationOptions {
  court: UKCourt;
  totalCases: number;
  chunkSize?: number;
  priority?: JobPriority;
  dateRange?: {
    from: Date;
    to: Date;
  };
  customChunkingStrategy?: ChunkingStrategy;
}

export enum ChunkingStrategy {
  EVEN_DISTRIBUTION = 'even_distribution',
  COURT_PRIORITY = 'court_priority',
  DATE_BASED = 'date_based',
  WORKLOAD_BALANCED = 'workload_balanced'
}

export class BatchManager extends EventEmitter {
  private queueService: QueueService;
  private activeBatches: Map<string, BatchCoordination> = new Map();
  private config: BatchConfiguration;
  private batchCounter = 0;

  constructor(queueService: QueueService, config: BatchConfiguration) {
    super();
    this.queueService = queueService;
    this.config = config;

    // Listen to queue events for batch coordination
    this.queueService.on('queue:event', (event) => {
      this.handleQueueEvent(event);
    });
  }

  /**
   * Create a new batch for processing cases from a specific court
   * Handles the requirement: 2000 files per court, 20 chunks of 100 cases each
   */
  public async createBatch(options: BatchCreationOptions): Promise<BatchCoordination> {
    const {
      court,
      totalCases,
      chunkSize,
      priority,
      dateRange,
      customChunkingStrategy = ChunkingStrategy.COURT_PRIORITY
    } = options;

    // Generate unique batch ID
    const batchId = this.generateBatchId(court);
    
    // Get court-specific configuration
    const courtConfig = this.getCourtConfiguration(court);
    const effectiveChunkSize = chunkSize || courtConfig.chunkSize || this.config.defaultChunkSize;
    
    // Calculate chunk distribution
    const chunks = this.calculateChunks(totalCases, effectiveChunkSize, customChunkingStrategy);
    
    logger.info(`Creating batch ${batchId} for court ${court}: ${totalCases} cases in ${chunks.length} chunks`);

    // Create batch coordination record
    const batch: BatchCoordination = {
      batchId,
      court,
      totalCases,
      chunksCreated: chunks.length,
      chunksCompleted: 0,
      chunksFailed: 0,
      startTime: new Date(),
      status: BatchStatus.INITIALIZING,
      priority: priority || courtConfig.priority,
      chunks: chunks.map((chunk, index) => this.createChunkInfo(chunk, index, batchId)),
    };

    // Store active batch
    this.activeBatches.set(batchId, batch);

    try {
      // Queue initial scraping jobs for all chunks
      await this.queueScrapingJobs(batch, dateRange);
      
      // Update batch status
      batch.status = BatchStatus.SCRAPING;
      batch.estimatedCompletion = this.calculateEstimatedCompletion(batch);
      
      this.emit('batch:created', { batchId, court, totalCases, chunks: chunks.length });
      
      logger.info(`Batch ${batchId} created successfully with ${chunks.length} chunks`);
      
      return batch;
      
    } catch (error) {
      batch.status = BatchStatus.FAILED;
      logger.error(`Failed to create batch ${batchId}:`, error);
      throw error;
    }
  }

  /**
   * Create multiple batches for all supported courts
   * Handles requirement: 6 courts = 120 total chunks (20 chunks × 6 courts)
   */
  public async createCourtBatches(casesPerCourt = 2000): Promise<BatchCoordination[]> {
    const supportedCourts = Object.values(UKCourt).slice(0, 6); // First 6 courts as specified
    const batches: BatchCoordination[] = [];

    logger.info(`Creating batches for ${supportedCourts.length} courts, ${casesPerCourt} cases each`);

    // Process courts in priority order (UKSC first, then EWCA, then EWHC)
    const prioritizedCourts = this.prioritizeCourts(supportedCourts);

    for (const court of prioritizedCourts) {
      try {
        const batch = await this.createBatch({
          court,
          totalCases: casesPerCourt,
          dateRange: {
            from: new Date('2020-01-01'),
            to: new Date(),
          },
        });

        batches.push(batch);
        
        // Add delay between court batches to prevent overwhelming the system
        await this.delay(1000);
        
      } catch (error) {
        logger.error(`Failed to create batch for court ${court}:`, error);
        // Continue with other courts even if one fails
      }
    }

    logger.info(`Created ${batches.length} batches for courts processing`);
    return batches;
  }

  /**
   * Get current batch status and progress
   */
  public getBatch(batchId: string): BatchCoordination | undefined {
    return this.activeBatches.get(batchId);
  }

  /**
   * Get all active batches
   */
  public getAllBatches(): BatchCoordination[] {
    return Array.from(this.activeBatches.values());
  }

  /**
   * Get batches for a specific court
   */
  public getBatchesByCourt(court: UKCourt): BatchCoordination[] {
    return Array.from(this.activeBatches.values()).filter(batch => batch.court === court);
  }

  /**
   * Cancel a batch and all its associated jobs
   */
  public async cancelBatch(batchId: string): Promise<boolean> {
    const batch = this.activeBatches.get(batchId);
    if (!batch) {
      return false;
    }

    logger.info(`Cancelling batch ${batchId}`);

    try {
      // Cancel all pending jobs for this batch
      // This would require extending QueueService to support job cancellation
      // For now, we mark the batch as paused
      
      batch.status = BatchStatus.PAUSED;
      
      this.emit('batch:cancelled', { batchId, court: batch.court });
      
      return true;
    } catch (error) {
      logger.error(`Failed to cancel batch ${batchId}:`, error);
      return false;
    }
  }

  /**
   * Retry failed chunks in a batch
   */
  public async retryFailedChunks(batchId: string): Promise<number> {
    const batch = this.activeBatches.get(batchId);
    if (!batch) {
      throw new Error(`Batch ${batchId} not found`);
    }

    const failedChunks = batch.chunks.filter(chunk => chunk.status === JobStatus.FAILED);
    
    if (failedChunks.length === 0) {
      logger.info(`No failed chunks to retry in batch ${batchId}`);
      return 0;
    }

    logger.info(`Retrying ${failedChunks.length} failed chunks in batch ${batchId}`);

    let retriedCount = 0;

    for (const chunk of failedChunks) {
      try {
        // Reset chunk status
        chunk.status = JobStatus.PENDING;
        chunk.retryCount++;
        chunk.errorCount = 0;

        // Re-queue the scraping job
        await this.queueChunkScraping(batch, chunk);
        
        retriedCount++;
        
      } catch (error) {
        logger.error(`Failed to retry chunk ${chunk.chunkId}:`, error);
        chunk.status = JobStatus.FAILED;
      }
    }

    this.emit('batch:chunks_retried', { batchId, retriedCount });
    
    return retriedCount;
  }

  /**
   * Get comprehensive batch statistics
   */
  public getBatchStatistics(): {
    totalBatches: number;
    activeBatches: number;
    completedBatches: number;
    failedBatches: number;
    totalChunks: number;
    completedChunks: number;
    failedChunks: number;
    totalCasesProcessed: number;
    averageBatchDuration: number;
    courtsInProgress: UKCourt[];
  } {
    const batches = Array.from(this.activeBatches.values());
    
    const stats = {
      totalBatches: batches.length,
      activeBatches: batches.filter(b => b.status === BatchStatus.SCRAPING || b.status === BatchStatus.PROCESSING).length,
      completedBatches: batches.filter(b => b.status === BatchStatus.COMPLETED).length,
      failedBatches: batches.filter(b => b.status === BatchStatus.FAILED).length,
      totalChunks: batches.reduce((sum, b) => sum + b.chunksCreated, 0),
      completedChunks: batches.reduce((sum, b) => sum + b.chunksCompleted, 0),
      failedChunks: batches.reduce((sum, b) => sum + b.chunksFailed, 0),
      totalCasesProcessed: batches.reduce((sum, b) => sum + this.calculateProcessedCases(b), 0),
      averageBatchDuration: this.calculateAverageBatchDuration(batches),
      courtsInProgress: [...new Set(batches.filter(b => b.status !== BatchStatus.COMPLETED && b.status !== BatchStatus.FAILED).map(b => b.court))],
    };

    return stats;
  }

  // Private methods

  /**
   * Generate unique batch ID
   */
  private generateBatchId(court: UKCourt): string {
    const timestamp = Date.now();
    const counter = ++this.batchCounter;
    return `batch_${court.replace(/\s+/g, '_').toLowerCase()}_${timestamp}_${counter}`;
  }

  /**
   * Get configuration for specific court
   */
  private getCourtConfiguration(court: UKCourt): CourtProcessingPriority {
    return COURT_PRIORITIES.find(cp => cp.court === court) || {
      court,
      priority: JobPriority.NORMAL,
      maxConcurrent: 10,
      chunkSize: 100,
      rateLimit: 5,
    };
  }

  /**
   * Calculate optimal chunk distribution
   */
  private calculateChunks(totalCases: number, chunkSize: number, strategy: ChunkingStrategy): number[] {
    const baseChunks = Math.ceil(totalCases / chunkSize);
    const chunks: number[] = [];

    switch (strategy) {
      case ChunkingStrategy.EVEN_DISTRIBUTION:
        // Create even chunks with remainder in last chunk
        for (let i = 0; i < baseChunks - 1; i++) {
          chunks.push(chunkSize);
        }
        chunks.push(totalCases - (chunkSize * (baseChunks - 1)));
        break;

      case ChunkingStrategy.COURT_PRIORITY:
        // Smaller chunks for higher priority courts
        const priorityConfig = this.getCourtConfiguration(UKCourt.UKSC); // Use as reference
        const adjustedChunkSize = Math.min(chunkSize, priorityConfig.chunkSize);
        return this.calculateChunks(totalCases, adjustedChunkSize, ChunkingStrategy.EVEN_DISTRIBUTION);

      case ChunkingStrategy.WORKLOAD_BALANCED:
        // Balance chunks to optimize worker utilization
        const optimalChunkCount = Math.min(20, baseChunks); // Max 20 chunks as per requirements
        const balancedChunkSize = Math.ceil(totalCases / optimalChunkCount);
        return this.calculateChunks(totalCases, balancedChunkSize, ChunkingStrategy.EVEN_DISTRIBUTION);

      default:
        return this.calculateChunks(totalCases, chunkSize, ChunkingStrategy.EVEN_DISTRIBUTION);
    }

    return chunks;
  }

  /**
   * Create chunk information record
   */
  private createChunkInfo(chunkSize: number, index: number, batchId: string): ChunkInfo {
    return {
      chunkId: `${batchId}_chunk_${index}`,
      chunkIndex: index,
      caseCount: chunkSize,
      startIndex: index * chunkSize,
      endIndex: (index * chunkSize) + chunkSize - 1,
      status: JobStatus.PENDING,
      createdAt: new Date(),
      errorCount: 0,
      retryCount: 0,
    };
  }

  /**
   * Queue scraping jobs for all chunks in a batch
   */
  private async queueScrapingJobs(batch: BatchCoordination, dateRange?: { from: Date; to: Date }): Promise<void> {
    const courtConfig = this.getCourtConfiguration(batch.court);

    for (const chunk of batch.chunks) {
      await this.queueChunkScraping(batch, chunk, dateRange);
      
      // Add delay between chunk queuing to respect rate limits
      if (courtConfig.rateLimit) {
        await this.delay(1000 / courtConfig.rateLimit);
      }
    }
  }

  /**
   * Queue scraping job for a specific chunk
   */
  private async queueChunkScraping(
    batch: BatchCoordination,
    chunk: ChunkInfo,
    dateRange?: { from: Date; to: Date }
  ): Promise<void> {
    const jobData: BatchJobData = {
      court: batch.court,
      dateRange,
      chunkInfo: {
        chunkIndex: chunk.chunkIndex,
        totalChunks: batch.chunksCreated,
        chunkSize: chunk.caseCount,
        totalCases: batch.totalCases,
      },
    };

    try {
      const job = await this.queueService.addBatchJob(QueueType.SCRAPING, jobData, {
        priority: batch.priority,
        jobId: chunk.chunkId,
      });

      chunk.scrapingJob = job.id?.toString();
      chunk.status = JobStatus.PENDING;
      
      logger.debug(`Queued scraping job ${job.id} for chunk ${chunk.chunkId}`);
      
    } catch (error) {
      chunk.status = JobStatus.FAILED;
      chunk.errorCount++;
      logger.error(`Failed to queue scraping job for chunk ${chunk.chunkId}:`, error);
      throw error;
    }
  }

  /**
   * Handle queue events for batch coordination
   */
  private handleQueueEvent(event: any): void {
    const { type, data } = event;

    switch (type) {
      case 'job_completed':
        this.handleJobCompleted(data);
        break;
      
      case 'job_failed':
        this.handleJobFailed(data);
        break;
      
      case 'job_started':
        this.handleJobStarted(data);
        break;
    }
  }

  /**
   * Handle job completion
   */
  private handleJobCompleted(data: any): void {
    const { jobId, queueType } = data;
    
    // Find the chunk associated with this job
    const { batch, chunk } = this.findChunkByJobId(jobId);
    
    if (!batch || !chunk) {
      return;
    }

    // Update chunk status based on queue type
    switch (queueType) {
      case QueueType.SCRAPING:
        chunk.status = JobStatus.COMPLETED;
        batch.chunksCompleted++;
        break;
      
      case QueueType.AI_PROCESSING:
        // AI processing completed, chunk moves to import phase
        break;
      
      case QueueType.NEO4J_IMPORT:
        // Import completed, chunk is fully done
        chunk.completedAt = new Date();
        break;
    }

    this.checkBatchCompletion(batch);
  }

  /**
   * Handle job failure
   */
  private handleJobFailed(data: any): void {
    const { jobId, error } = data;
    
    // Find the chunk associated with this job
    const { batch, chunk } = this.findChunkByJobId(jobId);
    
    if (!batch || !chunk) {
      return;
    }

    chunk.status = JobStatus.FAILED;
    chunk.errorCount++;
    batch.chunksFailed++;

    logger.error(`Chunk ${chunk.chunkId} failed: ${error}`);

    // Retry logic
    if (this.config.retryFailedChunks && chunk.retryCount < 3) {
      setTimeout(async () => {
        await this.retryChunk(batch, chunk);
      }, 5000 * Math.pow(2, chunk.retryCount)); // Exponential backoff
    }
  }

  /**
   * Handle job started
   */
  private handleJobStarted(data: any): void {
    const { jobId } = data;
    
    const { chunk } = this.findChunkByJobId(jobId);
    
    if (chunk) {
      chunk.status = JobStatus.ACTIVE;
    }
  }

  /**
   * Find chunk by job ID across all batches
   */
  private findChunkByJobId(jobId: string): { batch?: BatchCoordination; chunk?: ChunkInfo } {
    for (const batch of this.activeBatches.values()) {
      for (const chunk of batch.chunks) {
        if (chunk.scrapingJob === jobId || 
            chunk.aiProcessingJob === jobId || 
            chunk.importJob === jobId) {
          return { batch, chunk };
        }
      }
    }
    return {};
  }

  /**
   * Check if batch is completed and update status
   */
  private checkBatchCompletion(batch: BatchCoordination): void {
    const allChunksCompleted = batch.chunks.every(chunk => 
      chunk.status === JobStatus.COMPLETED || chunk.status === JobStatus.FAILED
    );

    if (allChunksCompleted) {
      const hasFailures = batch.chunks.some(chunk => chunk.status === JobStatus.FAILED);
      
      batch.status = hasFailures ? BatchStatus.FAILED : BatchStatus.COMPLETED;
      batch.estimatedCompletion = new Date();

      this.emit('batch:completed', {
        batchId: batch.batchId,
        court: batch.court,
        status: batch.status,
        chunksCompleted: batch.chunksCompleted,
        chunksFailed: batch.chunksFailed,
      });

      logger.info(`Batch ${batch.batchId} completed with status: ${batch.status}`);
    }
  }

  /**
   * Retry a failed chunk
   */
  private async retryChunk(batch: BatchCoordination, chunk: ChunkInfo): Promise<void> {
    try {
      chunk.retryCount++;
      await this.queueChunkScraping(batch, chunk);
      
      logger.info(`Retrying chunk ${chunk.chunkId} (attempt ${chunk.retryCount})`);
      
    } catch (error) {
      logger.error(`Failed to retry chunk ${chunk.chunkId}:`, error);
      chunk.status = JobStatus.FAILED;
    }
  }

  /**
   * Prioritize courts based on importance (UKSC > EWCA > EWHC)
   */
  private prioritizeCourts(courts: UKCourt[]): UKCourt[] {
    const priorityOrder = [
      UKCourt.UKSC,
      UKCourt.EWCA_CIV,
      UKCourt.EWCA_CRIM,
      UKCourt.EWHC_KB,
      UKCourt.EWHC_CH,
      UKCourt.EWHC_FAM,
    ];

    return courts.sort((a, b) => {
      const aIndex = priorityOrder.indexOf(a);
      const bIndex = priorityOrder.indexOf(b);
      return (aIndex === -1 ? 999 : aIndex) - (bIndex === -1 ? 999 : bIndex);
    });
  }

  /**
   * Calculate estimated completion time for batch
   */
  private calculateEstimatedCompletion(batch: BatchCoordination): Date {
    const courtConfig = this.getCourtConfiguration(batch.court);
    const avgProcessingTimePerChunk = 10 * 60 * 1000; // 10 minutes per chunk (estimate)
    const estimatedDuration = batch.chunksCreated * avgProcessingTimePerChunk / courtConfig.maxConcurrent;
    
    return new Date(Date.now() + estimatedDuration);
  }

  /**
   * Calculate number of processed cases in a batch
   */
  private calculateProcessedCases(batch: BatchCoordination): number {
    return batch.chunks
      .filter(chunk => chunk.status === JobStatus.COMPLETED)
      .reduce((sum, chunk) => sum + chunk.caseCount, 0);
  }

  /**
   * Calculate average batch duration
   */
  private calculateAverageBatchDuration(batches: BatchCoordination[]): number {
    const completedBatches = batches.filter(b => b.status === BatchStatus.COMPLETED && b.estimatedCompletion);
    
    if (completedBatches.length === 0) {
      return 0;
    }

    const totalDuration = completedBatches.reduce((sum, batch) => {
      if (batch.estimatedCompletion) {
        return sum + (batch.estimatedCompletion.getTime() - batch.startTime.getTime());
      }
      return sum;
    }, 0);

    return totalDuration / completedBatches.length;
  }

  /**
   * Utility delay function
   */
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}