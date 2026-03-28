import { DataSource } from 'typeorm';
import { Driver as Neo4jDriver } from 'neo4j-driver';
import { BatchCaseRepository, BatchInsertResult, CaseSearchFilters } from '../repositories/batch-case-repository';
import { BatchOperationService, BatchOperationConfig, BatchMetrics, OperationResult } from './batch-operations';
import { CaseValidator, ValidationResult } from '../validators/case-validator';
import { Neo4jPreparationService, Neo4jImportResult, Neo4jImportOptions } from './neo4j-preparation';
import { UKCase } from '../../scraper/types';
import { UKCourtDecision } from '../entities/uk-case.entity';
import { Logger } from '../../utils/logger';
import { EventEmitter } from 'events';

export interface DatabaseServiceConfig extends BatchOperationConfig {
  enableValidation: boolean;
  validationThreshold: number; // Minimum validation score to accept
  enableNeo4jSync: boolean;
  neo4jBatchSize: number;
  autoCleanupDuplicates: boolean;
  performanceMode: 'development' | 'production' | 'high_throughput';
}

export interface ServiceHealth {
  overall: 'healthy' | 'degraded' | 'unhealthy';
  components: {
    postgresql: 'healthy' | 'degraded' | 'unhealthy';
    neo4j?: 'healthy' | 'degraded' | 'unhealthy';
    validator: 'healthy' | 'degraded' | 'unhealthy';
    batchProcessor: 'healthy' | 'degraded' | 'unhealthy';
  };
  metrics: {
    totalCases: number;
    validationRate: number;
    throughputPerHour: number;
    errorRate: number;
    connectionPoolUtilization: number;
  };
  recommendations: string[];
}

export interface ProcessingPipelineResult {
  success: boolean;
  totalCases: number;
  validCases: number;
  invalidCases: number;
  insertedCases: number;
  neo4jCases?: number;
  processingTime: number;
  validationSummary: any;
  insertResult: BatchInsertResult;
  neo4jResult?: Neo4jImportResult;
  errors: string[];
}

/**
 * Integrated Database Service for LexNovus UK Batch Processing
 * Coordinates PostgreSQL, Neo4j, validation, and batch operations
 * 
 * Key Features:
 * - 1000+ cases per hour processing capacity
 * - 60+ concurrent scraper support
 * - ACID compliance for legal data integrity
 * - Seamless Neo4j integration for graph analysis
 * - Real-time health monitoring and performance optimization
 */
export class DatabaseService extends EventEmitter {
  private dataSource: DataSource;
  private neo4jDriver?: Neo4jDriver;
  private config: DatabaseServiceConfig;
  private logger = new Logger('DatabaseService');

  // Service components
  private batchRepository: BatchCaseRepository;
  private batchOperationService: BatchOperationService;
  private validator: CaseValidator;
  private neo4jPreparation?: Neo4jPreparationService;

  constructor(
    dataSource: DataSource,
    config: Partial<DatabaseServiceConfig> = {},
    neo4jDriver?: Neo4jDriver
  ) {
    super();
    
    this.dataSource = dataSource;
    this.neo4jDriver = neo4jDriver;
    
    // Configure service with production defaults
    this.config = {
      // Batch operation defaults
      maxConcurrentConnections: 50,
      defaultBatchSize: 100,
      maxRetryAttempts: 3,
      retryDelay: 1000,
      connectionTimeout: 30000,
      queryTimeout: 60000,
      enableMetrics: true,
      
      // Database service specific
      enableValidation: true,
      validationThreshold: 70,
      enableNeo4jSync: !!neo4jDriver,
      neo4jBatchSize: 500,
      autoCleanupDuplicates: true,
      performanceMode: 'production',
      
      ...config
    };

    this.initializeServices();
    this.setupEventHandlers();
  }

  /**
   * Main processing pipeline for incoming case data
   * Handles validation, batch insertion, and Neo4j synchronization
   */
  async processCasesPipeline(
    cases: UKCase[],
    options: {
      skipValidation?: boolean;
      skipNeo4j?: boolean;
      batchSize?: number;
    } = {}
  ): Promise<ProcessingPipelineResult> {
    const startTime = Date.now();
    const pipelineId = this.generatePipelineId();
    
    this.logger.info(`Starting processing pipeline ${pipelineId} for ${cases.length} cases`);
    
    try {
      let validCases = cases;
      let validationSummary: any = {};
      
      // Step 1: Data Validation
      if (this.config.enableValidation && !options.skipValidation) {
        const validationResult = await this.validateBatch(cases);
        validationSummary = validationResult.summary;
        
        // Filter cases based on validation threshold
        validCases = validationResult.results
          .filter(result => result.isValid && result.validationScore >= this.config.validationThreshold)
          .map(result => result.sanitizedData!)
          .filter(caseData => caseData !== undefined);

        this.logger.info(`Validation complete: ${validCases.length}/${cases.length} cases passed`);
      }

      // Step 2: Batch PostgreSQL Insert
      const insertResult = await this.batchOperationService.processBatch(validCases);
      
      if (!insertResult.success) {
        throw new Error(`Batch insert failed: ${insertResult.errors.join(', ')}`);
      }

      // Step 3: Neo4j Synchronization (if enabled)
      let neo4jResult: Neo4jImportResult | undefined;
      if (this.config.enableNeo4jSync && !options.skipNeo4j && this.neo4jPreparation) {
        try {
          neo4jResult = await this.neo4jPreparation.prepareBatchForNeo4j(
            insertResult.casesProcessed,
            0,
            { batchSize: this.config.neo4jBatchSize }
          );
          
          this.logger.info(`Neo4j sync complete: ${neo4jResult.nodesCreated} nodes, ${neo4jResult.relationshipsCreated} relationships`);
        } catch (error) {
          this.logger.warn('Neo4j synchronization failed:', error);
          // Continue processing even if Neo4j fails
        }
      }

      // Step 4: Cleanup duplicates (if enabled)
      if (this.config.autoCleanupDuplicates) {
        const cleanupResult = await this.batchRepository.cleanupDuplicates();
        if (cleanupResult.removedCount > 0) {
          this.logger.info(`Cleanup removed ${cleanupResult.removedCount} duplicate cases`);
        }
      }

      const result: ProcessingPipelineResult = {
        success: true,
        totalCases: cases.length,
        validCases: validCases.length,
        invalidCases: cases.length - validCases.length,
        insertedCases: insertResult.casesProcessed,
        neo4jCases: neo4jResult?.nodesCreated,
        processingTime: Date.now() - startTime,
        validationSummary,
        insertResult,
        neo4jResult,
        errors: []
      };

      this.emit('pipelineCompleted', { pipelineId, result });
      this.logger.info(`Pipeline ${pipelineId} completed successfully in ${result.processingTime}ms`);
      
      return result;

    } catch (error) {
      const result: ProcessingPipelineResult = {
        success: false,
        totalCases: cases.length,
        validCases: 0,
        invalidCases: cases.length,
        insertedCases: 0,
        processingTime: Date.now() - startTime,
        validationSummary: {},
        insertResult: {
          success: false,
          insertedCount: 0,
          duplicatesSkipped: 0,
          errors: [error instanceof Error ? error.message : String(error)],
          executionTime: Date.now() - startTime,
          memoryUsage: 0
        },
        errors: [error instanceof Error ? error.message : String(error)]
      };

      this.emit('pipelineFailed', { pipelineId, result, error });
      this.logger.error(`Pipeline ${pipelineId} failed:`, error);
      
      return result;
    }
  }

  /**
   * High-performance batch validation
   */
  async validateBatch(cases: UKCase[]): Promise<{
    results: ValidationResult[];
    summary: any;
  }> {
    return this.validator.validateBatch(cases);
  }

  /**
   * Advanced case search with filtering and pagination
   */
  async searchCases(filters: CaseSearchFilters): Promise<{
    cases: UKCourtDecision[];
    totalCount: number;
    pageInfo: any;
  }> {
    return this.batchRepository.searchCases(filters);
  }

  /**
   * Get comprehensive database statistics
   */
  async getDatabaseStats(): Promise<any> {
    const [dbStats, batchMetrics, validationStats] = await Promise.all([
      this.batchRepository.getDatabaseStats(),
      this.batchOperationService.getMetrics(),
      this.validator.getValidationStats()
    ]);

    return {
      database: dbStats,
      batchOperations: batchMetrics,
      validation: validationStats,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Comprehensive health check across all components
   */
  async performHealthCheck(): Promise<ServiceHealth> {
    const recommendations: string[] = [];
    
    try {
      // PostgreSQL health check
      const postgresHealth = await this.checkPostgreSQLHealth();
      
      // Validator health check
      const validatorHealth = this.checkValidatorHealth();
      
      // Batch processor health check
      const batchProcessorHealth = await this.checkBatchProcessorHealth();
      
      // Neo4j health check (if enabled)
      let neo4jHealth: 'healthy' | 'degraded' | 'unhealthy' | undefined;
      if (this.neo4jDriver) {
        neo4jHealth = await this.checkNeo4jHealth();
      }

      // Calculate overall health
      const components = {
        postgresql: postgresHealth.status,
        neo4j: neo4jHealth,
        validator: validatorHealth,
        batchProcessor: batchProcessorHealth.status
      };

      const healthScores = Object.values(components).filter(Boolean).map(status => {
        switch (status) {
          case 'healthy': return 3;
          case 'degraded': return 2;
          case 'unhealthy': return 1;
          default: return 0;
        }
      });

      const avgScore = healthScores.reduce((a, b) => a + b, 0) / healthScores.length;
      const overall = avgScore >= 2.5 ? 'healthy' : avgScore >= 1.5 ? 'degraded' : 'unhealthy';

      // Gather performance metrics
      const stats = await this.getDatabaseStats();
      const metrics = {
        totalCases: stats.database.totalCases,
        validationRate: stats.validation.averageScore,
        throughputPerHour: stats.batchOperations.throughputPerHour,
        errorRate: stats.batchOperations.errorRate,
        connectionPoolUtilization: stats.batchOperations.connectionPoolUtilization
      };

      // Generate recommendations
      if (postgresHealth.status !== 'healthy') {
        recommendations.push(...postgresHealth.recommendations);
      }
      if (batchProcessorHealth.status !== 'healthy') {
        recommendations.push(...batchProcessorHealth.recommendations);
      }
      if (metrics.throughputPerHour < 800) {
        recommendations.push('Consider increasing batch size or connection pool for better throughput');
      }
      if (metrics.errorRate > 0.05) {
        recommendations.push('High error rate detected - review data quality and system resources');
      }

      const health: ServiceHealth = {
        overall,
        components,
        metrics,
        recommendations
      };

      this.emit('healthCheckCompleted', health);
      return health;

    } catch (error) {
      this.logger.error('Health check failed:', error);
      return {
        overall: 'unhealthy',
        components: {
          postgresql: 'unhealthy',
          validator: 'unhealthy',
          batchProcessor: 'unhealthy'
        },
        metrics: {
          totalCases: 0,
          validationRate: 0,
          throughputPerHour: 0,
          errorRate: 1,
          connectionPoolUtilization: 0
        },
        recommendations: ['System health check failed - immediate attention required']
      };
    }
  }

  /**
   * Optimize database performance for high-throughput scenarios
   */
  async optimizeForHighThroughput(): Promise<void> {
    this.logger.info('Applying high-throughput optimizations...');

    // Adjust batch operation settings
    this.config.defaultBatchSize = Math.min(this.config.defaultBatchSize * 2, 500);
    this.config.maxConcurrentConnections = Math.min(this.config.maxConcurrentConnections + 20, 100);
    
    // Disable some validation checks in high-throughput mode
    if (this.config.performanceMode === 'high_throughput') {
      this.config.validationThreshold = 50; // Lower threshold
      this.config.autoCleanupDuplicates = false; // Skip cleanup
    }

    this.logger.info(`Optimizations applied: batch size ${this.config.defaultBatchSize}, connections ${this.config.maxConcurrentConnections}`);
    this.emit('optimizationApplied', this.config);
  }

  /**
   * Graceful service shutdown
   */
  async shutdown(): Promise<void> {
    this.logger.info('Initiating database service shutdown...');

    try {
      // Stop batch operations
      await this.batchOperationService.shutdown();
      
      // Close Neo4j driver if available
      if (this.neo4jDriver) {
        await this.neo4jDriver.close();
      }

      this.emit('shutdown');
      this.logger.info('Database service shutdown completed');
      
    } catch (error) {
      this.logger.error('Error during shutdown:', error);
      throw error;
    }
  }

  // Private initialization methods
  private initializeServices(): void {
    this.batchRepository = new BatchCaseRepository(this.dataSource);
    this.batchOperationService = new BatchOperationService(this.dataSource, this.config);
    this.validator = new CaseValidator();
    
    if (this.neo4jDriver) {
      this.neo4jPreparation = new Neo4jPreparationService(this.dataSource, this.neo4jDriver);
    }

    this.logger.info('Database service components initialized');
  }

  private setupEventHandlers(): void {
    // Forward batch operation events
    this.batchOperationService.on('batchCompleted', (result) => {
      this.emit('batchCompleted', result);
    });

    this.batchOperationService.on('batchFailed', (result) => {
      this.emit('batchFailed', result);
    });

    this.batchOperationService.on('healthCheck', (health) => {
      this.emit('componentHealth', { component: 'batchProcessor', health });
    });
  }

  // Health check methods
  private async checkPostgreSQLHealth(): Promise<{ status: 'healthy' | 'degraded' | 'unhealthy'; recommendations: string[] }> {
    try {
      const startTime = Date.now();
      await this.dataSource.query('SELECT 1');
      const responseTime = Date.now() - startTime;
      
      const recommendations: string[] = [];
      let status: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';
      
      if (responseTime > 5000) {
        status = 'degraded';
        recommendations.push('High database response time detected');
      }
      
      return { status, recommendations };
    } catch (error) {
      return { 
        status: 'unhealthy', 
        recommendations: ['PostgreSQL connection failed'] 
      };
    }
  }

  private checkValidatorHealth(): 'healthy' | 'degraded' | 'unhealthy' {
    const stats = this.validator.getValidationStats();
    
    if (stats.totalValidated === 0) return 'healthy'; // No data yet
    if (stats.averageScore < 60) return 'unhealthy';
    if (stats.averageScore < 80) return 'degraded';
    
    return 'healthy';
  }

  private async checkBatchProcessorHealth(): Promise<{ status: 'healthy' | 'degraded' | 'unhealthy'; recommendations: string[] }> {
    const health = await this.batchOperationService.performHealthCheck();
    
    return {
      status: health.connectionPoolHealth ? 'healthy' : 'degraded',
      recommendations: health.recommendations
    };
  }

  private async checkNeo4jHealth(): Promise<'healthy' | 'degraded' | 'unhealthy'> {
    if (!this.neo4jDriver) return 'unhealthy';
    
    try {
      const session = this.neo4jDriver.session();
      const startTime = Date.now();
      await session.run('RETURN 1');
      const responseTime = Date.now() - startTime;
      await session.close();
      
      if (responseTime > 5000) return 'degraded';
      return 'healthy';
    } catch (error) {
      return 'unhealthy';
    }
  }

  private generatePipelineId(): string {
    return `pipeline_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }
}