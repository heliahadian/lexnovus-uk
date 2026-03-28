import { DataSource, Connection, QueryRunner } from 'typeorm';
import { UKCourtDecision, UKJudge, UKCourtInfo } from '../entities/uk-case.entity';
import { UKCase } from '../../scraper/types';
import { BatchCaseRepository, BatchInsertResult, BatchQueryOptions } from '../repositories/batch-case-repository';
import { Logger } from '../../utils/logger';
import { EventEmitter } from 'events';

export interface BatchOperationConfig {
  maxConcurrentConnections: number;
  defaultBatchSize: number;
  maxRetryAttempts: number;
  retryDelay: number;
  connectionTimeout: number;
  queryTimeout: number;
  enableMetrics: boolean;
}

export interface BatchMetrics {
  totalOperations: number;
  successfulOperations: number;
  failedOperations: number;
  totalCasesProcessed: number;
  averageBatchTime: number;
  peakConcurrency: number;
  memoryUsage: {
    current: number;
    peak: number;
    average: number;
  };
  throughputPerHour: number;
  errorRate: number;
  connectionPoolUtilization: number;
}

export interface OperationResult {
  operationId: string;
  success: boolean;
  casesProcessed: number;
  executionTime: number;
  memoryUsed: number;
  errors: string[];
  timestamp: Date;
}

export class BatchOperationService extends EventEmitter {
  private dataSource: DataSource;
  private batchRepository: BatchCaseRepository;
  private config: BatchOperationConfig;
  private logger = new Logger('BatchOperationService');
  private activeConnections = new Set<QueryRunner>();
  private metrics: BatchMetrics;
  private operationHistory: OperationResult[] = [];
  private connectionPool: QueryRunner[] = [];
  
  constructor(dataSource: DataSource, config: Partial<BatchOperationConfig> = {}) {
    super();
    this.dataSource = dataSource;
    this.batchRepository = new BatchCaseRepository(dataSource);
    
    this.config = {
      maxConcurrentConnections: config.maxConcurrentConnections || 50,
      defaultBatchSize: config.defaultBatchSize || 100,
      maxRetryAttempts: config.maxRetryAttempts || 3,
      retryDelay: config.retryDelay || 1000,
      connectionTimeout: config.connectionTimeout || 30000,
      queryTimeout: config.queryTimeout || 60000,
      enableMetrics: config.enableMetrics ?? true,
      ...config
    };

    this.initializeMetrics();
    this.initializeConnectionPool();
    this.startMetricsCollection();
  }

  /**
   * Main batch processing method for high-volume case ingestion
   * Supports 1000+ cases per hour with optimal resource utilization
   */
  async processBatch(
    cases: UKCase[],
    options: BatchQueryOptions = {}
  ): Promise<OperationResult> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();
    const startMemory = process.memoryUsage();

    this.logger.info(`Starting batch operation ${operationId} for ${cases.length} cases`);
    
    try {
      // Validate input
      if (!cases || cases.length === 0) {
        throw new Error('No cases provided for batch processing');
      }

      // Optimize batch size based on memory and connection availability
      const optimizedOptions = await this.optimizeBatchOptions(cases.length, options);
      
      // Execute batch insert with retries
      const result = await this.executeWithRetry(
        () => this.batchRepository.batchInsertCases(cases, optimizedOptions),
        this.config.maxRetryAttempts
      );

      // Create operation result
      const operationResult: OperationResult = {
        operationId,
        success: result.success,
        casesProcessed: result.insertedCount,
        executionTime: Date.now() - startTime,
        memoryUsed: this.calculateMemoryUsage(startMemory),
        errors: result.errors,
        timestamp: new Date()
      };

      // Update metrics
      if (this.config.enableMetrics) {
        this.updateMetrics(operationResult);
      }

      // Store operation history
      this.operationHistory.push(operationResult);
      this.maintainHistorySize();

      // Emit events
      this.emit('batchCompleted', operationResult);
      
      if (result.success) {
        this.logger.info(`Batch operation ${operationId} completed successfully: ${result.insertedCount} cases processed`);
      } else {
        this.logger.error(`Batch operation ${operationId} failed:`, result.errors);
      }

      return operationResult;

    } catch (error) {
      const operationResult: OperationResult = {
        operationId,
        success: false,
        casesProcessed: 0,
        executionTime: Date.now() - startTime,
        memoryUsed: this.calculateMemoryUsage(startMemory),
        errors: [error instanceof Error ? error.message : String(error)],
        timestamp: new Date()
      };

      this.operationHistory.push(operationResult);
      this.emit('batchFailed', operationResult);
      
      this.logger.error(`Batch operation ${operationId} failed:`, error);
      return operationResult;
    }
  }

  /**
   * Process multiple batches concurrently with intelligent load balancing
   */
  async processConcurrentBatches(
    batchGroups: UKCase[][],
    options: BatchQueryOptions = {}
  ): Promise<OperationResult[]> {
    const maxConcurrency = Math.min(
      this.config.maxConcurrentConnections,
      batchGroups.length,
      this.getAvailableConnections()
    );

    this.logger.info(`Processing ${batchGroups.length} batches with concurrency ${maxConcurrency}`);

    const semaphore = Array(maxConcurrency).fill(null);
    let batchIndex = 0;
    const results: OperationResult[] = [];

    await Promise.all(
      semaphore.map(async () => {
        while (batchIndex < batchGroups.length) {
          const currentIndex = batchIndex++;
          const batch = batchGroups[currentIndex];
          
          try {
            const result = await this.processBatch(batch, options);
            results.push(result);
            
            // Dynamic load balancing based on performance
            await this.adjustConcurrencyIfNeeded(result);
            
          } catch (error) {
            this.logger.error(`Concurrent batch ${currentIndex} failed:`, error);
            results.push({
              operationId: this.generateOperationId(),
              success: false,
              casesProcessed: 0,
              executionTime: 0,
              memoryUsed: 0,
              errors: [error instanceof Error ? error.message : String(error)],
              timestamp: new Date()
            });
          }
        }
      })
    );

    // Emit summary event
    const summary = this.calculateBatchSummary(results);
    this.emit('concurrentBatchCompleted', summary);

    return results;
  }

  /**
   * Continuous processing mode for real-time case ingestion
   */
  async startContinuousProcessing(
    caseStream: AsyncIterable<UKCase[]>,
    options: BatchQueryOptions = {}
  ): Promise<void> {
    this.logger.info('Starting continuous batch processing mode');
    this.emit('continuousProcessingStarted');

    try {
      for await (const caseBatch of caseStream) {
        if (caseBatch && caseBatch.length > 0) {
          await this.processBatch(caseBatch, options);
          
          // Health check and resource monitoring
          await this.performHealthCheck();
          
          // Yield control to prevent blocking
          await this.sleep(10);
        }
      }
    } catch (error) {
      this.logger.error('Continuous processing failed:', error);
      this.emit('continuousProcessingFailed', error);
      throw error;
    }

    this.emit('continuousProcessingStopped');
    this.logger.info('Continuous processing stopped');
  }

  /**
   * Bulk update operations for processing status
   */
  async bulkUpdateProcessingStatus(
    criteria: { processed?: boolean; inNeo4j?: boolean },
    updates: { processed?: boolean; inNeo4j?: boolean },
    batchSize: number = 1000
  ): Promise<OperationResult> {
    const operationId = this.generateOperationId();
    const startTime = Date.now();
    const startMemory = process.memoryUsage();

    try {
      const result = await this.batchRepository.batchUpdateProcessingStatus(
        criteria,
        updates,
        batchSize
      );

      const operationResult: OperationResult = {
        operationId,
        success: true,
        casesProcessed: result.updatedCount,
        executionTime: Date.now() - startTime,
        memoryUsed: this.calculateMemoryUsage(startMemory),
        errors: [],
        timestamp: new Date()
      };

      this.logger.info(`Bulk update ${operationId}: ${result.updatedCount} cases updated in ${result.totalBatches} batches`);
      return operationResult;

    } catch (error) {
      this.logger.error(`Bulk update ${operationId} failed:`, error);
      throw error;
    }
  }

  /**
   * Get comprehensive performance metrics
   */
  getMetrics(): BatchMetrics {
    return { ...this.metrics };
  }

  /**
   * Get recent operation history
   */
  getOperationHistory(limit: number = 100): OperationResult[] {
    return this.operationHistory.slice(-limit);
  }

  /**
   * Perform database health check and optimization
   */
  async performHealthCheck(): Promise<{
    connectionPoolHealth: boolean;
    memoryUsage: NodeJS.MemoryUsage;
    activeConnections: number;
    pendingOperations: number;
    recommendations: string[];
  }> {
    const memoryUsage = process.memoryUsage();
    const activeConnections = this.activeConnections.size;
    const recommendations: string[] = [];

    // Check memory usage
    const memoryMB = memoryUsage.heapUsed / 1024 / 1024;
    if (memoryMB > 1000) {
      recommendations.push('High memory usage detected - consider reducing batch size');
    }

    // Check connection pool
    const connectionUtilization = activeConnections / this.config.maxConcurrentConnections;
    if (connectionUtilization > 0.9) {
      recommendations.push('Connection pool near capacity - consider scaling');
    }

    // Check error rate
    if (this.metrics.errorRate > 0.05) {
      recommendations.push('High error rate detected - check data quality and database health');
    }

    const health = {
      connectionPoolHealth: connectionUtilization < 0.9,
      memoryUsage,
      activeConnections,
      pendingOperations: 0, // Would implement based on queue system
      recommendations
    };

    this.emit('healthCheck', health);
    return health;
  }

  /**
   * Cleanup and shutdown
   */
  async shutdown(): Promise<void> {
    this.logger.info('Shutting down batch operation service');
    
    // Wait for active operations to complete
    while (this.activeConnections.size > 0) {
      await this.sleep(100);
    }

    // Close connection pool
    for (const queryRunner of this.connectionPool) {
      if (!queryRunner.isReleased) {
        await queryRunner.release();
      }
    }

    this.emit('shutdown');
    this.logger.info('Batch operation service shutdown complete');
  }

  // Private helper methods

  private async optimizeBatchOptions(
    caseCount: number,
    options: BatchQueryOptions
  ): Promise<BatchQueryOptions> {
    const memoryUsage = process.memoryUsage();
    const availableMemoryMB = (1024 - (memoryUsage.heapUsed / 1024 / 1024));
    
    // Estimate optimal batch size based on available memory and case size
    const estimatedCaseSizeMB = 0.15; // Average case size in MB
    const optimalBatchSize = Math.min(
      Math.floor(availableMemoryMB / estimatedCaseSizeMB / 2), // Use half available memory
      options.batchSize || this.config.defaultBatchSize,
      1000 // Maximum batch size
    );

    return {
      ...options,
      batchSize: Math.max(optimalBatchSize, 10), // Minimum batch size
      maxConcurrency: Math.min(
        options.maxConcurrency || 10,
        this.getAvailableConnections()
      ),
      useTransaction: options.useTransaction ?? true,
      validateDuplicates: options.validateDuplicates ?? true
    };
  }

  private async executeWithRetry<T>(
    operation: () => Promise<T>,
    maxAttempts: number
  ): Promise<T> {
    let lastError: Error = new Error('Operation failed');

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await operation();
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        
        if (attempt < maxAttempts) {
          const delay = this.config.retryDelay * Math.pow(2, attempt - 1); // Exponential backoff
          this.logger.warn(`Attempt ${attempt} failed, retrying in ${delay}ms:`, error instanceof Error ? error.message : String(error));
          await this.sleep(delay);
        }
      }
    }

    throw lastError;
  }

  private initializeMetrics(): void {
    this.metrics = {
      totalOperations: 0,
      successfulOperations: 0,
      failedOperations: 0,
      totalCasesProcessed: 0,
      averageBatchTime: 0,
      peakConcurrency: 0,
      memoryUsage: {
        current: 0,
        peak: 0,
        average: 0
      },
      throughputPerHour: 0,
      errorRate: 0,
      connectionPoolUtilization: 0
    };
  }

  private async initializeConnectionPool(): Promise<void> {
    // Pre-create a smaller pool for immediate use
    const initialPoolSize = Math.min(this.config.maxConcurrentConnections, 10);
    
    for (let i = 0; i < initialPoolSize; i++) {
      try {
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        this.connectionPool.push(queryRunner);
      } catch (error) {
        this.logger.error('Failed to initialize connection pool:', error);
      }
    }

    this.logger.info(`Initialized connection pool with ${this.connectionPool.length} connections`);
  }

  private startMetricsCollection(): void {
    if (this.config.enableMetrics) {
      setInterval(() => {
        this.updateRealTimeMetrics();
      }, 5000); // Update every 5 seconds
    }
  }

  private updateMetrics(result: OperationResult): void {
    this.metrics.totalOperations++;
    
    if (result.success) {
      this.metrics.successfulOperations++;
    } else {
      this.metrics.failedOperations++;
    }
    
    this.metrics.totalCasesProcessed += result.casesProcessed;
    
    // Update averages
    this.metrics.averageBatchTime = 
      (this.metrics.averageBatchTime * (this.metrics.totalOperations - 1) + result.executionTime) / 
      this.metrics.totalOperations;
    
    this.metrics.errorRate = this.metrics.failedOperations / this.metrics.totalOperations;
    
    // Update throughput (cases per hour)
    const recentOperations = this.operationHistory.slice(-10);
    const recentTimeSpan = Date.now() - recentOperations[0]?.timestamp.getTime() || 1;
    const recentCases = recentOperations.reduce((sum, op) => sum + op.casesProcessed, 0);
    this.metrics.throughputPerHour = (recentCases / recentTimeSpan) * 3600000;
  }

  private updateRealTimeMetrics(): void {
    const memoryUsage = process.memoryUsage();
    const currentMemoryMB = memoryUsage.heapUsed / 1024 / 1024;
    
    this.metrics.memoryUsage.current = currentMemoryMB;
    this.metrics.memoryUsage.peak = Math.max(this.metrics.memoryUsage.peak, currentMemoryMB);
    this.metrics.peakConcurrency = Math.max(this.metrics.peakConcurrency, this.activeConnections.size);
    this.metrics.connectionPoolUtilization = this.activeConnections.size / this.config.maxConcurrentConnections;
  }

  private calculateBatchSummary(results: OperationResult[]): object {
    const successful = results.filter(r => r.success).length;
    const totalCases = results.reduce((sum, r) => sum + r.casesProcessed, 0);
    const totalTime = Math.max(...results.map(r => r.executionTime));
    
    return {
      totalBatches: results.length,
      successfulBatches: successful,
      failedBatches: results.length - successful,
      totalCasesProcessed: totalCases,
      averageBatchTime: results.reduce((sum, r) => sum + r.executionTime, 0) / results.length,
      totalExecutionTime: totalTime,
      throughput: (totalCases / totalTime) * 1000 * 3600 // cases per hour
    };
  }

  private async adjustConcurrencyIfNeeded(result: OperationResult): Promise<void> {
    // Dynamic concurrency adjustment based on performance
    if (result.executionTime > 10000) { // If batch takes more than 10 seconds
      this.config.maxConcurrentConnections = Math.max(
        this.config.maxConcurrentConnections - 1,
        5
      );
      this.logger.info(`Reduced concurrency to ${this.config.maxConcurrentConnections} due to slow performance`);
    }
  }

  private maintainHistorySize(): void {
    const maxHistory = 1000;
    if (this.operationHistory.length > maxHistory) {
      this.operationHistory = this.operationHistory.slice(-maxHistory);
    }
  }

  private getAvailableConnections(): number {
    return Math.max(this.config.maxConcurrentConnections - this.activeConnections.size, 1);
  }

  private calculateMemoryUsage(startMemory: NodeJS.MemoryUsage): number {
    const currentMemory = process.memoryUsage();
    return Math.round((currentMemory.heapUsed - startMemory.heapUsed) / 1024 / 1024);
  }

  private generateOperationId(): string {
    return `batch_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}