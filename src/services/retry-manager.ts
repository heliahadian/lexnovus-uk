import { EventEmitter } from 'events';
import IORedis from 'ioredis';
import {
  RetryPolicy,
  BackoffStrategy,
  EscalationRule,
  CircuitBreakerConfig,
  BatchJob,
  JobStatus,
  QueueType,
  JobPriority
} from './queue-types';
import { UKCourt } from '../scraper/types';
import { QueueService } from './queue-service';
import { Logger } from '../utils/logger';

export interface RetryManagerConfig {
  redis: {
    host: string;
    port: number;
    db?: number;
  };
  defaultRetryPolicy: RetryPolicy;
  circuitBreakerConfigs: Map<QueueType, CircuitBreakerConfig>;
  deadLetterQueueConfig: {
    enabled: boolean;
    maxRetries: number;
    retentionDays: number;
  };
}

export interface CircuitBreakerState {
  state: 'closed' | 'open' | 'half-open';
  failureCount: number;
  lastFailureTime?: Date;
  lastSuccessTime?: Date;
  nextAttemptTime?: Date;
  totalRequests: number;
  successRequests: number;
}

export interface RetryAttempt {
  jobId: string;
  attemptNumber: number;
  timestamp: Date;
  queueType: QueueType;
  error: string;
  nextRetryTime?: Date;
  escalated: boolean;
  deadLetter: boolean;
}

export interface DeadLetterJob {
  originalJob: BatchJob;
  failureReason: string;
  retryAttempts: RetryAttempt[];
  addedToDeadLetterAt: Date;
  recoveryStrategy?: 'manual' | 'automated' | 'escalated';
  priority: JobPriority;
  court: UKCourt;
}

export interface FailurePattern {
  pattern: string;
  count: number;
  lastOccurrence: Date;
  affectedQueues: QueueType[];
  affectedCourts: UKCourt[];
  severity: 'low' | 'medium' | 'high' | 'critical';
  suggestedActions: string[];
}

export class RetryManager extends EventEmitter {
  private redis: IORedis;
  private queueService: QueueService;
  private config: RetryManagerConfig;
  private circuitBreakers: Map<string, CircuitBreakerState> = new Map();
  private retryAttempts: Map<string, RetryAttempt[]> = new Map();
  private deadLetterJobs: Map<string, DeadLetterJob> = new Map();
  private failurePatterns: Map<string, FailurePattern> = new Map();
  private monitoringInterval?: NodeJS.Timeout;

  constructor(queueService: QueueService, config: RetryManagerConfig) {
    super();
    this.queueService = queueService;
    this.config = config;
    this.redis = new IORedis({
      host: config.redis.host,
      port: config.redis.port,
      db: config.redis.db || 0,
    });

    this.setupEventListeners();
  }

  /**
   * Initialize retry manager and circuit breakers
   */
  public async initialize(): Promise<void> {
    logger.info('Initializing retry manager with circuit breakers');

    // Initialize circuit breakers for each queue type
    for (const [queueType, config] of this.config.circuitBreakerConfigs) {
      const circuitBreakerKey = this.getCircuitBreakerKey(queueType);
      await this.initializeCircuitBreaker(circuitBreakerKey, config);
    }

    // Load persisted retry attempts and dead letter jobs
    await this.loadPersistedData();

    // Start monitoring
    this.startMonitoring();

    logger.info('Retry manager initialized successfully');
  }

  /**
   * Handle job failure and determine retry strategy
   */
  public async handleJobFailure(
    jobId: string,
    queueType: QueueType,
    error: Error,
    jobData: any
  ): Promise<{
    shouldRetry: boolean;
    delay: number;
    escalate: boolean;
    deadLetter: boolean;
    nextRetryTime?: Date;
  }> {
    const circuitBreakerKey = this.getCircuitBreakerKey(queueType);
    const circuit = await this.getCircuitBreakerState(circuitBreakerKey);

    // Check if circuit is open
    if (circuit.state === 'open') {
      logger.warn(`Circuit breaker open for ${queueType}, job ${jobId} sent to dead letter queue`);
      await this.sendToDeadLetterQueue(jobId, jobData, queueType, 'Circuit breaker open');
      return { shouldRetry: false, delay: 0, escalate: false, deadLetter: true };
    }

    // Record failure
    await this.recordFailure(circuitBreakerKey, error);

    // Get retry attempts for this job
    const attempts = this.retryAttempts.get(jobId) || [];
    const attemptNumber = attempts.length + 1;

    // Create retry attempt record
    const retryAttempt: RetryAttempt = {
      jobId,
      attemptNumber,
      timestamp: new Date(),
      queueType,
      error: error instanceof Error ? error.message : String(error),
      escalated: false,
      deadLetter: false,
    };

    // Determine retry policy (job-specific or default)
    const retryPolicy = this.getRetryPolicy(jobData, queueType);

    // Check if we've exceeded max attempts
    if (attemptNumber > retryPolicy.maxAttempts) {
      logger.warn(`Job ${jobId} exceeded max retry attempts (${retryPolicy.maxAttempts})`);
      
      // Check escalation rules
      const escalationResult = await this.checkEscalationRules(jobId, retryPolicy, attempts, error);
      
      if (escalationResult.escalate) {
        retryAttempt.escalated = true;
        await this.escalateJob(jobId, jobData, queueType, escalationResult.action);
        
        // Store retry attempt
        attempts.push(retryAttempt);
        this.retryAttempts.set(jobId, attempts);
        await this.persistRetryAttempts(jobId, attempts);
        
        return { shouldRetry: false, delay: 0, escalate: true, deadLetter: false };
      } else {
        // Send to dead letter queue
        retryAttempt.deadLetter = true;
        await this.sendToDeadLetterQueue(jobId, jobData, queueType, 'Max retry attempts exceeded');
        
        // Store retry attempt
        attempts.push(retryAttempt);
        this.retryAttempts.set(jobId, attempts);
        await this.persistRetryAttempts(jobId, attempts);
        
        return { shouldRetry: false, delay: 0, escalate: false, deadLetter: true };
      }
    }

    // Calculate retry delay
    const delay = this.calculateRetryDelay(retryPolicy.backoffStrategy, attemptNumber);
    const nextRetryTime = new Date(Date.now() + delay);
    retryAttempt.nextRetryTime = nextRetryTime;

    // Store retry attempt
    attempts.push(retryAttempt);
    this.retryAttempts.set(jobId, attempts);
    await this.persistRetryAttempts(jobId, attempts);

    // Analyze failure patterns
    await this.analyzeFailurePattern(error, queueType, jobData);

    logger.info(`Job ${jobId} will be retried in ${delay}ms (attempt ${attemptNumber}/${retryPolicy.maxAttempts})`);

    this.emit('job:retry_scheduled', {
      jobId,
      attemptNumber,
      delay,
      nextRetryTime,
      queueType,
      error: error instanceof Error ? error.message : String(error),
    });

    return { shouldRetry: true, delay, escalate: false, deadLetter: false, nextRetryTime };
  }

  /**
   * Handle successful job completion
   */
  public async handleJobSuccess(jobId: string, queueType: QueueType): Promise<void> {
    const circuitBreakerKey = this.getCircuitBreakerKey(queueType);
    await this.recordSuccess(circuitBreakerKey);

    // Clean up retry attempts for this job
    this.retryAttempts.delete(jobId);
    await this.redis.del(`retry_attempts:${jobId}`);

    this.emit('job:success', { jobId, queueType });
  }

  /**
   * Get circuit breaker state for a queue
   */
  public async getCircuitBreakerState(queueType: QueueType): Promise<CircuitBreakerState> {
    const key = this.getCircuitBreakerKey(queueType);
    return await this.getCircuitBreakerState(key);
  }

  /**
   * Manually open circuit breaker
   */
  public async openCircuitBreaker(queueType: QueueType, reason: string): Promise<void> {
    const key = this.getCircuitBreakerKey(queueType);
    const circuit = await this.getCircuitBreakerState(key);
    
    circuit.state = 'open';
    circuit.lastFailureTime = new Date();
    circuit.nextAttemptTime = new Date(Date.now() + this.getCircuitBreakerConfig(queueType).recoveryTimeout);

    await this.persistCircuitBreakerState(key, circuit);

    logger.warn(`Circuit breaker manually opened for ${queueType}: ${reason}`);
    this.emit('circuit_breaker:opened', { queueType, reason, manual: true });
  }

  /**
   * Manually close circuit breaker
   */
  public async closeCircuitBreaker(queueType: QueueType, reason: string): Promise<void> {
    const key = this.getCircuitBreakerKey(queueType);
    const circuit = await this.getCircuitBreakerState(key);
    
    circuit.state = 'closed';
    circuit.failureCount = 0;
    circuit.lastSuccessTime = new Date();

    await this.persistCircuitBreakerState(key, circuit);

    logger.info(`Circuit breaker manually closed for ${queueType}: ${reason}`);
    this.emit('circuit_breaker:closed', { queueType, reason, manual: true });
  }

  /**
   * Get all dead letter jobs
   */
  public getDeadLetterJobs(): DeadLetterJob[] {
    return Array.from(this.deadLetterJobs.values());
  }

  /**
   * Get dead letter jobs by court
   */
  public getDeadLetterJobsByCourt(court: UKCourt): DeadLetterJob[] {
    return Array.from(this.deadLetterJobs.values()).filter(job => job.court === court);
  }

  /**
   * Recover job from dead letter queue
   */
  public async recoverDeadLetterJob(jobId: string, strategy: 'retry' | 'escalate' | 'manual'): Promise<boolean> {
    const deadLetterJob = this.deadLetterJobs.get(jobId);
    
    if (!deadLetterJob) {
      logger.error(`Dead letter job ${jobId} not found`);
      return false;
    }

    try {
      switch (strategy) {
        case 'retry':
          // Reset retry attempts and re-queue
          this.retryAttempts.delete(jobId);
          await this.redis.del(`retry_attempts:${jobId}`);
          
          // Re-queue the job with higher priority
          await this.queueService.addBatchJob(
            deadLetterJob.originalJob.type,
            deadLetterJob.originalJob.data,
            {
              priority: JobPriority.CRITICAL, // Boost priority for recovered jobs
              jobId: `recovered_${jobId}`,
            }
          );
          break;

        case 'escalate':
          // Escalate to manual review queue
          await this.escalateJob(
            jobId,
            deadLetterJob.originalJob.data,
            deadLetterJob.originalJob.type,
            'manual_review'
          );
          break;

        case 'manual':
          // Manual processing - just mark as recovered
          deadLetterJob.recoveryStrategy = 'manual';
          break;
      }

      // Remove from dead letter queue
      this.deadLetterJobs.delete(jobId);
      await this.redis.del(`dead_letter:${jobId}`);

      logger.info(`Recovered dead letter job ${jobId} using strategy: ${strategy}`);
      this.emit('dead_letter:recovered', { jobId, strategy });

      return true;

    } catch (error) {
      logger.error(`Failed to recover dead letter job ${jobId}:`, error);
      return false;
    }
  }

  /**
   * Get failure patterns analysis
   */
  public getFailurePatterns(): FailurePattern[] {
    return Array.from(this.failurePatterns.values()).sort((a, b) => b.count - a.count);
  }

  /**
   * Get retry statistics
   */
  public getRetryStatistics(): {
    totalRetryAttempts: number;
    successfulRetries: number;
    failedRetries: number;
    averageRetryCount: number;
    mostRetriedQueue: QueueType | null;
    deadLetterJobsCount: number;
    circuitBreakerTrips: number;
  } {
    const allAttempts = Array.from(this.retryAttempts.values()).flat();
    const deadLetterCount = this.deadLetterJobs.size;
    
    // Calculate successful retries (jobs that eventually succeeded)
    const successfulRetries = Array.from(this.retryAttempts.keys()).length - deadLetterCount;
    
    // Count queue-wise retry attempts
    const queueRetryCount = new Map<QueueType, number>();
    allAttempts.forEach(attempt => {
      queueRetryCount.set(attempt.queueType, (queueRetryCount.get(attempt.queueType) || 0) + 1);
    });
    
    const mostRetriedQueue = queueRetryCount.size > 0 
      ? Array.from(queueRetryCount.entries()).sort(([,a], [,b]) => b - a)[0][0]
      : null;

    const averageRetryCount = this.retryAttempts.size > 0
      ? allAttempts.length / this.retryAttempts.size
      : 0;

    return {
      totalRetryAttempts: allAttempts.length,
      successfulRetries,
      failedRetries: deadLetterCount,
      averageRetryCount,
      mostRetriedQueue,
      deadLetterJobsCount: deadLetterCount,
      circuitBreakerTrips: this.countCircuitBreakerTrips(),
    };
  }

  /**
   * Clean up old retry data
   */
  public async cleanup(): Promise<void> {
    const cutoffTime = Date.now() - (7 * 24 * 60 * 60 * 1000); // 7 days ago

    // Clean up old retry attempts
    const toDelete: string[] = [];
    for (const [jobId, attempts] of this.retryAttempts.entries()) {
      const lastAttempt = attempts[attempts.length - 1];
      if (lastAttempt && lastAttempt.timestamp.getTime() < cutoffTime) {
        toDelete.push(jobId);
      }
    }

    for (const jobId of toDelete) {
      this.retryAttempts.delete(jobId);
      await this.redis.del(`retry_attempts:${jobId}`);
    }

    // Clean up old dead letter jobs based on retention policy
    const retentionCutoff = Date.now() - (this.config.deadLetterQueueConfig.retentionDays * 24 * 60 * 60 * 1000);
    
    const deadLetterToDelete: string[] = [];
    for (const [jobId, deadLetterJob] of this.deadLetterJobs.entries()) {
      if (deadLetterJob.addedToDeadLetterAt.getTime() < retentionCutoff) {
        deadLetterToDelete.push(jobId);
      }
    }

    for (const jobId of deadLetterToDelete) {
      this.deadLetterJobs.delete(jobId);
      await this.redis.del(`dead_letter:${jobId}`);
    }

    logger.info(`Cleaned up ${toDelete.length} old retry attempts and ${deadLetterToDelete.length} old dead letter jobs`);
  }

  /**
   * Shutdown retry manager
   */
  public async shutdown(): Promise<void> {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
    }

    // Persist all current data
    await this.persistAllData();
    
    await this.redis.quit();
    logger.info('Retry manager shutdown completed');
  }

  // Private methods

  private setupEventListeners(): void {
    this.queueService.on('queue:event', (event) => {
      this.handleQueueEvent(event);
    });
  }

  private async handleQueueEvent(event: any): Promise<void> {
    const { type, data } = event;

    switch (type) {
      case 'job_failed':
        // This will be handled by QueueService calling handleJobFailure
        break;
      
      case 'job_completed':
        if (data.jobId) {
          await this.handleJobSuccess(data.jobId, data.queueType);
        }
        break;
    }
  }

  private getCircuitBreakerKey(queueType: QueueType): string {
    return `circuit_breaker:${queueType}`;
  }

  private async initializeCircuitBreaker(key: string, config: CircuitBreakerConfig): Promise<void> {
    const existingState = await this.loadCircuitBreakerState(key);
    
    if (!existingState) {
      const initialState: CircuitBreakerState = {
        state: 'closed',
        failureCount: 0,
        totalRequests: 0,
        successRequests: 0,
      };
      
      await this.persistCircuitBreakerState(key, initialState);
      this.circuitBreakers.set(key, initialState);
    } else {
      this.circuitBreakers.set(key, existingState);
    }
  }

  private async getCircuitBreakerState(key: string): Promise<CircuitBreakerState> {
    let state = this.circuitBreakers.get(key);
    
    if (!state) {
      state = await this.loadCircuitBreakerState(key);
      if (state) {
        this.circuitBreakers.set(key, state);
      } else {
        // Create default state
        state = {
          state: 'closed',
          failureCount: 0,
          totalRequests: 0,
          successRequests: 0,
        };
        this.circuitBreakers.set(key, state);
        await this.persistCircuitBreakerState(key, state);
      }
    }
    
    return state;
  }

  private async recordFailure(circuitBreakerKey: string, error: Error): Promise<void> {
    const queueType = circuitBreakerKey.split(':')[1] as QueueType;
    const config = this.getCircuitBreakerConfig(queueType);
    const circuit = await this.getCircuitBreakerState(circuitBreakerKey);

    circuit.failureCount++;
    circuit.totalRequests++;
    circuit.lastFailureTime = new Date();

    // Check if we should open the circuit
    if (circuit.state === 'closed' && circuit.failureCount >= config.failureThreshold) {
      circuit.state = 'open';
      circuit.nextAttemptTime = new Date(Date.now() + config.recoveryTimeout);
      
      logger.warn(`Circuit breaker opened for ${queueType} after ${circuit.failureCount} failures`);
      this.emit('circuit_breaker:opened', { queueType, failureCount: circuit.failureCount });
    }

    await this.persistCircuitBreakerState(circuitBreakerKey, circuit);
  }

  private async recordSuccess(circuitBreakerKey: string): Promise<void> {
    const queueType = circuitBreakerKey.split(':')[1] as QueueType;
    const config = this.getCircuitBreakerConfig(queueType);
    const circuit = await this.getCircuitBreakerState(circuitBreakerKey);

    circuit.successRequests++;
    circuit.totalRequests++;
    circuit.lastSuccessTime = new Date();

    // Handle half-open to closed transition
    if (circuit.state === 'half-open') {
      circuit.state = 'closed';
      circuit.failureCount = 0;
      
      logger.info(`Circuit breaker closed for ${queueType} after successful test`);
      this.emit('circuit_breaker:closed', { queueType });
    }
    
    // Reset failure count on successful requests when closed
    else if (circuit.state === 'closed') {
      circuit.failureCount = Math.max(0, circuit.failureCount - 1);
    }

    await this.persistCircuitBreakerState(circuitBreakerKey, circuit);
  }

  private getCircuitBreakerConfig(queueType: QueueType): CircuitBreakerConfig {
    return this.config.circuitBreakerConfigs.get(queueType) || {
      enabled: true,
      failureThreshold: 5,
      recoveryTimeout: 60000,
      monitoringWindow: 300000,
      halfOpenMaxCalls: 3,
    };
  }

  private getRetryPolicy(jobData: any, queueType: QueueType): RetryPolicy {
    // Could be customized based on job data or queue type
    return this.config.defaultRetryPolicy;
  }

  private calculateRetryDelay(strategy: BackoffStrategy, attemptNumber: number): number {
    switch (strategy.type) {
      case 'exponential':
        const exponentialDelay = strategy.delay * Math.pow(strategy.backoffExponent || 2, attemptNumber - 1);
        return Math.min(exponentialDelay, strategy.maxDelay || 300000); // Max 5 minutes
      
      case 'fixed':
        return strategy.delay;
      
      default:
        return 1000; // 1 second default
    }
  }

  private async checkEscalationRules(
    jobId: string,
    retryPolicy: RetryPolicy,
    attempts: RetryAttempt[],
    error: Error
  ): Promise<{ escalate: boolean; action: string }> {
    if (!retryPolicy.escalationRules) {
      return { escalate: false, action: '' };
    }

    for (const rule of retryPolicy.escalationRules) {
      switch (rule.condition) {
        case 'max_retries':
          if (attempts.length >= (rule.threshold as number)) {
            return { escalate: true, action: rule.action };
          }
          break;
        
        case 'error_type':
          if (error instanceof Error ? error.message : String(error).includes(rule.threshold as string)) {
            return { escalate: true, action: rule.action };
          }
          break;
        
        case 'timeout':
          const totalTime = attempts.length > 0 
            ? Date.now() - attempts[0].timestamp.getTime() 
            : 0;
          if (totalTime >= (rule.threshold as number)) {
            return { escalate: true, action: rule.action };
          }
          break;
      }
    }

    return { escalate: false, action: '' };
  }

  private async escalateJob(jobId: string, jobData: any, queueType: QueueType, action: string): Promise<void> {
    switch (action) {
      case 'priority_boost':
        // Re-queue with higher priority
        await this.queueService.addBatchJob(queueType, jobData, {
          priority: JobPriority.CRITICAL,
          jobId: `escalated_${jobId}`,
        });
        break;
      
      case 'alternative_queue':
        // Move to a different queue (if applicable)
        await this.queueService.addBatchJob(QueueType.PRIORITY_PROCESSING, jobData, {
          priority: JobPriority.HIGH,
          jobId: `alt_queue_${jobId}`,
        });
        break;
      
      case 'manual_review':
      default:
        // Log for manual intervention
        logger.warn(`Job ${jobId} escalated to manual review: ${action}`);
        this.emit('job:escalated', { jobId, action, queueType });
        break;
    }
  }

  private async sendToDeadLetterQueue(
    jobId: string,
    jobData: any,
    queueType: QueueType,
    reason: string
  ): Promise<void> {
    const attempts = this.retryAttempts.get(jobId) || [];
    
    const deadLetterJob: DeadLetterJob = {
      originalJob: {
        id: jobId,
        type: queueType,
        data: jobData,
        // Other BatchJob properties would be filled from the original job
      } as BatchJob,
      failureReason: reason,
      retryAttempts: attempts,
      addedToDeadLetterAt: new Date(),
      priority: jobData.priority || JobPriority.LOW,
      court: jobData.court || UKCourt.EWHC_KB,
    };

    this.deadLetterJobs.set(jobId, deadLetterJob);
    await this.persistDeadLetterJob(jobId, deadLetterJob);

    // Clean up retry attempts
    this.retryAttempts.delete(jobId);
    await this.redis.del(`retry_attempts:${jobId}`);

    logger.warn(`Job ${jobId} moved to dead letter queue: ${reason}`);
    this.emit('dead_letter:added', { jobId, reason, queueType });
  }

  private async analyzeFailurePattern(error: Error, queueType: QueueType, jobData: any): Promise<void> {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const pattern = this.extractFailurePattern(errorMessage);
    
    if (pattern) {
      const existing = this.failurePatterns.get(pattern) || {
        pattern,
        count: 0,
        lastOccurrence: new Date(),
        affectedQueues: [],
        affectedCourts: [],
        severity: 'low' as const,
        suggestedActions: [],
      };

      existing.count++;
      existing.lastOccurrence = new Date();
      
      if (!existing.affectedQueues.includes(queueType)) {
        existing.affectedQueues.push(queueType);
      }
      
      if (jobData.court && !existing.affectedCourts.includes(jobData.court)) {
        existing.affectedCourts.push(jobData.court);
      }

      // Update severity based on frequency and scope
      existing.severity = this.calculatePatternSeverity(existing);
      existing.suggestedActions = this.generateSuggestedActions(existing);

      this.failurePatterns.set(pattern, existing);
    }
  }

  private extractFailurePattern(errorMessage: string): string | null {
    // Extract common error patterns
    const patterns = [
      /timeout/i,
      /connection refused/i,
      /network error/i,
      /rate limit/i,
      /404|not found/i,
      /500|internal server error/i,
      /memory error/i,
      /disk space/i,
    ];

    for (const pattern of patterns) {
      if (pattern.test(errorMessage)) {
        return pattern.source;
      }
    }

    return null;
  }

  private calculatePatternSeverity(pattern: FailurePattern): 'low' | 'medium' | 'high' | 'critical' {
    if (pattern.count > 100 || pattern.affectedQueues.length > 3) {
      return 'critical';
    } else if (pattern.count > 50 || pattern.affectedQueues.length > 2) {
      return 'high';
    } else if (pattern.count > 10 || pattern.affectedQueues.length > 1) {
      return 'medium';
    } else {
      return 'low';
    }
  }

  private generateSuggestedActions(pattern: FailurePattern): string[] {
    const actions: string[] = [];

    if (pattern.pattern.includes('timeout')) {
      actions.push('Increase job timeout values');
      actions.push('Check network connectivity');
      actions.push('Consider optimizing job processing logic');
    }

    if (pattern.pattern.includes('rate limit')) {
      actions.push('Reduce job processing rate');
      actions.push('Implement better rate limiting');
      actions.push('Add delays between requests');
    }

    if (pattern.pattern.includes('memory')) {
      actions.push('Increase available memory');
      actions.push('Optimize memory usage in job processing');
      actions.push('Add memory monitoring');
    }

    return actions;
  }

  private async loadPersistedData(): Promise<void> {
    // Load retry attempts
    const retryKeys = await this.redis.keys('retry_attempts:*');
    for (const key of retryKeys) {
      try {
        const data = await this.redis.get(key);
        if (data) {
          const jobId = key.split(':')[1];
          const attempts: RetryAttempt[] = JSON.parse(data);
          this.retryAttempts.set(jobId, attempts);
        }
      } catch (error) {
        logger.error(`Failed to load retry attempts for ${key}:`, error);
      }
    }

    // Load dead letter jobs
    const deadLetterKeys = await this.redis.keys('dead_letter:*');
    for (const key of deadLetterKeys) {
      try {
        const data = await this.redis.get(key);
        if (data) {
          const jobId = key.split(':')[1];
          const deadLetterJob: DeadLetterJob = JSON.parse(data);
          this.deadLetterJobs.set(jobId, deadLetterJob);
        }
      } catch (error) {
        logger.error(`Failed to load dead letter job for ${key}:`, error);
      }
    }

    logger.info(`Loaded ${this.retryAttempts.size} retry attempts and ${this.deadLetterJobs.size} dead letter jobs`);
  }

  private async loadCircuitBreakerState(key: string): Promise<CircuitBreakerState | null> {
    try {
      const data = await this.redis.get(key);
      return data ? JSON.parse(data) : null;
    } catch (error) {
      logger.error(`Failed to load circuit breaker state for ${key}:`, error);
      return null;
    }
  }

  private async persistCircuitBreakerState(key: string, state: CircuitBreakerState): Promise<void> {
    try {
      await this.redis.setex(key, 3600, JSON.stringify(state)); // 1 hour TTL
    } catch (error) {
      logger.error(`Failed to persist circuit breaker state for ${key}:`, error);
    }
  }

  private async persistRetryAttempts(jobId: string, attempts: RetryAttempt[]): Promise<void> {
    try {
      await this.redis.setex(`retry_attempts:${jobId}`, 86400, JSON.stringify(attempts)); // 24 hour TTL
    } catch (error) {
      logger.error(`Failed to persist retry attempts for ${jobId}:`, error);
    }
  }

  private async persistDeadLetterJob(jobId: string, deadLetterJob: DeadLetterJob): Promise<void> {
    try {
      const ttl = this.config.deadLetterQueueConfig.retentionDays * 86400; // Convert days to seconds
      await this.redis.setex(`dead_letter:${jobId}`, ttl, JSON.stringify(deadLetterJob));
    } catch (error) {
      logger.error(`Failed to persist dead letter job for ${jobId}:`, error);
    }
  }

  private async persistAllData(): Promise<void> {
    // Persist all in-memory data to Redis
    const promises: Promise<void>[] = [];

    for (const [jobId, attempts] of this.retryAttempts.entries()) {
      promises.push(this.persistRetryAttempts(jobId, attempts));
    }

    for (const [jobId, deadLetterJob] of this.deadLetterJobs.entries()) {
      promises.push(this.persistDeadLetterJob(jobId, deadLetterJob));
    }

    for (const [key, state] of this.circuitBreakers.entries()) {
      promises.push(this.persistCircuitBreakerState(key, state));
    }

    await Promise.all(promises);
  }

  private startMonitoring(): void {
    this.monitoringInterval = setInterval(async () => {
      await this.checkCircuitBreakerRecovery();
      await this.checkRetryTimeouts();
    }, 30000); // Every 30 seconds
  }

  private async checkCircuitBreakerRecovery(): Promise<void> {
    for (const [key, state] of this.circuitBreakers.entries()) {
      if (state.state === 'open' && state.nextAttemptTime && Date.now() >= state.nextAttemptTime.getTime()) {
        state.state = 'half-open';
        await this.persistCircuitBreakerState(key, state);
        
        const queueType = key.split(':')[1] as QueueType;
        logger.info(`Circuit breaker entering half-open state for ${queueType}`);
        this.emit('circuit_breaker:half_open', { queueType });
      }
    }
  }

  private async checkRetryTimeouts(): Promise<void> {
    // Check for retry attempts that should be processed
    for (const [jobId, attempts] of this.retryAttempts.entries()) {
      const lastAttempt = attempts[attempts.length - 1];
      if (lastAttempt && lastAttempt.nextRetryTime && Date.now() >= lastAttempt.nextRetryTime.getTime()) {
        // This would trigger the actual retry - implementation depends on your queue system
        this.emit('retry:ready', { jobId, attempts });
      }
    }
  }

  private countCircuitBreakerTrips(): number {
    // Count how many times circuit breakers have been tripped
    // This would need to be tracked over time
    return Array.from(this.circuitBreakers.values()).filter(cb => cb.state !== 'closed').length;
  }
}