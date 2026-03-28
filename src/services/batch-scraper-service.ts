/**
 * Production Batch Scraper Service for LexNovus UK
 * 
 * Handles scalable extraction of 12,000 cases (2000 per court) from UK National Archives
 * with intelligent rate limiting, error recovery, and progress tracking.
 */

import { UKCaseLawScraper } from '../scraper/uk-caselaw-scraper';
import { UKCase, UKCourt, ScrapingError, ScrapingStats } from '../scraper/types';
import { 
  BatchJob, 
  BatchJobData, 
  BatchCoordination, 
  ChunkInfo, 
  JobPriority, 
  JobStatus, 
  BatchStatus,
  QueueType,
  ProgressUpdate,
  COURT_PRIORITIES,
  CourtProcessingPriority
} from './queue-types';
import { ScraperWorkerPool } from '../workers/scraper-worker-pool';
import { RateLimiter } from '../utils/rate-limiter';
import { CircuitBreaker } from '../utils/circuit-breaker';
import { Logger } from '../utils/logger';
import { EventEmitter } from 'events';

interface BatchScrapingOptions {
  courts: UKCourt[];
  casesPerCourt: number;
  chunkSize: number;
  maxConcurrentWorkers: number;
  dateRanges?: { [court: string]: { from: Date; to: Date } };
  resumeBatchId?: string;
}

interface BatchScrapingResults {
  batchId: string;
  totalCasesTargeted: number;
  totalCasesScraped: number;
  successRate: number;
  processingTime: number;
  courtResults: CourtScrapingResult[];
  errors: ScrapingError[];
  stats: BatchScrapingStats;
}

interface CourtScrapingResult {
  court: UKCourt;
  targetCases: number;
  scrapedCases: number;
  chunksProcessed: number;
  totalChunks: number;
  successRate: number;
  averageChunkTime: number;
  errors: ScrapingError[];
}

interface BatchScrapingStats {
  startTime: Date;
  endTime?: Date;
  totalDuration?: number;
  averageCasesPerSecond: number;
  peakConcurrentWorkers: number;
  totalRetries: number;
  circuitBreakerTrips: number;
  rateLimitingEvents: number;
}

export class BatchScraperService extends EventEmitter {
  private readonly logger: Logger;
  private readonly workerPool: ScraperWorkerPool;
  private readonly rateLimiter: RateLimiter;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly activeBatches = new Map<string, BatchCoordination>();
  private readonly courtPriorities: Map<UKCourt, CourtProcessingPriority>;
  
  private stats: BatchScrapingStats = {
    startTime: new Date(),
    averageCasesPerSecond: 0,
    peakConcurrentWorkers: 0,
    totalRetries: 0,
    circuitBreakerTrips: 0,
    rateLimitingEvents: 0
  };

  constructor() {
    super();
    this.logger = new Logger('BatchScraperService');
    
    // Initialize court priorities map
    this.courtPriorities = new Map();
    COURT_PRIORITIES.forEach(priority => {
      this.courtPriorities.set(priority.court, priority);
    });

    // Initialize core components
    this.workerPool = new ScraperWorkerPool({
      maxWorkers: parseInt(process.env.MAX_SCRAPER_WORKERS || '60'),
      courtPriorities: this.courtPriorities,
      onProgress: this.handleWorkerProgress.bind(this),
      onError: this.handleWorkerError.bind(this)
    });

    this.rateLimiter = new RateLimiter({
      defaultRequestsPerSecond: 2,
      courtSpecificLimits: this.buildCourtRateLimits(),
      burstCapacity: 10,
      backoffOnLimit: true
    });

    this.circuitBreaker = new CircuitBreaker({
      failureThreshold: 5,
      recoveryTimeout: 30000,
      monitoringWindow: 60000,
      halfOpenMaxCalls: 3,
      onStateChange: this.handleCircuitBreakerStateChange.bind(this)
    });
  }

  /**
   * Main entry point for batch scraping operation
   */
  async scrapeBatch(options: BatchScrapingOptions): Promise<BatchScrapingResults> {
    const batchId = options.resumeBatchId || this.generateBatchId();
    
    this.logger.info(`Starting batch scraping operation: ${batchId}`);
    this.logger.info(`Target: ${options.casesPerCourt} cases from ${options.courts.length} courts`);
    
    this.stats.startTime = new Date();
    
    try {
      // Initialize batch coordination
      const batchCoordination = await this.initializeBatch(batchId, options);
      this.activeBatches.set(batchId, batchCoordination);
      
      // Process each court according to priority
      const courtResults = await this.processCourtsBatch(batchCoordination, options);
      
      // Calculate final results
      const results = this.calculateBatchResults(batchId, courtResults, options);
      
      this.logger.info(`Batch ${batchId} completed successfully`);
      this.logger.info(`Total cases scraped: ${results.totalCasesScraped}/${results.totalCasesTargeted}`);
      this.logger.info(`Success rate: ${(results.successRate * 100).toFixed(1)}%`);
      
      this.emit('batchCompleted', results);
      return results;
      
    } catch (error) {
      this.logger.error(`Batch ${batchId} failed: ${error}`);
      this.emit('batchFailed', { batchId, error });
      throw error;
    } finally {
      this.activeBatches.delete(batchId);
      await this.workerPool.shutdown();
    }
  }

  /**
   * Initialize batch coordination and chunking strategy
   */
  private async initializeBatch(
    batchId: string, 
    options: BatchScrapingOptions
  ): Promise<BatchCoordination> {
    
    const totalCases = options.courts.length * options.casesPerCourt;
    const chunks: ChunkInfo[] = [];
    let chunkIndex = 0;

    // Create chunks for each court based on priority
    for (const court of options.courts) {
      const priority = this.courtPriorities.get(court);
      const courtChunkSize = priority?.chunkSize || options.chunkSize;
      const numChunks = Math.ceil(options.casesPerCourt / courtChunkSize);

      for (let i = 0; i < numChunks; i++) {
        const startIndex = i * courtChunkSize;
        const endIndex = Math.min((i + 1) * courtChunkSize, options.casesPerCourt);
        const caseCount = endIndex - startIndex;

        chunks.push({
          chunkId: `${batchId}-${court}-${i}`,
          chunkIndex: chunkIndex++,
          caseCount,
          startIndex,
          endIndex,
          status: JobStatus.PENDING,
          createdAt: new Date(),
          errorCount: 0,
          retryCount: 0
        });
      }
    }

    const batchCoordination: BatchCoordination = {
      batchId,
      court: options.courts[0], // Primary court for batch tracking
      totalCases,
      chunksCreated: chunks.length,
      chunksCompleted: 0,
      chunksFailed: 0,
      startTime: new Date(),
      status: BatchStatus.INITIALIZING,
      priority: this.getHighestPriority(options.courts),
      chunks
    };

    this.logger.info(`Batch initialized: ${chunks.length} chunks across ${options.courts.length} courts`);
    return batchCoordination;
  }

  /**
   * Process courts in batch with priority-based scheduling
   */
  private async processCourtsBatch(
    batchCoordination: BatchCoordination,
    options: BatchScrapingOptions
  ): Promise<CourtScrapingResult[]> {
    
    const courtResults: CourtScrapingResult[] = [];
    batchCoordination.status = BatchStatus.SCRAPING;

    // Sort courts by priority for processing order
    const sortedCourts = this.sortCourtsByPriority(options.courts);
    
    for (const court of sortedCourts) {
      this.logger.info(`Processing court: ${court}`);
      
      try {
        const result = await this.processCourtChunks(
          court, 
          batchCoordination, 
          options
        );
        
        courtResults.push(result);
        this.emit('courtCompleted', { batchId: batchCoordination.batchId, court, result });
        
      } catch (error) {
        this.logger.error(`Failed to process court ${court}: ${error}`);
        
        const failedResult: CourtScrapingResult = {
          court,
          targetCases: options.casesPerCourt,
          scrapedCases: 0,
          chunksProcessed: 0,
          totalChunks: 0,
          successRate: 0,
          averageChunkTime: 0,
          errors: [{
            url: `court-${court}`,
            error: error instanceof Error ? error.message : String(error) || 'Court processing failed',
            timestamp: new Date()
          }]
        };
        
        courtResults.push(failedResult);
        this.emit('courtFailed', { batchId: batchCoordination.batchId, court, error });
      }
    }

    batchCoordination.status = BatchStatus.COMPLETED;
    return courtResults;
  }

  /**
   * Process chunks for a specific court
   */
  private async processCourtChunks(
    court: UKCourt,
    batchCoordination: BatchCoordination,
    options: BatchScrapingOptions
  ): Promise<CourtScrapingResult> {
    
    const courtChunks = batchCoordination.chunks.filter(chunk => 
      chunk.chunkId.includes(court)
    );
    
    const priority = this.courtPriorities.get(court);
    const maxConcurrent = priority?.maxConcurrent || 10;
    const rateLimit = priority?.rateLimit || 5;

    // Configure rate limiter for this court
    await this.rateLimiter.setCourtLimit(court, rateLimit);

    const startTime = Date.now();
    const scrapedCases: UKCase[] = [];
    const errors: ScrapingError[] = [];
    let chunksProcessed = 0;

    // Process chunks with controlled concurrency
    const chunkPromises = courtChunks.map(async (chunk, index) => {
      // Stagger chunk starts to avoid thundering herd
      await this.delay(index * 100);
      
      try {
        await this.rateLimiter.acquire(court);
        
        if (this.circuitBreaker.shouldAllowRequest()) {
          chunk.status = JobStatus.ACTIVE;
          const chunkCases = await this.processChunk(chunk, court, options);
          
          scrapedCases.push(...chunkCases);
          chunk.status = JobStatus.COMPLETED;
          chunk.completedAt = new Date();
          chunksProcessed++;
          
          batchCoordination.chunksCompleted++;
          this.circuitBreaker.recordSuccess();
          
        } else {
          throw new Error('Circuit breaker is open');
        }
        
      } catch (error) {
        this.handleChunkError(chunk, error, errors);
        this.circuitBreaker.recordFailure();
        this.stats.circuitBreakerTrips++;
      }
    });

    // Execute with concurrency limit
    await this.executeWithConcurrency(chunkPromises, maxConcurrent);

    const endTime = Date.now();
    const processingTime = endTime - startTime;

    return {
      court,
      targetCases: options.casesPerCourt,
      scrapedCases: scrapedCases.length,
      chunksProcessed,
      totalChunks: courtChunks.length,
      successRate: scrapedCases.length / options.casesPerCourt,
      averageChunkTime: processingTime / courtChunks.length,
      errors
    };
  }

  /**
   * Process a single chunk of cases
   */
  private async processChunk(
    chunk: ChunkInfo,
    court: UKCourt,
    options: BatchScrapingOptions
  ): Promise<UKCase[]> {
    
    this.logger.info(`Processing chunk ${chunk.chunkId} (${chunk.caseCount} cases)`);
    
    const scraper = new UKCaseLawScraper();
    const cases: UKCase[] = [];
    
    // Get date range for this court
    const dateRange = options.dateRanges?.[court] || {
      from: new Date('2020-01-01'),
      to: new Date()
    };

    // Get case URLs for this chunk
    const urls = await this.getCaseUrlsForChunk(
      court, 
      chunk, 
      dateRange,
      scraper
    );

    // Process each URL in the chunk
    for (const url of urls) {
      try {
        await this.rateLimiter.acquire(court);
        
        const caseData = await scraper.scrapeCase(url);
        if (caseData) {
          cases.push(caseData);
        }
        
        // Emit progress update
        this.emitProgressUpdate(chunk, cases.length, urls.length);
        
      } catch (error) {
        this.logger.error(`Failed to scrape case ${url}: ${error}`);
        chunk.errorCount++;
      }
    }

    this.logger.info(`Chunk ${chunk.chunkId} completed: ${cases.length}/${urls.length} cases`);
    return cases;
  }

  /**
   * Get case URLs for a specific chunk
   */
  private async getCaseUrlsForChunk(
    court: UKCourt,
    chunk: ChunkInfo,
    dateRange: { from: Date; to: Date },
    scraper: UKCaseLawScraper
  ): Promise<string[]> {
    
    const urls: string[] = [];
    let page = 1;
    let totalCollected = 0;

    while (totalCollected < chunk.caseCount) {
      try {
        const pageUrls = await scraper.getCaseUrls({
          court: this.mapCourtToString(court),
          dateFrom: dateRange.from,
          dateTo: dateRange.to,
          page
        });

        if (pageUrls.length === 0) break;

        // Take only what we need for this chunk
        const needed = chunk.caseCount - totalCollected;
        const toTake = Math.min(pageUrls.length, needed);
        
        urls.push(...pageUrls.slice(0, toTake));
        totalCollected += toTake;
        
        page++;
        
      } catch (error) {
        this.logger.error(`Failed to get case URLs for ${court} page ${page}: ${error}`);
        break;
      }
    }

    return urls;
  }

  /**
   * Handle worker progress updates
   */
  private handleWorkerProgress(update: ProgressUpdate): void {
    this.emit('progress', update);
    
    // Update batch coordination
    const batch = this.activeBatches.get(update.batchId);
    if (batch) {
      const chunk = batch.chunks.find(c => c.chunkId === update.chunkId);
      if (chunk) {
        // Update chunk progress
        this.updateBatchProgress(batch);
      }
    }
  }

  /**
   * Handle worker errors
   */
  private handleWorkerError(error: any): void {
    this.logger.error(`Worker error: ${error}`);
    this.emit('workerError', error);
  }

  /**
   * Handle circuit breaker state changes
   */
  private handleCircuitBreakerStateChange(state: string): void {
    this.logger.warn(`Circuit breaker state changed to: ${state}`);
    this.emit('circuitBreakerStateChange', state);
  }

  /**
   * Handle chunk processing errors with retry logic
   */
  private handleChunkError(
    chunk: ChunkInfo, 
    error: any, 
    errors: ScrapingError[]
  ): void {
    
    chunk.errorCount++;
    chunk.retryCount++;
    chunk.status = JobStatus.FAILED;
    
    const scrapingError: ScrapingError = {
      url: chunk.chunkId,
      error: error instanceof Error ? error.message : String(error) || 'Chunk processing failed',
      timestamp: new Date()
    };
    
    errors.push(scrapingError);
    this.stats.totalRetries++;
    
    this.logger.error(`Chunk ${chunk.chunkId} failed (attempt ${chunk.retryCount}): ${error}`);
    
    // Emit error event
    this.emit('chunkError', { chunk, error: scrapingError });
  }

  /**
   * Calculate final batch results
   */
  private calculateBatchResults(
    batchId: string,
    courtResults: CourtScrapingResult[],
    options: BatchScrapingOptions
  ): BatchScrapingResults {
    
    const totalCasesTargeted = options.courts.length * options.casesPerCourt;
    const totalCasesScraped = courtResults.reduce((sum, result) => sum + result.scrapedCases, 0);
    const allErrors = courtResults.flatMap(result => result.errors);
    
    this.stats.endTime = new Date();
    this.stats.totalDuration = this.stats.endTime.getTime() - this.stats.startTime.getTime();
    this.stats.averageCasesPerSecond = totalCasesScraped / (this.stats.totalDuration / 1000);

    return {
      batchId,
      totalCasesTargeted,
      totalCasesScraped,
      successRate: totalCasesScraped / totalCasesTargeted,
      processingTime: this.stats.totalDuration || 0,
      courtResults,
      errors: allErrors,
      stats: this.stats
    };
  }

  // Utility methods

  private generateBatchId(): string {
    return `batch-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  private sortCourtsByPriority(courts: UKCourt[]): UKCourt[] {
    return courts.sort((a, b) => {
      const priorityA = this.courtPriorities.get(a)?.priority || JobPriority.LOW;
      const priorityB = this.courtPriorities.get(b)?.priority || JobPriority.LOW;
      return priorityA - priorityB;
    });
  }

  private getHighestPriority(courts: UKCourt[]): JobPriority {
    let highest = JobPriority.LOW;
    for (const court of courts) {
      const priority = this.courtPriorities.get(court)?.priority || JobPriority.LOW;
      if (priority < highest) {
        highest = priority;
      }
    }
    return highest;
  }

  private buildCourtRateLimits(): Map<string, number> {
    const limits = new Map<string, number>();
    COURT_PRIORITIES.forEach(priority => {
      limits.set(priority.court, priority.rateLimit);
    });
    return limits;
  }

  private mapCourtToString(court: UKCourt): string {
    const mapping: { [key in UKCourt]: string } = {
      [UKCourt.UKSC]: 'uksc',
      [UKCourt.EWCA_CIV]: 'ewca/civ',
      [UKCourt.EWCA_CRIM]: 'ewca/crim',
      [UKCourt.EWHC_KB]: 'ewhc/kb',
      [UKCourt.EWHC_CH]: 'ewhc/ch',
      [UKCourt.EWHC_FAM]: 'ewhc/fam',
      [UKCourt.EWHC_ADMIN]: 'ewhc/admin',
      [UKCourt.UKUT]: 'ukut',
      [UKCourt.UKFTT]: 'ukftt'
    };
    return mapping[court];
  }

  private async executeWithConcurrency<T>(
    promises: Promise<T>[],
    concurrency: number
  ): Promise<T[]> {
    const results: T[] = [];
    const executing: Promise<any>[] = [];

    for (const promise of promises) {
      const wrappedPromise = promise.then(result => {
        results.push(result);
        executing.splice(executing.indexOf(wrappedPromise), 1);
        return result;
      });

      executing.push(wrappedPromise);

      if (executing.length >= concurrency) {
        await Promise.race(executing);
      }
    }

    await Promise.all(executing);
    return results;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private emitProgressUpdate(chunk: ChunkInfo, current: number, total: number): void {
    const progress: ProgressUpdate = {
      jobId: chunk.chunkId,
      batchId: chunk.chunkId.split('-')[0] + '-' + chunk.chunkId.split('-')[1],
      chunkId: chunk.chunkId,
      progress: {
        current,
        total,
        percentage: (current / total) * 100,
        stage: 'scraping',
        message: `Processing chunk ${chunk.chunkIndex + 1}`,
        startTime: chunk.createdAt,
        casesProcessed: current,
        errorsEncountered: chunk.errorCount
      },
      timestamp: new Date()
    };

    this.emit('progress', progress);
  }

  private updateBatchProgress(batch: BatchCoordination): void {
    const completedChunks = batch.chunks.filter(c => c.status === JobStatus.COMPLETED).length;
    const failedChunks = batch.chunks.filter(c => c.status === JobStatus.FAILED).length;
    
    batch.chunksCompleted = completedChunks;
    batch.chunksFailed = failedChunks;
    
    if (completedChunks + failedChunks === batch.chunksCreated) {
      batch.status = BatchStatus.COMPLETED;
    }
  }

  /**
   * Get current batch status
   */
  getBatchStatus(batchId: string): BatchCoordination | null {
    return this.activeBatches.get(batchId) || null;
  }

  /**
   * Get current service statistics
   */
  getStats(): BatchScrapingStats {
    return { ...this.stats };
  }

  /**
   * Pause an active batch
   */
  async pauseBatch(batchId: string): Promise<void> {
    const batch = this.activeBatches.get(batchId);
    if (batch) {
      batch.status = BatchStatus.PAUSED;
      await this.workerPool.pause();
      this.logger.info(`Batch ${batchId} paused`);
    }
  }

  /**
   * Resume a paused batch
   */
  async resumeBatch(batchId: string): Promise<void> {
    const batch = this.activeBatches.get(batchId);
    if (batch && batch.status === BatchStatus.PAUSED) {
      batch.status = BatchStatus.SCRAPING;
      await this.workerPool.resume();
      this.logger.info(`Batch ${batchId} resumed`);
    }
  }
}