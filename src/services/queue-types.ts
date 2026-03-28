// Queue Management System Types for LexNovus UK
// Handles 12,000 case processing jobs across multiple services

import { UKCourt, UKCase } from '../scraper/types';

export enum QueueType {
  SCRAPING = 'scraping',
  AI_PROCESSING = 'ai_processing',
  NEO4J_IMPORT = 'neo4j_import',
  BATCH_COORDINATION = 'batch_coordination',
  PRIORITY_PROCESSING = 'priority_processing'
}

export enum JobPriority {
  CRITICAL = 1,    // UKSC cases
  HIGH = 2,        // EWCA cases  
  NORMAL = 3,      // EWHC cases
  LOW = 4          // Retry jobs
}

export enum JobStatus {
  PENDING = 'pending',
  ACTIVE = 'active',
  COMPLETED = 'completed',
  FAILED = 'failed',
  DELAYED = 'delayed',
  STUCK = 'stuck',
  PAUSED = 'paused'
}

export interface BatchJob {
  id: string;
  type: QueueType;
  batchId: string;
  chunkId: string;
  court: UKCourt;
  priority: JobPriority;
  data: BatchJobData;
  options: JobOptions;
  progress?: JobProgress;
  attempts: number;
  maxAttempts: number;
  createdAt: Date;
  updatedAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  failedAt?: Date;
}

export interface BatchJobData {
  court: UKCourt;
  dateRange?: {
    from: Date;
    to: Date;
  };
  caseIds?: string[];
  cases?: UKCase[];
  chunkInfo: {
    chunkIndex: number;
    totalChunks: number;
    chunkSize: number;
    totalCases: number;
  };
  metadata?: {
    scrapeConfig?: ScrapingConfig;
    aiConfig?: AIProcessingConfig;
    importConfig?: ImportConfig;
  };
}

export interface JobOptions {
  delay?: number;
  backoff?: BackoffStrategy;
  retryLimit: number;
  timeout: number;
  removeOnComplete?: number;
  removeOnFail?: number;
  jobId?: string;
}

export interface BackoffStrategy {
  type: 'exponential' | 'fixed';
  delay: number;
  backoffExponent?: number;
  maxDelay?: number;
}

export interface JobProgress {
  current: number;
  total: number;
  percentage: number;
  stage: string;
  message?: string;
  startTime: Date;
  estimatedCompletion?: Date;
  casesProcessed?: number;
  errorsEncountered?: number;
}

export interface ScrapingConfig {
  maxConcurrent: number;
  rateLimit: {
    requests: number;
    perSecond: number;
  };
  retryDelay: number;
  timeout: number;
  userAgent?: string;
}

export interface AIProcessingConfig {
  model: string;
  temperature: number;
  maxTokens: number;
  batchSize: number;
  promptTemplate: string;
  extractionFields: string[];
}

export interface ImportConfig {
  batchSize: number;
  createIndexes: boolean;
  validateData: boolean;
  conflictResolution: 'skip' | 'overwrite' | 'merge';
}

export interface BatchCoordination {
  batchId: string;
  court: UKCourt;
  totalCases: number;
  chunksCreated: number;
  chunksCompleted: number;
  chunksFailed: number;
  startTime: Date;
  estimatedCompletion?: Date;
  status: BatchStatus;
  priority: JobPriority;
  chunks: ChunkInfo[];
}

export enum BatchStatus {
  INITIALIZING = 'initializing',
  SCRAPING = 'scraping', 
  PROCESSING = 'processing',
  IMPORTING = 'importing',
  COMPLETED = 'completed',
  FAILED = 'failed',
  PAUSED = 'paused'
}

export interface ChunkInfo {
  chunkId: string;
  chunkIndex: number;
  caseCount: number;
  startIndex: number;
  endIndex: number;
  status: JobStatus;
  scrapingJob?: string;
  aiProcessingJob?: string;
  importJob?: string;
  createdAt: Date;
  completedAt?: Date;
  errorCount: number;
  retryCount: number;
}

export interface QueueStats {
  queueName: string;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: number;
  totalJobs: number;
  processingRate: number; // jobs per hour
  averageProcessingTime: number; // milliseconds
  lastUpdated: Date;
}

export interface SystemHealth {
  redis: {
    status: 'connected' | 'disconnected' | 'error';
    memory: number;
    connectedClients: number;
    commandsProcessed: number;
  };
  queues: QueueStats[];
  workers: WorkerInfo[];
  performance: {
    cpuUsage: number;
    memoryUsage: number;
    totalCasesProcessed: number;
    errorRate: number;
    throughput: number; // cases per hour
  };
  uptime: number;
  lastHealthCheck: Date;
}

export interface WorkerInfo {
  workerId: string;
  queueName: string;
  concurrency: number;
  currentJobs: number;
  totalProcessed: number;
  totalErrors: number;
  startTime: Date;
  lastActivity: Date;
  status: 'active' | 'idle' | 'paused' | 'error';
}

export interface RetryPolicy {
  maxAttempts: number;
  backoffStrategy: BackoffStrategy;
  deadLetterQueue: boolean;
  escalationRules?: EscalationRule[];
}

export interface EscalationRule {
  condition: 'max_retries' | 'timeout' | 'error_type';
  threshold: number | string;
  action: 'dead_letter' | 'priority_boost' | 'manual_review' | 'alternative_queue';
  params?: any;
}

export interface CircuitBreakerConfig {
  enabled: boolean;
  failureThreshold: number;
  recoveryTimeout: number;
  monitoringWindow: number;
  halfOpenMaxCalls: number;
}

export interface QueueConfiguration {
  queueType: QueueType;
  concurrency: number;
  retryPolicy: RetryPolicy;
  circuitBreaker: CircuitBreakerConfig;
  rateLimiting: {
    enabled: boolean;
    requestsPerSecond: number;
    burstCapacity?: number;
  };
  monitoring: {
    metricsEnabled: boolean;
    alerting: boolean;
    healthCheckInterval: number;
  };
}

export interface CourtProcessingPriority {
  court: UKCourt;
  priority: JobPriority;
  maxConcurrent: number;
  chunkSize: number;
  rateLimit: number;
}

// Default court prioritization matching requirements
export const COURT_PRIORITIES: CourtProcessingPriority[] = [
  {
    court: UKCourt.UKSC,
    priority: JobPriority.CRITICAL,
    maxConcurrent: 20,
    chunkSize: 50,  // Smaller chunks for highest priority
    rateLimit: 10
  },
  {
    court: UKCourt.EWCA_CIV,
    priority: JobPriority.HIGH,
    maxConcurrent: 15,
    chunkSize: 75,
    rateLimit: 8
  },
  {
    court: UKCourt.EWCA_CRIM,
    priority: JobPriority.HIGH,
    maxConcurrent: 15,
    chunkSize: 75,
    rateLimit: 8
  },
  {
    court: UKCourt.EWHC_KB,
    priority: JobPriority.NORMAL,
    maxConcurrent: 10,
    chunkSize: 100,
    rateLimit: 6
  },
  {
    court: UKCourt.EWHC_CH,
    priority: JobPriority.NORMAL,
    maxConcurrent: 10,
    chunkSize: 100,
    rateLimit: 6
  },
  {
    court: UKCourt.EWHC_FAM,
    priority: JobPriority.NORMAL,
    maxConcurrent: 10,
    chunkSize: 100,
    rateLimit: 6
  }
];

export interface ProgressUpdate {
  jobId: string;
  batchId: string;
  chunkId: string;
  progress: JobProgress;
  timestamp: Date;
}

export interface QueueEvent {
  type: 'job_created' | 'job_started' | 'job_completed' | 'job_failed' | 'batch_completed' | 'system_health';
  data: any;
  timestamp: Date;
  queueName?: string;
  jobId?: string;
  batchId?: string;
}

// Export types for external agents
export interface QueueServiceExports {
  // Core interfaces
  BatchJob: typeof BatchJob;
  BatchJobData: typeof BatchJobData;
  BatchCoordination: typeof BatchCoordination;
  ChunkInfo: typeof ChunkInfo;
  
  // Enums
  QueueType: typeof QueueType;
  JobPriority: typeof JobPriority;
  JobStatus: typeof JobStatus;
  BatchStatus: typeof BatchStatus;
  
  // Configuration
  CourtProcessingPriority: typeof CourtProcessingPriority;
  COURT_PRIORITIES: typeof COURT_PRIORITIES;
  
  // Events and Progress
  ProgressUpdate: typeof ProgressUpdate;
  QueueEvent: typeof QueueEvent;
}