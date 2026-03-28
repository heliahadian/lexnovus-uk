// LexNovus UK Database Services - Production-Ready Batch Processing
// Exports for Queue Agent, System Agent, and AI Processing Agent

// Core Database Configuration
export { 
  AppDataSource,
  initDatabase,
  shutdownDatabase,
  performDatabaseHealthCheck,
  getConnectionPoolStats,
  getLongRunningQueries,
  startConnectionMonitoring
} from './config';

// Entity Definitions
export {
  UKCourtDecision,
  UKJudge,
  UKCourtInfo
} from './entities/uk-case.entity';

// High-Performance Batch Repository
export {
  BatchCaseRepository,
  type BatchInsertResult,
  type BatchQueryOptions,
  type CaseSearchFilters
} from './repositories/batch-case-repository';

// Batch Operations Service
export {
  BatchOperationService,
  type BatchOperationConfig,
  type BatchMetrics,
  type OperationResult
} from './services/batch-operations';

// Data Validation Services
export {
  CaseValidator,
  type ValidationResult,
  type ValidationError,
  type ValidationWarning,
  type ValidationStats
} from './validators/case-validator';

// Neo4j Integration Services
export {
  Neo4jPreparationService,
  type Neo4jNode,
  type Neo4jRelationship,
  type Neo4jBatchData,
  type Neo4jImportResult,
  type Neo4jImportOptions
} from './services/neo4j-preparation';

// Integrated Database Service (Main Interface)
export {
  DatabaseService,
  type DatabaseServiceConfig,
  type ServiceHealth,
  type ProcessingPipelineResult
} from './services/database-service';

// Type Re-exports from scraper for convenience
export type {
  UKCase,
  UKCourt,
  CaseParties,
  CaseOutcome,
  UKArgumentType
} from '../scraper/types';

/**
 * Database Service Factory for Agent Integration
 * Provides pre-configured instances based on use case
 */
import { DataSource } from 'typeorm';
import { Driver as Neo4jDriver } from 'neo4j-driver';
import { DatabaseService, DatabaseServiceConfig } from './services/database-service';
import { AppDataSource } from './config';

export class DatabaseServiceFactory {
  /**
   * Create a production database service for high-volume batch processing
   * Optimized for 1000+ cases per hour with 60+ concurrent scrapers
   */
  static createProductionService(
    dataSource: DataSource = AppDataSource,
    neo4jDriver?: Neo4jDriver
  ): DatabaseService {
    const config: Partial<DatabaseServiceConfig> = {
      performanceMode: 'production',
      maxConcurrentConnections: 50,
      defaultBatchSize: 100,
      enableValidation: true,
      validationThreshold: 70,
      enableNeo4jSync: !!neo4jDriver,
      neo4jBatchSize: 500,
      autoCleanupDuplicates: true,
      enableMetrics: true,
      maxRetryAttempts: 3,
      retryDelay: 1000
    };

    return new DatabaseService(dataSource, config, neo4jDriver);
  }

  /**
   * Create a high-throughput service for peak load scenarios
   * Optimized for maximum processing speed with reduced validation
   */
  static createHighThroughputService(
    dataSource: DataSource = AppDataSource,
    neo4jDriver?: Neo4jDriver
  ): DatabaseService {
    const config: Partial<DatabaseServiceConfig> = {
      performanceMode: 'high_throughput',
      maxConcurrentConnections: 100,
      defaultBatchSize: 500,
      enableValidation: true,
      validationThreshold: 50, // Lower threshold for speed
      enableNeo4jSync: false, // Disable for maximum speed
      autoCleanupDuplicates: false, // Skip cleanup for speed
      enableMetrics: true,
      maxRetryAttempts: 2,
      retryDelay: 500
    };

    return new DatabaseService(dataSource, config, neo4jDriver);
  }

  /**
   * Create a development service with enhanced validation and logging
   */
  static createDevelopmentService(
    dataSource: DataSource = AppDataSource,
    neo4jDriver?: Neo4jDriver
  ): DatabaseService {
    const config: Partial<DatabaseServiceConfig> = {
      performanceMode: 'development',
      maxConcurrentConnections: 10,
      defaultBatchSize: 50,
      enableValidation: true,
      validationThreshold: 80, // Higher threshold for development
      enableNeo4jSync: !!neo4jDriver,
      neo4jBatchSize: 100,
      autoCleanupDuplicates: true,
      enableMetrics: true,
      maxRetryAttempts: 3,
      retryDelay: 1000
    };

    return new DatabaseService(dataSource, config, neo4jDriver);
  }
}

/**
 * Quick-start configuration for common use cases
 */
export const DatabaseConfigurations = {
  // For Queue Agent - High concurrency batch processing
  QUEUE_AGENT: {
    maxConcurrentConnections: 60,
    defaultBatchSize: 100,
    enableValidation: true,
    validationThreshold: 70,
    enableMetrics: true,
    performanceMode: 'production' as const
  },

  // For AI Processing Agent - Balanced performance with validation
  AI_AGENT: {
    maxConcurrentConnections: 20,
    defaultBatchSize: 50,
    enableValidation: true,
    validationThreshold: 80,
    enableNeo4jSync: true,
    neo4jBatchSize: 200,
    performanceMode: 'production' as const
  },

  // For System Agent - Monitoring and health checks
  SYSTEM_AGENT: {
    maxConcurrentConnections: 5,
    defaultBatchSize: 20,
    enableValidation: false,
    enableMetrics: true,
    performanceMode: 'development' as const
  }
} as const;

/**
 * Performance Monitoring Utilities for Agent Integration
 */
export class DatabaseMonitor {
  private static instance: DatabaseService;

  static initialize(service: DatabaseService): void {
    this.instance = service;
    this.setupMonitoring();
  }

  static async getCurrentMetrics(): Promise<any> {
    if (!this.instance) {
      throw new Error('DatabaseMonitor not initialized');
    }
    return this.instance.getDatabaseStats();
  }

  static async getHealthStatus(): Promise<any> {
    if (!this.instance) {
      throw new Error('DatabaseMonitor not initialized');
    }
    return this.instance.performHealthCheck();
  }

  private static setupMonitoring(): void {
    // Set up periodic health monitoring
    setInterval(async () => {
      try {
        const health = await this.instance.performHealthCheck();
        if (health.overall !== 'healthy') {
          console.warn('Database health degraded:', health);
        }
      } catch (error) {
        console.error('Health monitoring failed:', error);
      }
    }, 60000); // Check every minute
  }
}

// Default export for convenience
export default DatabaseServiceFactory;