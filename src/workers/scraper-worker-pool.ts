/**
 * Scraper Worker Pool Management System
 * 
 * Manages 60 concurrent workers with intelligent load balancing,
 * court-specific priority scheduling, and dynamic worker allocation.
 */

import { EventEmitter } from 'events';
import { UKCaseLawScraper } from '../scraper/uk-caselaw-scraper';
import { UKCase, UKCourt } from '../scraper/types';
import { 
  BatchJob,
  ChunkInfo,
  JobStatus,
  JobPriority,
  ProgressUpdate,
  CourtProcessingPriority
} from '../services/queue-types';
import { Logger } from '../utils/logger';
import { RateLimiter } from '../utils/rate-limiter';

interface WorkerPoolConfig {
  maxWorkers: number;
  courtPriorities: Map<UKCourt, CourtProcessingPriority>;
  onProgress?: (update: ProgressUpdate) => void;
  onError?: (error: any) => void;
  onWorkerCreated?: (workerId: string) => void;
  onWorkerDestroyed?: (workerId: string) => void;
}

interface Worker {
  id: string;
  court?: UKCourt;
  priority: JobPriority;
  status: WorkerStatus;
  currentJob?: BatchJob;
  scraper: UKCaseLawScraper;
  createdAt: Date;
  lastActivity: Date;
  totalProcessed: number;
  totalErrors: number;
  averageProcessingTime: number;
}

enum WorkerStatus {
  IDLE = 'idle',
  ACTIVE = 'active',
  PAUSED = 'paused',
  ERROR = 'error',
  SHUTTING_DOWN = 'shutting_down'
}

interface WorkerMetrics {
  totalWorkers: number;
  activeWorkers: number;
  idleWorkers: number;
  pausedWorkers: number;
  errorWorkers: number;
  totalJobsProcessed: number;
  averageJobTime: number;
  throughputPerSecond: number;
  courtsBeingProcessed: UKCourt[];
  workerUtilization: number;
}

interface QueuedJob {
  job: BatchJob;
  queuedAt: Date;
  priority: JobPriority;
  court: UKCourt;
}

export class ScraperWorkerPool extends EventEmitter {
  private readonly logger: Logger;
  private readonly config: WorkerPoolConfig;
  private readonly workers = new Map<string, Worker>();
  private readonly jobQueue: QueuedJob[] = [];
  private readonly activeJobs = new Map<string, BatchJob>();
  
  private isRunning = false;
  private isPaused = false;
  private workerIdCounter = 0;
  private poolStartTime = new Date();
  private totalJobsProcessed = 0;
  private totalProcessingTime = 0;

  constructor(config: WorkerPoolConfig) {
    super();
    this.config = config;
    this.logger = new Logger('ScraperWorkerPool');
    
    this.logger.info(`Initializing worker pool with ${config.maxWorkers} workers`);
  }

  /**
   * Start the worker pool
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      this.logger.warn('Worker pool is already running');
      return;
    }

    this.isRunning = true;
    this.isPaused = false;
    this.poolStartTime = new Date();

    // Create initial workers based on court priorities
    await this.createInitialWorkers();
    
    // Start job processing loop
    this.startJobProcessingLoop();

    this.logger.info(`Worker pool started with ${this.workers.size} workers`);
    this.emit('poolStarted', { workerCount: this.workers.size });
  }

  /**
   * Add a job to the processing queue
   */
  async addJob(job: BatchJob): Promise<void> {
    if (!this.isRunning) {
      throw new Error('Worker pool is not running');
    }

    const queuedJob: QueuedJob = {
      job,
      queuedAt: new Date(),
      priority: job.priority,
      court: job.court
    };

    // Insert job in priority order
    this.insertJobByPriority(queuedJob);
    
    this.logger.debug(`Job ${job.id} queued for court ${job.court} with priority ${job.priority}`);
    this.emit('jobQueued', job);

    // Try to process immediately if workers available
    await this.processNextJobs();
  }

  /**
   * Process multiple jobs in batch
   */
  async addJobs(jobs: BatchJob[]): Promise<void> {
    const promises = jobs.map(job => this.addJob(job));
    await Promise.all(promises);
  }

  /**
   * Pause the worker pool
   */
  async pause(): Promise<void> {
    this.isPaused = true;
    this.workers.forEach(worker => {
      if (worker.status === WorkerStatus.IDLE) {
        worker.status = WorkerStatus.PAUSED;
      }
    });

    this.logger.info('Worker pool paused');
    this.emit('poolPaused');
  }

  /**
   * Resume the worker pool
   */
  async resume(): Promise<void> {
    this.isPaused = false;
    this.workers.forEach(worker => {
      if (worker.status === WorkerStatus.PAUSED) {
        worker.status = WorkerStatus.IDLE;
      }
    });

    // Resume job processing
    await this.processNextJobs();

    this.logger.info('Worker pool resumed');
    this.emit('poolResumed');
  }

  /**
   * Shutdown the worker pool
   */
  async shutdown(): Promise<void> {
    this.logger.info('Shutting down worker pool...');
    this.isRunning = false;

    // Mark all workers as shutting down
    this.workers.forEach(worker => {
      worker.status = WorkerStatus.SHUTTING_DOWN;
    });

    // Wait for active jobs to complete
    await this.waitForActiveJobsToComplete();

    // Clear workers
    this.workers.clear();
    this.activeJobs.clear();
    this.jobQueue.length = 0;

    this.logger.info('Worker pool shutdown complete');
    this.emit('poolShutdown');
  }

  /**
   * Create initial workers based on court priorities
   */
  private async createInitialWorkers(): Promise<void> {
    const totalWorkers = this.config.maxWorkers;
    let workersCreated = 0;

    // Allocate workers based on court priorities
    for (const [court, priority] of this.config.courtPriorities) {
      const courtWorkers = Math.floor(priority.maxConcurrent * 0.6); // 60% of max concurrent
      
      for (let i = 0; i < courtWorkers && workersCreated < totalWorkers; i++) {
        await this.createWorker(court, priority.priority);
        workersCreated++;
      }
    }

    // Create remaining generic workers
    while (workersCreated < totalWorkers) {
      await this.createWorker(undefined, JobPriority.NORMAL);
      workersCreated++;
    }
  }

  /**
   * Create a new worker
   */
  private async createWorker(
    court?: UKCourt, 
    priority: JobPriority = JobPriority.NORMAL
  ): Promise<Worker> {
    
    const workerId = `worker-${++this.workerIdCounter}`;
    
    const worker: Worker = {
      id: workerId,
      court,
      priority,
      status: WorkerStatus.IDLE,
      scraper: new UKCaseLawScraper(),
      createdAt: new Date(),
      lastActivity: new Date(),
      totalProcessed: 0,
      totalErrors: 0,
      averageProcessingTime: 0
    };

    this.workers.set(workerId, worker);
    
    this.logger.debug(`Created worker ${workerId} for ${court || 'any'} court with priority ${priority}`);
    
    if (this.config.onWorkerCreated) {
      this.config.onWorkerCreated(workerId);
    }

    this.emit('workerCreated', worker);
    return worker;
  }

  /**
   * Remove a worker
   */
  private async destroyWorker(workerId: string): Promise<void> {
    const worker = this.workers.get(workerId);
    if (!worker) return;

    if (worker.status === WorkerStatus.ACTIVE && worker.currentJob) {
      // Wait for current job to complete
      this.logger.info(`Waiting for worker ${workerId} to complete current job`);
      return;
    }

    this.workers.delete(workerId);
    
    this.logger.debug(`Destroyed worker ${workerId}`);
    
    if (this.config.onWorkerDestroyed) {
      this.config.onWorkerDestroyed(workerId);
    }

    this.emit('workerDestroyed', { workerId, metrics: this.calculateWorkerMetrics(worker) });
  }

  /**
   * Insert job in priority order
   */
  private insertJobByPriority(queuedJob: QueuedJob): void {
    let insertIndex = 0;
    
    // Find insertion point based on priority
    for (let i = 0; i < this.jobQueue.length; i++) {
      if (queuedJob.priority < this.jobQueue[i].priority) {
        insertIndex = i;
        break;
      }
      insertIndex = i + 1;
    }
    
    this.jobQueue.splice(insertIndex, 0, queuedJob);
  }

  /**
   * Main job processing loop
   */
  private async startJobProcessingLoop(): Promise<void> {
    const processLoop = async () => {
      while (this.isRunning) {
        if (!this.isPaused) {
          try {
            await this.processNextJobs();
          } catch (error) {
            this.logger.error(`Error in job processing loop: ${error}`);
          }
        }
        
        // Brief pause to prevent tight looping
        await this.delay(100);
      }
    };

    // Start the loop without waiting for it
    processLoop().catch(error => {
      this.logger.error(`Job processing loop crashed: ${error}`);
      this.emit('processingLoopError', error);
    });
  }

  /**
   * Process next available jobs
   */
  private async processNextJobs(): Promise<void> {
    if (this.isPaused || this.jobQueue.length === 0) {
      return;
    }

    const availableWorkers = Array.from(this.workers.values())
      .filter(worker => worker.status === WorkerStatus.IDLE);

    if (availableWorkers.length === 0) {
      return;
    }

    // Process jobs with available workers
    const jobsToProcess = Math.min(availableWorkers.length, this.jobQueue.length);
    
    for (let i = 0; i < jobsToProcess; i++) {
      const queuedJob = this.jobQueue.shift();
      const worker = this.findBestWorker(queuedJob?.court, queuedJob?.priority);
      
      if (queuedJob && worker) {
        await this.assignJobToWorker(worker, queuedJob.job);
      }
    }
  }

  /**
   * Find the best worker for a job
   */
  private findBestWorker(
    preferredCourt?: UKCourt, 
    priority?: JobPriority
  ): Worker | null {
    
    const idleWorkers = Array.from(this.workers.values())
      .filter(worker => worker.status === WorkerStatus.IDLE);

    if (idleWorkers.length === 0) return null;

    // First, try to find a worker specialized for this court
    if (preferredCourt) {
      const courtSpecificWorker = idleWorkers.find(worker => worker.court === preferredCourt);
      if (courtSpecificWorker) return courtSpecificWorker;
    }

    // Next, find a generic worker with appropriate priority
    const genericWorkers = idleWorkers.filter(worker => !worker.court);
    if (genericWorkers.length > 0) {
      // Sort by performance metrics
      return genericWorkers.sort((a, b) => {
        // Prefer workers with better performance
        const scoreA = this.calculateWorkerScore(a);
        const scoreB = this.calculateWorkerScore(b);
        return scoreB - scoreA;
      })[0];
    }

    // Finally, use any available worker
    return idleWorkers[0];
  }

  /**
   * Calculate worker performance score
   */
  private calculateWorkerScore(worker: Worker): number {
    const successRate = worker.totalProcessed > 0 ? 
      1 - (worker.totalErrors / worker.totalProcessed) : 1;
    const speedScore = worker.averageProcessingTime > 0 ? 
      1 / worker.averageProcessingTime : 1;
    
    return successRate * 0.7 + speedScore * 0.3;
  }

  /**
   * Assign a job to a worker
   */
  private async assignJobToWorker(worker: Worker, job: BatchJob): Promise<void> {
    worker.status = WorkerStatus.ACTIVE;
    worker.currentJob = job;
    worker.lastActivity = new Date();
    
    this.activeJobs.set(job.id, job);
    
    this.logger.debug(`Assigned job ${job.id} to worker ${worker.id}`);
    this.emit('jobAssigned', { workerId: worker.id, jobId: job.id });

    // Process job in background
    this.processJobInWorker(worker, job)
      .catch(error => {
        this.logger.error(`Worker ${worker.id} job processing failed: ${error}`);
        this.handleWorkerError(worker, job, error);
      });
  }

  /**
   * Process a job in a worker
   */
  private async processJobInWorker(worker: Worker, job: BatchJob): Promise<void> {
    const startTime = Date.now();
    
    try {
      job.startedAt = new Date();
      
      // Extract cases from job chunk
      const cases = await this.processJobChunk(worker, job);
      
      const endTime = Date.now();
      const processingTime = endTime - startTime;
      
      // Update worker metrics
      worker.totalProcessed++;
      worker.averageProcessingTime = 
        (worker.averageProcessingTime * (worker.totalProcessed - 1) + processingTime) / 
        worker.totalProcessed;
      
      // Update job status
      job.completedAt = new Date();
      job.data.cases = cases;
      
      // Calculate and emit progress
      const progress = this.calculateJobProgress(job, cases.length);
      if (this.config.onProgress) {
        this.config.onProgress(progress);
      }

      // Update pool metrics
      this.totalJobsProcessed++;
      this.totalProcessingTime += processingTime;

      this.logger.debug(`Worker ${worker.id} completed job ${job.id} in ${processingTime}ms`);
      this.emit('jobCompleted', { 
        workerId: worker.id, 
        jobId: job.id, 
        casesProcessed: cases.length,
        processingTime 
      });

    } catch (error) {
      worker.totalErrors++;
      job.failedAt = new Date();
      
      this.logger.error(`Worker ${worker.id} failed to process job ${job.id}: ${error}`);
      
      if (this.config.onError) {
        this.config.onError(error);
      }
      
      this.emit('jobFailed', { workerId: worker.id, jobId: job.id, error });
      
    } finally {
      // Reset worker state
      worker.status = WorkerStatus.IDLE;
      worker.currentJob = undefined;
      worker.lastActivity = new Date();
      
      this.activeJobs.delete(job.id);
      
      // Continue processing next jobs
      await this.processNextJobs();
    }
  }

  /**
   * Process a job chunk
   */
  private async processJobChunk(worker: Worker, job: BatchJob): Promise<UKCase[]> {
    const chunk = job.data.chunkInfo;
    const cases: UKCase[] = [];
    
    // Simulate processing multiple case URLs from the chunk
    // In real implementation, this would get actual URLs and scrape them
    const casesToProcess = chunk.chunkSize;
    
    for (let i = 0; i < casesToProcess; i++) {
      try {
        // Simulate case URL - in real implementation, get from chunk data
        const mockUrl = `https://caselaw.nationalarchives.gov.uk/mock-case-${i}`;
        
        const caseData = await worker.scraper.scrapeCase(mockUrl);
        if (caseData) {
          cases.push(caseData);
        }
        
        // Emit progress update every 10 cases
        if (i % 10 === 0) {
          const progress = this.calculateJobProgress(job, i);
          if (this.config.onProgress) {
            this.config.onProgress(progress);
          }
        }
        
      } catch (error) {
        this.logger.error(`Failed to process case ${i} in chunk: ${error}`);
      }
    }
    
    return cases;
  }

  /**
   * Calculate job progress
   */
  private calculateJobProgress(job: BatchJob, currentCases: number): ProgressUpdate {
    const total = job.data.chunkInfo.chunkSize;
    const current = currentCases;
    
    return {
      jobId: job.id,
      batchId: job.batchId,
      chunkId: job.chunkId,
      progress: {
        current,
        total,
        percentage: (current / total) * 100,
        stage: 'processing',
        message: `Processing chunk ${job.data.chunkInfo.chunkIndex + 1}/${job.data.chunkInfo.totalChunks}`,
        startTime: job.startedAt || job.createdAt,
        casesProcessed: current,
        errorsEncountered: 0
      },
      timestamp: new Date()
    };
  }

  /**
   * Handle worker error
   */
  private handleWorkerError(worker: Worker, job: BatchJob, error: any): void {
    worker.status = WorkerStatus.ERROR;
    worker.totalErrors++;

    this.logger.error(`Worker ${worker.id} encountered error: ${error}`);
    
    // Requeue job if retries available
    if (job.attempts < job.maxAttempts) {
      job.attempts++;
      const queuedJob: QueuedJob = {
        job,
        queuedAt: new Date(),
        priority: job.priority,
        court: job.court
      };
      this.insertJobByPriority(queuedJob);
      
      this.logger.info(`Requeued job ${job.id} (attempt ${job.attempts}/${job.maxAttempts})`);
    }

    // Reset worker after error
    setTimeout(() => {
      if (worker.status === WorkerStatus.ERROR) {
        worker.status = WorkerStatus.IDLE;
        worker.currentJob = undefined;
      }
    }, 5000); // 5 second error recovery
  }

  /**
   * Wait for all active jobs to complete
   */
  private async waitForActiveJobsToComplete(timeout = 30000): Promise<void> {
    const startTime = Date.now();
    
    while (this.activeJobs.size > 0 && Date.now() - startTime < timeout) {
      await this.delay(1000);
    }
    
    if (this.activeJobs.size > 0) {
      this.logger.warn(`${this.activeJobs.size} jobs still active after timeout`);
    }
  }

  /**
   * Calculate worker-specific metrics
   */
  private calculateWorkerMetrics(worker: Worker) {
    return {
      id: worker.id,
      court: worker.court,
      uptime: Date.now() - worker.createdAt.getTime(),
      totalProcessed: worker.totalProcessed,
      totalErrors: worker.totalErrors,
      averageProcessingTime: worker.averageProcessingTime,
      successRate: worker.totalProcessed > 0 ? 
        (worker.totalProcessed - worker.totalErrors) / worker.totalProcessed : 0
    };
  }

  /**
   * Get comprehensive pool metrics
   */
  getMetrics(): WorkerMetrics {
    const workers = Array.from(this.workers.values());
    const totalJobs = workers.reduce((sum, worker) => sum + worker.totalProcessed, 0);
    const avgJobTime = totalJobs > 0 ? this.totalProcessingTime / totalJobs : 0;
    const uptime = Date.now() - this.poolStartTime.getTime();
    const throughput = uptime > 0 ? (this.totalJobsProcessed / (uptime / 1000)) : 0;

    const courtsBeingProcessed = Array.from(
      new Set(
        workers
          .filter(w => w.status === WorkerStatus.ACTIVE && w.court)
          .map(w => w.court as UKCourt)
      )
    );

    return {
      totalWorkers: workers.length,
      activeWorkers: workers.filter(w => w.status === WorkerStatus.ACTIVE).length,
      idleWorkers: workers.filter(w => w.status === WorkerStatus.IDLE).length,
      pausedWorkers: workers.filter(w => w.status === WorkerStatus.PAUSED).length,
      errorWorkers: workers.filter(w => w.status === WorkerStatus.ERROR).length,
      totalJobsProcessed: this.totalJobsProcessed,
      averageJobTime: avgJobTime,
      throughputPerSecond: throughput,
      courtsBeingProcessed,
      workerUtilization: workers.length > 0 ? 
        workers.filter(w => w.status === WorkerStatus.ACTIVE).length / workers.length : 0
    };
  }

  /**
   * Scale worker pool dynamically
   */
  async scalePool(targetWorkerCount: number): Promise<void> {
    const currentWorkerCount = this.workers.size;
    
    if (targetWorkerCount > currentWorkerCount) {
      // Scale up
      const workersToAdd = targetWorkerCount - currentWorkerCount;
      for (let i = 0; i < workersToAdd; i++) {
        await this.createWorker(undefined, JobPriority.NORMAL);
      }
      this.logger.info(`Scaled up worker pool to ${targetWorkerCount} workers`);
      
    } else if (targetWorkerCount < currentWorkerCount) {
      // Scale down
      const workersToRemove = currentWorkerCount - targetWorkerCount;
      const idleWorkers = Array.from(this.workers.values())
        .filter(w => w.status === WorkerStatus.IDLE);
      
      const toRemove = Math.min(workersToRemove, idleWorkers.length);
      for (let i = 0; i < toRemove; i++) {
        await this.destroyWorker(idleWorkers[i].id);
      }
      
      this.logger.info(`Scaled down worker pool to ${this.workers.size} workers`);
    }
    
    this.emit('poolScaled', { 
      previousCount: currentWorkerCount, 
      newCount: this.workers.size,
      targetCount: targetWorkerCount 
    });
  }

  /**
   * Get detailed worker information
   */
  getWorkerDetails(): Worker[] {
    return Array.from(this.workers.values()).map(worker => ({ ...worker }));
  }

  /**
   * Get current queue status
   */
  getQueueStatus() {
    return {
      queuedJobs: this.jobQueue.length,
      activeJobs: this.activeJobs.size,
      priorityDistribution: this.jobQueue.reduce((acc, queuedJob) => {
        acc[queuedJob.priority] = (acc[queuedJob.priority] || 0) + 1;
        return acc;
      }, {} as { [key: number]: number }),
      courtDistribution: this.jobQueue.reduce((acc, queuedJob) => {
        acc[queuedJob.court] = (acc[queuedJob.court] || 0) + 1;
        return acc;
      }, {} as { [court: string]: number })
    };
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}