import { EventEmitter } from 'events';
import IORedis from 'ioredis';
import {
  ProgressUpdate,
  JobProgress,
  BatchCoordination,
  ChunkInfo,
  JobStatus,
  QueueEvent,
  QueueType,
  SystemHealth
} from './queue-types';
import { UKCourt } from '../scraper/types';
import { BatchManager } from './batch-manager';
import { QueueService } from './queue-service';
import { Logger } from '../utils/logger';

export interface ProgressMetrics {
  totalJobs: number;
  completedJobs: number;
  failedJobs: number;
  activeJobs: number;
  pendingJobs: number;
  throughput: number; // jobs per hour
  estimatedCompletion: Date | null;
  averageProcessingTime: number; // milliseconds
}

export interface CourtProgressSummary {
  court: UKCourt;
  batchId: string;
  totalCases: number;
  casesProcessed: number;
  casesInProgress: number;
  casesFailed: number;
  progressPercentage: number;
  estimatedCompletion: Date | null;
  chunks: ChunkProgressSummary[];
}

export interface ChunkProgressSummary {
  chunkId: string;
  chunkIndex: number;
  status: JobStatus;
  casesInChunk: number;
  casesProcessed: number;
  progressPercentage: number;
  currentStage: string;
  startTime?: Date;
  estimatedCompletion?: Date;
  processingTime?: number;
  errors: string[];
}

export interface RealTimeProgressSnapshot {
  timestamp: Date;
  systemHealth: SystemHealth;
  overallProgress: ProgressMetrics;
  courtProgress: CourtProgressSummary[];
  recentEvents: QueueEvent[];
  performanceMetrics: PerformanceMetrics;
}

export interface PerformanceMetrics {
  casesPerHour: number;
  averageChunkTime: number;
  errorRate: number;
  systemResourceUsage: {
    cpuUsage: number;
    memoryUsage: number;
    redisMemory: number;
    activeConnections: number;
  };
  bottlenecks: BottleneckAnalysis[];
}

export interface BottleneckAnalysis {
  stage: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  suggestions: string[];
  affectedCourts: UKCourt[];
}

export class ProgressTracker extends EventEmitter {
  private redis: IORedis;
  private queueService: QueueService;
  private batchManager: BatchManager;
  private progressCache: Map<string, JobProgress> = new Map();
  private eventHistory: QueueEvent[] = [];
  private performanceData: Map<string, number[]> = new Map();
  private updateInterval?: NodeJS.Timeout;
  private metricsInterval?: NodeJS.Timeout;

  constructor(redis: IORedis, queueService: QueueService, batchManager: BatchManager) {
    super();
    this.redis = redis;
    this.queueService = queueService;
    this.batchManager = batchManager;

    // Listen to queue and batch events
    this.setupEventListeners();
  }

  /**
   * Start real-time progress tracking
   */
  public async startTracking(updateIntervalMs = 5000, metricsIntervalMs = 30000): Promise<void> {
    logger.info('Starting real-time progress tracking');

    // Start periodic updates
    this.updateInterval = setInterval(async () => {
      try {
        await this.updateProgressSnapshot();
      } catch (error) {
        logger.error('Error updating progress snapshot:', error);
      }
    }, updateIntervalMs);

    // Start performance metrics collection
    this.metricsInterval = setInterval(async () => {
      try {
        await this.collectPerformanceMetrics();
      } catch (error) {
        logger.error('Error collecting performance metrics:', error);
      }
    }, metricsIntervalMs);

    // Initial snapshot
    await this.updateProgressSnapshot();

    this.emit('tracking:started');
  }

  /**
   * Stop progress tracking
   */
  public stopTracking(): void {
    if (this.updateInterval) {
      clearInterval(this.updateInterval);
      this.updateInterval = undefined;
    }

    if (this.metricsInterval) {
      clearInterval(this.metricsInterval);
      this.metricsInterval = undefined;
    }

    this.emit('tracking:stopped');
    logger.info('Progress tracking stopped');
  }

  /**
   * Get current real-time progress snapshot
   */
  public async getCurrentSnapshot(): Promise<RealTimeProgressSnapshot> {
    const systemHealth = await this.queueService.getSystemHealth();
    const overallProgress = await this.calculateOverallProgress();
    const courtProgress = await this.calculateCourtProgress();
    const performanceMetrics = await this.calculatePerformanceMetrics();

    return {
      timestamp: new Date(),
      systemHealth,
      overallProgress,
      courtProgress,
      recentEvents: this.getRecentEvents(50), // Last 50 events
      performanceMetrics,
    };
  }

  /**
   * Get progress for a specific batch
   */
  public getBatchProgress(batchId: string): CourtProgressSummary | null {
    const batch = this.batchManager.getBatch(batchId);
    if (!batch) {
      return null;
    }

    return this.calculateBatchProgress(batch);
  }

  /**
   * Get progress for a specific court
   */
  public getCourtProgress(court: UKCourt): CourtProgressSummary[] {
    const batches = this.batchManager.getBatchesByCourt(court);
    return batches.map(batch => this.calculateBatchProgress(batch));
  }

  /**
   * Get progress for a specific chunk
   */
  public getChunkProgress(chunkId: string): ChunkProgressSummary | null {
    const allBatches = this.batchManager.getAllBatches();
    
    for (const batch of allBatches) {
      const chunk = batch.chunks.find(c => c.chunkId === chunkId);
      if (chunk) {
        return this.calculateChunkProgress(chunk);
      }
    }

    return null;
  }

  /**
   * Update progress for a specific job
   */
  public async updateJobProgress(
    jobId: string,
    batchId: string,
    chunkId: string,
    progress: JobProgress
  ): Promise<void> {
    // Cache progress update
    this.progressCache.set(jobId, progress);

    // Store in Redis for persistence
    const progressKey = `progress:${jobId}`;
    await this.redis.setex(progressKey, 3600, JSON.stringify(progress)); // 1 hour TTL

    // Create progress update event
    const update: ProgressUpdate = {
      jobId,
      batchId,
      chunkId,
      progress,
      timestamp: new Date(),
    };

    // Emit progress update
    this.emit('progress:updated', update);

    // Store in event history
    this.addEvent({
      type: 'job_progress',
      data: update,
      timestamp: new Date(),
      jobId,
      batchId,
    });
  }

  /**
   * Get estimated completion time for overall processing
   */
  public async getEstimatedCompletion(): Promise<Date | null> {
    const overallProgress = await this.calculateOverallProgress();
    
    if (overallProgress.completedJobs === 0 || overallProgress.averageProcessingTime === 0) {
      return null;
    }

    const remainingJobs = overallProgress.totalJobs - overallProgress.completedJobs;
    const estimatedRemainingTime = remainingJobs * overallProgress.averageProcessingTime;
    
    return new Date(Date.now() + estimatedRemainingTime);
  }

  /**
   * Get throughput statistics
   */
  public getThroughputStats(): {
    current: number;
    average: number;
    peak: number;
    trend: 'increasing' | 'decreasing' | 'stable';
  } {
    const throughputData = this.performanceData.get('throughput') || [];
    
    if (throughputData.length === 0) {
      return { current: 0, average: 0, peak: 0, trend: 'stable' };
    }

    const current = throughputData[throughputData.length - 1] || 0;
    const average = throughputData.reduce((a, b) => a + b, 0) / throughputData.length;
    const peak = Math.max(...throughputData);
    
    // Calculate trend from last 5 data points
    const recentData = throughputData.slice(-5);
    const trend = this.calculateTrend(recentData);

    return { current, average, peak, trend };
  }

  /**
   * Get bottleneck analysis
   */
  public async analyzeBottlenecks(): Promise<BottleneckAnalysis[]> {
    const bottlenecks: BottleneckAnalysis[] = [];
    const systemHealth = await this.queueService.getSystemHealth();
    const performanceMetrics = await this.calculatePerformanceMetrics();

    // Analyze Redis performance
    if (systemHealth.redis.memory > 1000000000) { // 1GB
      bottlenecks.push({
        stage: 'Redis Memory',
        severity: 'high',
        description: 'Redis memory usage is high, which may slow down queue operations',
        suggestions: [
          'Increase Redis memory limit',
          'Clean up old completed jobs',
          'Optimize job data structure'
        ],
        affectedCourts: Object.values(UKCourt)
      });
    }

    // Analyze queue backlogs
    for (const queueStats of systemHealth.queues) {
      const backlogRatio = queueStats.waiting / (queueStats.active + 1);
      if (backlogRatio > 10) {
        bottlenecks.push({
          stage: `${queueStats.queueName} Queue`,
          severity: backlogRatio > 50 ? 'critical' : 'high',
          description: `High backlog in ${queueStats.queueName} queue (${queueStats.waiting} waiting jobs)`,
          suggestions: [
            'Increase worker concurrency',
            'Optimize job processing time',
            'Add more worker instances'
          ],
          affectedCourts: this.getAffectedCourtsForQueue(queueStats.queueName)
        });
      }
    }

    // Analyze error rates
    if (performanceMetrics.errorRate > 0.1) { // > 10% error rate
      bottlenecks.push({
        stage: 'Error Handling',
        severity: performanceMetrics.errorRate > 0.2 ? 'critical' : 'medium',
        description: `High error rate: ${(performanceMetrics.errorRate * 100).toFixed(1)}%`,
        suggestions: [
          'Review error logs for common issues',
          'Implement better retry mechanisms',
          'Check source data quality'
        ],
        affectedCourts: Object.values(UKCourt)
      });
    }

    return bottlenecks;
  }

  /**
   * Export progress data for external analysis
   */
  public async exportProgressData(format: 'json' | 'csv' = 'json'): Promise<string> {
    const snapshot = await this.getCurrentSnapshot();
    
    if (format === 'json') {
      return JSON.stringify(snapshot, null, 2);
    }
    
    // Convert to CSV format
    const csvData = this.convertToCSV(snapshot);
    return csvData;
  }

  // Private methods

  /**
   * Setup event listeners for progress tracking
   */
  private setupEventListeners(): void {
    // Listen to queue service events
    this.queueService.on('queue:event', (event: QueueEvent) => {
      this.handleQueueEvent(event);
    });

    // Listen to batch manager events
    this.batchManager.on('batch:created', (data) => {
      this.addEvent({
        type: 'batch_created',
        data,
        timestamp: new Date(),
        batchId: data.batchId,
      });
    });

    this.batchManager.on('batch:completed', (data) => {
      this.addEvent({
        type: 'batch_completed',
        data,
        timestamp: new Date(),
        batchId: data.batchId,
      });
    });

    this.batchManager.on('batch:chunks_retried', (data) => {
      this.addEvent({
        type: 'chunks_retried',
        data,
        timestamp: new Date(),
        batchId: data.batchId,
      });
    });
  }

  /**
   * Handle queue events for progress tracking
   */
  private handleQueueEvent(event: QueueEvent): void {
    this.addEvent(event);

    // Update performance data based on event type
    switch (event.type) {
      case 'job_completed':
        this.recordJobCompletion(event);
        break;
      case 'job_failed':
        this.recordJobFailure(event);
        break;
      case 'job_started':
        this.recordJobStart(event);
        break;
    }
  }

  /**
   * Add event to history with size limit
   */
  private addEvent(event: QueueEvent): void {
    this.eventHistory.push(event);
    
    // Keep only last 1000 events
    if (this.eventHistory.length > 1000) {
      this.eventHistory = this.eventHistory.slice(-1000);
    }

    // Emit real-time event
    this.emit('event', event);
  }

  /**
   * Update progress snapshot
   */
  private async updateProgressSnapshot(): Promise<void> {
    try {
      const snapshot = await this.getCurrentSnapshot();
      
      // Store snapshot in Redis
      await this.redis.setex(
        'progress:snapshot',
        60, // 1 minute TTL
        JSON.stringify(snapshot)
      );

      // Emit snapshot update
      this.emit('snapshot:updated', snapshot);
      
    } catch (error) {
      logger.error('Failed to update progress snapshot:', error);
    }
  }

  /**
   * Calculate overall progress across all batches
   */
  private async calculateOverallProgress(): Promise<ProgressMetrics> {
    const batches = this.batchManager.getAllBatches();
    const batchStats = this.batchManager.getBatchStatistics();
    
    let totalJobs = 0;
    let completedJobs = 0;
    let failedJobs = 0;
    let activeJobs = 0;
    let pendingJobs = 0;
    let totalProcessingTime = 0;
    let completedJobsWithTime = 0;

    for (const batch of batches) {
      totalJobs += batch.chunksCreated;
      completedJobs += batch.chunksCompleted;
      failedJobs += batch.chunksFailed;
      
      for (const chunk of batch.chunks) {
        switch (chunk.status) {
          case JobStatus.ACTIVE:
            activeJobs++;
            break;
          case JobStatus.PENDING:
            pendingJobs++;
            break;
        }

        // Calculate processing time for completed chunks
        if (chunk.status === JobStatus.COMPLETED && chunk.completedAt) {
          const processingTime = chunk.completedAt.getTime() - chunk.createdAt.getTime();
          totalProcessingTime += processingTime;
          completedJobsWithTime++;
        }
      }
    }

    const averageProcessingTime = completedJobsWithTime > 0 
      ? totalProcessingTime / completedJobsWithTime 
      : 0;

    // Calculate throughput (jobs per hour)
    const throughputData = this.performanceData.get('throughput') || [0];
    const throughput = throughputData[throughputData.length - 1] || 0;

    // Calculate estimated completion
    let estimatedCompletion: Date | null = null;
    if (completedJobs > 0 && averageProcessingTime > 0) {
      const remainingJobs = totalJobs - completedJobs;
      const estimatedRemainingTime = remainingJobs * averageProcessingTime;
      estimatedCompletion = new Date(Date.now() + estimatedRemainingTime);
    }

    return {
      totalJobs,
      completedJobs,
      failedJobs,
      activeJobs,
      pendingJobs,
      throughput,
      estimatedCompletion,
      averageProcessingTime,
    };
  }

  /**
   * Calculate progress for all courts
   */
  private async calculateCourtProgress(): Promise<CourtProgressSummary[]> {
    const batches = this.batchManager.getAllBatches();
    const courtProgressMap: Map<UKCourt, CourtProgressSummary[]> = new Map();

    // Group batches by court
    for (const batch of batches) {
      const existing = courtProgressMap.get(batch.court) || [];
      existing.push(this.calculateBatchProgress(batch));
      courtProgressMap.set(batch.court, existing);
    }

    // Flatten results
    const result: CourtProgressSummary[] = [];
    for (const courtBatches of courtProgressMap.values()) {
      result.push(...courtBatches);
    }

    return result;
  }

  /**
   * Calculate progress for a specific batch
   */
  private calculateBatchProgress(batch: BatchCoordination): CourtProgressSummary {
    const casesProcessed = batch.chunks
      .filter(chunk => chunk.status === JobStatus.COMPLETED)
      .reduce((sum, chunk) => sum + chunk.caseCount, 0);

    const casesInProgress = batch.chunks
      .filter(chunk => chunk.status === JobStatus.ACTIVE)
      .reduce((sum, chunk) => sum + chunk.caseCount, 0);

    const casesFailed = batch.chunks
      .filter(chunk => chunk.status === JobStatus.FAILED)
      .reduce((sum, chunk) => sum + chunk.caseCount, 0);

    const progressPercentage = batch.totalCases > 0 
      ? (casesProcessed / batch.totalCases) * 100 
      : 0;

    const chunks = batch.chunks.map(chunk => this.calculateChunkProgress(chunk));

    return {
      court: batch.court,
      batchId: batch.batchId,
      totalCases: batch.totalCases,
      casesProcessed,
      casesInProgress,
      casesFailed,
      progressPercentage,
      estimatedCompletion: batch.estimatedCompletion || null,
      chunks,
    };
  }

  /**
   * Calculate progress for a specific chunk
   */
  private calculateChunkProgress(chunk: ChunkInfo): ChunkProgressSummary {
    let casesProcessed = 0;
    let progressPercentage = 0;
    let currentStage = 'Pending';

    switch (chunk.status) {
      case JobStatus.COMPLETED:
        casesProcessed = chunk.caseCount;
        progressPercentage = 100;
        currentStage = 'Completed';
        break;
      case JobStatus.ACTIVE:
        // Try to get detailed progress from cache
        const jobProgress = this.getJobProgressFromCache(chunk);
        if (jobProgress) {
          casesProcessed = jobProgress.current;
          progressPercentage = jobProgress.percentage;
          currentStage = jobProgress.stage;
        } else {
          progressPercentage = 50; // Assume halfway if no detailed progress
          currentStage = 'Processing';
        }
        break;
      case JobStatus.FAILED:
        currentStage = 'Failed';
        break;
      case JobStatus.PENDING:
        currentStage = 'Queued';
        break;
    }

    let processingTime: number | undefined;
    if (chunk.completedAt) {
      processingTime = chunk.completedAt.getTime() - chunk.createdAt.getTime();
    }

    return {
      chunkId: chunk.chunkId,
      chunkIndex: chunk.chunkIndex,
      status: chunk.status,
      casesInChunk: chunk.caseCount,
      casesProcessed,
      progressPercentage,
      currentStage,
      startTime: chunk.createdAt,
      estimatedCompletion: chunk.completedAt,
      processingTime,
      errors: this.getChunkErrors(chunk.chunkId),
    };
  }

  /**
   * Get job progress from cache
   */
  private getJobProgressFromCache(chunk: ChunkInfo): JobProgress | null {
    const jobIds = [chunk.scrapingJob, chunk.aiProcessingJob, chunk.importJob].filter(Boolean);
    
    for (const jobId of jobIds) {
      if (jobId) {
        const progress = this.progressCache.get(jobId);
        if (progress) {
          return progress;
        }
      }
    }

    return null;
  }

  /**
   * Get errors for a specific chunk
   */
  private getChunkErrors(chunkId: string): string[] {
    return this.eventHistory
      .filter(event => 
        event.type === 'job_failed' && 
        event.data?.chunkId === chunkId
      )
      .map(event => event.data?.error || 'Unknown error');
  }

  /**
   * Collect performance metrics
   */
  private async collectPerformanceMetrics(): Promise<void> {
    const now = Date.now();
    const overallProgress = await this.calculateOverallProgress();
    
    // Record throughput
    this.recordMetric('throughput', overallProgress.throughput);
    
    // Record completion rate
    const completionRate = overallProgress.totalJobs > 0 
      ? overallProgress.completedJobs / overallProgress.totalJobs 
      : 0;
    this.recordMetric('completion_rate', completionRate);
    
    // Record error rate
    const errorRate = overallProgress.totalJobs > 0
      ? overallProgress.failedJobs / overallProgress.totalJobs
      : 0;
    this.recordMetric('error_rate', errorRate);
  }

  /**
   * Record a performance metric
   */
  private recordMetric(name: string, value: number): void {
    const data = this.performanceData.get(name) || [];
    data.push(value);
    
    // Keep only last 100 data points
    if (data.length > 100) {
      data.splice(0, data.length - 100);
    }
    
    this.performanceData.set(name, data);
  }

  /**
   * Calculate performance metrics
   */
  private async calculatePerformanceMetrics(): Promise<PerformanceMetrics> {
    const throughputData = this.performanceData.get('throughput') || [0];
    const errorRateData = this.performanceData.get('error_rate') || [0];
    
    const casesPerHour = throughputData[throughputData.length - 1] || 0;
    const errorRate = errorRateData[errorRateData.length - 1] || 0;

    // Get system resource usage (mock implementation)
    const systemResourceUsage = {
      cpuUsage: Math.random() * 100,
      memoryUsage: Math.random() * 100,
      redisMemory: 0, // Would be populated from Redis info
      activeConnections: 0,
    };

    const bottlenecks = await this.analyzeBottlenecks();

    return {
      casesPerHour,
      averageChunkTime: 0, // Would be calculated from chunk processing times
      errorRate,
      systemResourceUsage,
      bottlenecks,
    };
  }

  /**
   * Get recent events
   */
  private getRecentEvents(limit: number): QueueEvent[] {
    return this.eventHistory.slice(-limit);
  }

  /**
   * Calculate trend from data points
   */
  private calculateTrend(data: number[]): 'increasing' | 'decreasing' | 'stable' {
    if (data.length < 2) return 'stable';
    
    const first = data[0];
    const last = data[data.length - 1];
    const diff = last - first;
    const threshold = first * 0.1; // 10% threshold
    
    if (diff > threshold) return 'increasing';
    if (diff < -threshold) return 'decreasing';
    return 'stable';
  }

  /**
   * Get affected courts for a queue
   */
  private getAffectedCourtsForQueue(queueName: string): UKCourt[] {
    // This would need to be implemented based on actual queue-court mapping
    return Object.values(UKCourt);
  }

  /**
   * Record job completion
   */
  private recordJobCompletion(event: QueueEvent): void {
    this.recordMetric('job_completions', 1);
  }

  /**
   * Record job failure
   */
  private recordJobFailure(event: QueueEvent): void {
    this.recordMetric('job_failures', 1);
  }

  /**
   * Record job start
   */
  private recordJobStart(event: QueueEvent): void {
    this.recordMetric('job_starts', 1);
  }

  /**
   * Convert snapshot to CSV format
   */
  private convertToCSV(snapshot: RealTimeProgressSnapshot): string {
    // Implementation for CSV conversion
    const headers = ['Timestamp', 'Court', 'BatchId', 'TotalCases', 'ProcessedCases', 'ProgressPercentage'];
    const rows = [headers.join(',')];
    
    for (const court of snapshot.courtProgress) {
      const row = [
        snapshot.timestamp.toISOString(),
        court.court,
        court.batchId,
        court.totalCases.toString(),
        court.casesProcessed.toString(),
        court.progressPercentage.toFixed(2)
      ];
      rows.push(row.join(','));
    }
    
    return rows.join('\n');
  }
}