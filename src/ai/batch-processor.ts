// Batch Processor - High-throughput AI processing with OpenAI API optimization
// Handles 1000+ cases per hour with intelligent rate limiting and error recovery

import Bottleneck from 'bottleneck';
import Bull, { Job } from 'bull';
import { Logger } from '../utils/logger';
import { AIExtractionService } from '../services/ai-extraction-service';
import { UKCourtDecision } from '../database/entities/uk-case.entity';
import { 
  LegalArgumentExtraction,
  TokenUsage,
  ExtractionMetadata 
} from '../services/ai-types';
import { 
  BatchJob, 
  BatchJobData, 
  QueueType, 
  JobPriority,
  BatchCoordination,
  BatchStatus,
  JobStatus,
  COURT_PRIORITIES 
} from '../services/queue-types';

interface ProcessingStats {
  totalCases: number;
  processedCases: number;
  failedCases: number;
  averageProcessingTime: number;
  tokensUsed: number;
  estimatedCost: number;
  throughputPerHour: number;
  currentBatchId?: string;
  startTime: Date;
  lastUpdateTime: Date;
}

interface RateLimitState {
  requestsInWindow: number;
  windowStart: Date;
  dailyTokens: number;
  dailyStart: Date;
  isThrottled: boolean;
  nextAvailableTime?: Date;
}

export class AIBatchProcessor {
  private aiService: AIExtractionService;
  private processingQueue: Bull.Queue;
  private rateLimiter: Bottleneck;
  private stats: ProcessingStats;
  private rateLimitState: RateLimitState;
  
  // OpenAI Rate Limits (conservative estimates)
  private readonly MAX_REQUESTS_PER_MINUTE = 800; // 10,000 RPM limit, use 80%
  private readonly MAX_TOKENS_PER_DAY = 2000000; // 2M tokens daily limit
  private readonly MAX_CONCURRENT_REQUESTS = 20;
  private readonly TARGET_THROUGHPUT = 1000; // Cases per hour target

  constructor(redisConfig: any) {
    this.aiService = new AIExtractionService();
    
    // Initialize Bull queue for job management
    this.processingQueue = new Bull('ai-processing', {
      redis: redisConfig,
      defaultJobOptions: {
        removeOnComplete: 100,
        removeOnFail: 50,
        backoff: {
          type: 'exponential',
          delay: 2000
        },
        attempts: 3
      }
    });

    // Initialize advanced rate limiter
    this.rateLimiter = new Bottleneck({
      maxConcurrent: this.MAX_CONCURRENT_REQUESTS,
      minTime: Math.ceil(60000 / this.MAX_REQUESTS_PER_MINUTE), // Spread requests evenly
      reservoir: this.MAX_REQUESTS_PER_MINUTE,
      reservoirRefreshAmount: this.MAX_REQUESTS_PER_MINUTE,
      reservoirRefreshInterval: 60 * 1000, // 1 minute
      
      // Advanced scheduling
      strategy: Bottleneck.strategy.BLOCK,
      highWater: 100,
      penalty: 5000 // 5 second penalty for rejected requests
    });

    this.initializeStats();
    this.initializeRateLimitState();
    this.setupQueueProcessors();
    this.setupRateLimitMonitoring();
  }

  /**
   * Process a batch of UK court cases with intelligent batching
   */
  async processCaseBatch(
    cases: UKCourtDecision[], 
    batchId: string,
    priority: JobPriority = JobPriority.NORMAL
  ): Promise<BatchCoordination> {
    logger.info(`Starting batch processing for ${cases.length} cases`, { 
      batchId, 
      priority,
      estimatedTime: this.estimateProcessingTime(cases.length)
    });

    const batchCoordination: BatchCoordination = {
      batchId,
      court: this.determinePrimaryCourt(cases),
      totalCases: cases.length,
      chunksCreated: 0,
      chunksCompleted: 0,
      chunksFailed: 0,
      startTime: new Date(),
      status: BatchStatus.INITIALIZING,
      priority,
      chunks: []
    };

    try {
      // Optimize chunk size based on court priority and current load
      const optimalChunkSize = this.calculateOptimalChunkSize(cases, priority);
      const chunks = this.createOptimizedChunks(cases, optimalChunkSize);
      
      batchCoordination.chunksCreated = chunks.length;
      batchCoordination.status = BatchStatus.PROCESSING;
      
      // Submit chunks to queue with priority-based scheduling
      const jobPromises = chunks.map((chunk, index) => 
        this.submitChunkJob(chunk, batchId, index, priority)
      );

      // Update coordination with chunk info
      batchCoordination.chunks = chunks.map((chunk, index) => ({
        chunkId: `${batchId}-chunk-${index}`,
        chunkIndex: index,
        caseCount: chunk.length,
        startIndex: index * optimalChunkSize,
        endIndex: Math.min((index + 1) * optimalChunkSize, cases.length),
        status: JobStatus.PENDING,
        createdAt: new Date(),
        errorCount: 0,
        retryCount: 0
      }));

      // Wait for initial submission to complete
      await Promise.allSettled(jobPromises);
      
      logger.info(`Batch ${batchId} submitted successfully`, {
        totalChunks: chunks.length,
        totalCases: cases.length,
        estimatedCompletion: this.estimateCompletionTime(cases.length)
      });

      return batchCoordination;

    } catch (error) {
      logger.error(`Failed to process batch ${batchId}`, { error });
      batchCoordination.status = BatchStatus.FAILED;
      throw error;
    }
  }

  /**
   * Process individual case with full error handling
   */
  async processSingleCase(case_: UKCourtDecision): Promise<LegalArgumentExtraction> {
    const startTime = Date.now();
    
    try {
      // Check rate limits before processing
      await this.enforceRateLimit();
      
      // Process case through AI service
      const extraction = await this.rateLimiter.schedule(
        () => this.aiService.extractLegalArguments(case_)
      );

      // Update processing statistics
      this.updateStats(case_, extraction, Date.now() - startTime);
      
      logger.debug(`Successfully processed case ${case_.neutralCitation}`, {
        processingTime: Date.now() - startTime,
        accuracy: extraction.metadata.accuracy
      });

      return extraction;

    } catch (error) {
      this.stats.failedCases++;
      logger.error(`Failed to process case ${case_.neutralCitation}`, { 
        error: error instanceof Error ? error.message : String(error),
        caseId: case_.id
      });
      throw error;
    }
  }

  /**
   * Get current processing statistics and health metrics
   */
  getProcessingStats(): ProcessingStats & { rateLimitState: RateLimitState } {
    const now = Date.now();
    const elapsedHours = (now - this.stats.startTime.getTime()) / (1000 * 60 * 60);
    
    this.stats.throughputPerHour = elapsedHours > 0 ? 
      this.stats.processedCases / elapsedHours : 0;

    return {
      ...this.stats,
      rateLimitState: this.rateLimitState
    };
  }

  /**
   * Dynamically adjust processing rate based on API response times and errors
   */
  async optimizeProcessingRate(): Promise<void> {
    const currentStats = this.getProcessingStats();
    const errorRate = this.stats.failedCases / Math.max(this.stats.totalCases, 1);
    
    // Adjust rate based on error rate and throughput
    if (errorRate > 0.05) { // > 5% error rate
      logger.warn('High error rate detected, reducing processing rate');
      this.rateLimiter.updateSettings({
        maxConcurrent: Math.max(5, this.MAX_CONCURRENT_REQUESTS - 5),
        minTime: this.rateLimiter.settings.minTime * 1.5
      });
    } else if (currentStats.throughputPerHour < this.TARGET_THROUGHPUT * 0.8) {
      logger.info('Low throughput detected, optimizing rate limits');
      this.rateLimiter.updateSettings({
        maxConcurrent: Math.min(this.MAX_CONCURRENT_REQUESTS + 2, 25),
        minTime: Math.max(50, this.rateLimiter.settings.minTime * 0.9)
      });
    }

    // Check token usage and adjust if approaching limits
    if (this.rateLimitState.dailyTokens > this.MAX_TOKENS_PER_DAY * 0.8) {
      logger.warn('Approaching daily token limit, throttling requests');
      this.rateLimitState.isThrottled = true;
    }
  }

  /**
   * Priority-based case processing with court hierarchy consideration
   */
  async processCasesByPriority(cases: UKCourtDecision[]): Promise<LegalArgumentExtraction[]> {
    // Sort cases by court priority
    const prioritizedCases = this.sortCasesByPriority(cases);
    const results: LegalArgumentExtraction[] = [];
    
    // Process in priority order with dynamic batching
    for (const priorityGroup of this.groupCasesByPriority(prioritizedCases)) {
      const batchSize = this.calculateOptimalChunkSize(priorityGroup.cases, priorityGroup.priority);
      
      for (let i = 0; i < priorityGroup.cases.length; i += batchSize) {
        const batch = priorityGroup.cases.slice(i, i + batchSize);
        const batchResults = await Promise.all(
          batch.map(case_ => this.processSingleCase(case_))
        );
        results.push(...batchResults);
        
        // Dynamic rate optimization between batches
        await this.optimizeProcessingRate();
      }
    }

    return results;
  }

  /**
   * Emergency pause processing (e.g., API limit reached)
   */
  async pauseProcessing(reason: string): Promise<void> {
    logger.warn(`Pausing AI processing: ${reason}`);
    
    await this.processingQueue.pause(true); // Pause locally and globally
    this.rateLimitState.isThrottled = true;
    
    // Set next available time based on reason
    if (reason.includes('rate limit')) {
      this.rateLimitState.nextAvailableTime = new Date(Date.now() + 60000); // 1 minute
    } else if (reason.includes('daily limit')) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(0, 0, 0, 0);
      this.rateLimitState.nextAvailableTime = tomorrow;
    }
  }

  /**
   * Resume processing after pause
   */
  async resumeProcessing(): Promise<void> {
    logger.info('Resuming AI processing');
    
    this.rateLimitState.isThrottled = false;
    this.rateLimitState.nextAvailableTime = undefined;
    await this.processingQueue.resume(true);
  }

  /**
   * Private helper methods
   */
  private initializeStats(): void {
    this.stats = {
      totalCases: 0,
      processedCases: 0,
      failedCases: 0,
      averageProcessingTime: 0,
      tokensUsed: 0,
      estimatedCost: 0,
      throughputPerHour: 0,
      startTime: new Date(),
      lastUpdateTime: new Date()
    };
  }

  private initializeRateLimitState(): void {
    this.rateLimitState = {
      requestsInWindow: 0,
      windowStart: new Date(),
      dailyTokens: 0,
      dailyStart: new Date(),
      isThrottled: false
    };
  }

  private setupQueueProcessors(): void {
    this.processingQueue.process('chunk-processing', this.MAX_CONCURRENT_REQUESTS, async (job: Job) => {
      const { cases, batchId, chunkIndex } = job.data as BatchJobData & { cases: UKCourtDecision[] };
      
      try {
        const results = await Promise.all(
          cases.map(case_ => this.processSingleCase(case_))
        );
        
        return {
          batchId,
          chunkIndex,
          results,
          processedAt: new Date()
        };
      } catch (error) {
        logger.error(`Chunk processing failed`, { batchId, chunkIndex, error });
        throw error;
      }
    });
  }

  private setupRateLimitMonitoring(): void {
    // Monitor rate limit state every minute
    setInterval(() => {
      const now = new Date();
      
      // Reset minute window
      if (now.getTime() - this.rateLimitState.windowStart.getTime() >= 60000) {
        this.rateLimitState.requestsInWindow = 0;
        this.rateLimitState.windowStart = now;
      }
      
      // Reset daily window  
      if (now.getDate() !== this.rateLimitState.dailyStart.getDate()) {
        this.rateLimitState.dailyTokens = 0;
        this.rateLimitState.dailyStart = now;
      }
      
    }, 60000);
  }

  private async enforceRateLimit(): Promise<void> {
    if (this.rateLimitState.isThrottled) {
      if (this.rateLimitState.nextAvailableTime && 
          Date.now() < this.rateLimitState.nextAvailableTime.getTime()) {
        const waitTime = this.rateLimitState.nextAvailableTime.getTime() - Date.now();
        logger.info(`Rate limited, waiting ${waitTime}ms`);
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
      this.rateLimitState.isThrottled = false;
    }
  }

  private updateStats(
    case_: UKCourtDecision, 
    extraction: LegalArgumentExtraction, 
    processingTime: number
  ): void {
    this.stats.processedCases++;
    this.stats.totalCases++;
    
    // Update average processing time
    this.stats.averageProcessingTime = 
      (this.stats.averageProcessingTime * (this.stats.processedCases - 1) + processingTime) / 
      this.stats.processedCases;
    
    // Update token usage if available
    if (extraction.metadata.tokenUsage) {
      this.stats.tokensUsed += extraction.metadata.tokenUsage.totalTokens;
      this.stats.estimatedCost += extraction.metadata.tokenUsage.cost || 0;
      
      this.rateLimitState.dailyTokens += extraction.metadata.tokenUsage.totalTokens;
    }
    
    this.stats.lastUpdateTime = new Date();
  }

  private calculateOptimalChunkSize(cases: UKCourtDecision[], priority: JobPriority): number {
    const baseSizes = {
      [JobPriority.CRITICAL]: 25,  // Smaller chunks for faster processing
      [JobPriority.HIGH]: 50,
      [JobPriority.NORMAL]: 100,
      [JobPriority.LOW]: 150
    };
    
    let chunkSize = baseSizes[priority];
    
    // Adjust based on current system load
    if (this.rateLimitState.isThrottled) {
      chunkSize = Math.floor(chunkSize * 0.5);
    }
    
    // Consider average case length
    const avgLength = cases.reduce((sum, c) => sum + c.fullText.length, 0) / cases.length;
    if (avgLength > 100000) { // Very long cases
      chunkSize = Math.floor(chunkSize * 0.7);
    }
    
    return Math.max(10, chunkSize);
  }

  private createOptimizedChunks(cases: UKCourtDecision[], chunkSize: number): UKCourtDecision[][] {
    const chunks: UKCourtDecision[][] = [];
    
    for (let i = 0; i < cases.length; i += chunkSize) {
      chunks.push(cases.slice(i, i + chunkSize));
    }
    
    return chunks;
  }

  private async submitChunkJob(
    chunk: UKCourtDecision[], 
    batchId: string, 
    chunkIndex: number, 
    priority: JobPriority
  ): Promise<Job> {
    const jobData: BatchJobData & { cases: UKCourtDecision[] } = {
      court: this.determinePrimaryCourt(chunk),
      cases: chunk,
      chunkInfo: {
        chunkIndex,
        totalChunks: 0, // Will be updated by caller
        chunkSize: chunk.length,
        totalCases: chunk.length
      },
      metadata: {
        aiConfig: {
          model: 'gpt-4o',
          temperature: 0.1,
          maxTokens: 16384,
          batchSize: chunk.length,
          promptTemplate: 'uk-legal-extraction',
          extractionFields: ['arguments', 'entities', 'precedents']
        }
      }
    };

    return await this.processingQueue.add(
      'chunk-processing',
      { ...jobData, batchId, chunkIndex },
      {
        priority: this.convertPriorityToScore(priority),
        delay: 0,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 }
      }
    );
  }

  private sortCasesByPriority(cases: UKCourtDecision[]): UKCourtDecision[] {
    const courtPriorityMap = new Map(COURT_PRIORITIES.map(cp => [cp.court, cp.priority]));
    
    return cases.sort((a, b) => {
      const priorityA = courtPriorityMap.get(a.court as any) || JobPriority.LOW;
      const priorityB = courtPriorityMap.get(b.court as any) || JobPriority.LOW;
      return priorityA - priorityB;
    });
  }

  private groupCasesByPriority(cases: UKCourtDecision[]): Array<{priority: JobPriority, cases: UKCourtDecision[]}> {
    const groups = new Map<JobPriority, UKCourtDecision[]>();
    const courtPriorityMap = new Map(COURT_PRIORITIES.map(cp => [cp.court, cp.priority]));
    
    for (const case_ of cases) {
      const priority = courtPriorityMap.get(case_.court as any) || JobPriority.LOW;
      if (!groups.has(priority)) groups.set(priority, []);
      groups.get(priority)!.push(case_);
    }
    
    return Array.from(groups.entries())
      .map(([priority, cases]) => ({ priority, cases }))
      .sort((a, b) => a.priority - b.priority);
  }

  private determinePrimaryCourt(cases: UKCourtDecision[]): any {
    if (cases.length === 0) return 'Unknown';
    
    // Return the highest priority court in the batch
    const courtCounts = new Map<string, number>();
    for (const case_ of cases) {
      courtCounts.set(case_.court, (courtCounts.get(case_.court) || 0) + 1);
    }
    
    return Array.from(courtCounts.entries())
      .sort((a, b) => b[1] - a[1])[0][0]; // Most frequent court
  }

  private convertPriorityToScore(priority: JobPriority): number {
    // Bull queue uses higher numbers for higher priority
    return 10 - priority;
  }

  private estimateProcessingTime(caseCount: number): string {
    const avgTimePerCase = this.stats.averageProcessingTime || 30000; // 30s default
    const totalMs = caseCount * avgTimePerCase;
    const hours = Math.floor(totalMs / (1000 * 60 * 60));
    const minutes = Math.floor((totalMs % (1000 * 60 * 60)) / (1000 * 60));
    
    return `${hours}h ${minutes}m`;
  }

  private estimateCompletionTime(caseCount: number): Date {
    const avgTimePerCase = this.stats.averageProcessingTime || 30000;
    const estimatedMs = caseCount * avgTimePerCase;
    return new Date(Date.now() + estimatedMs);
  }
}