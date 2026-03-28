import { EventEmitter } from 'events';
import express, { Express, Request, Response } from 'express';
import { createBullBoard } from '@bull-board/api';
import { BullAdapter } from '@bull-board/api/bullAdapter';
import { ExpressAdapter } from '@bull-board/express';
import IORedis from 'ioredis';
import {
  SystemHealth,
  QueueStats,
  WorkerInfo,
  QueueEvent,
  QueueType,
  JobStatus,
  BatchStatus
} from './queue-types';
import { UKCourt } from '../scraper/types';
import { QueueService } from './queue-service';
import { BatchManager } from './batch-manager';
import { ProgressTracker, RealTimeProgressSnapshot } from './progress-tracker';
import { RetryManager } from './retry-manager';
import { Logger } from '../utils/logger';

export interface MonitoringConfig {
  port: number;
  refreshInterval: number;
  alertThresholds: {
    errorRate: number;
    queueBacklog: number;
    circuitBreakerTrips: number;
    deadLetterJobs: number;
    averageProcessingTime: number;
  };
  dashboard: {
    title: string;
    enableAuth: boolean;
    authToken?: string;
  };
}

export interface Alert {
  id: string;
  type: 'error_rate' | 'queue_backlog' | 'circuit_breaker' | 'dead_letter' | 'processing_time' | 'system_health';
  severity: 'low' | 'medium' | 'high' | 'critical';
  message: string;
  timestamp: Date;
  affected: {
    queues?: QueueType[];
    courts?: UKCourt[];
    workers?: string[];
  };
  resolved: boolean;
  resolvedAt?: Date;
  actions: string[];
}

export interface DashboardData {
  timestamp: Date;
  systemOverview: {
    totalBatches: number;
    activeBatches: number;
    totalCases: number;
    casesProcessed: number;
    casesInProgress: number;
    casesFailed: number;
    overallProgress: number;
    estimatedCompletion?: Date;
  };
  queueMetrics: QueueStats[];
  courtProgress: Array<{
    court: UKCourt;
    progress: number;
    status: string;
    casesProcessed: number;
    totalCases: number;
    estimatedCompletion?: Date;
  }>;
  performanceMetrics: {
    throughput: number;
    errorRate: number;
    averageProcessingTime: number;
    systemResourceUsage: {
      cpuUsage: number;
      memoryUsage: number;
      redisMemory: number;
    };
  };
  alerts: Alert[];
  recentEvents: QueueEvent[];
  circuitBreakers: Array<{
    queueType: QueueType;
    state: string;
    failureCount: number;
    lastFailure?: Date;
  }>;
  retryStatistics: {
    totalRetries: number;
    successfulRetries: number;
    deadLetterJobs: number;
    averageRetryCount: number;
  };
}

export class QueueMonitor extends EventEmitter {
  private app: Express;
  private server: any;
  private config: MonitoringConfig;
  private queueService: QueueService;
  private batchManager: BatchManager;
  private progressTracker: ProgressTracker;
  private retryManager: RetryManager;
  private redis: IORedis;
  
  private alerts: Map<string, Alert> = new Map();
  private dashboardData: DashboardData | null = null;
  private updateInterval?: NodeJS.Timeout;
  private alertCheckInterval?: NodeJS.Timeout;

  constructor(
    config: MonitoringConfig,
    queueService: QueueService,
    batchManager: BatchManager,
    progressTracker: ProgressTracker,
    retryManager: RetryManager,
    redis: IORedis
  ) {
    super();
    this.config = config;
    this.queueService = queueService;
    this.batchManager = batchManager;
    this.progressTracker = progressTracker;
    this.retryManager = retryManager;
    this.redis = redis;
    
    this.app = express();
    this.setupExpress();
    this.setupBullBoard();
    this.setupEventListeners();
  }

  /**
   * Start the monitoring dashboard
   */
  public async start(): Promise<void> {
    logger.info('Starting queue monitoring dashboard');

    // Start data collection
    this.startDataCollection();
    
    // Start alert monitoring
    this.startAlertMonitoring();

    // Start HTTP server
    this.server = this.app.listen(this.config.port, () => {
      logger.info(`Queue monitoring dashboard started on port ${this.config.port}`);
      logger.info(`Dashboard URL: http://localhost:${this.config.port}/dashboard`);
      logger.info(`Bull Board URL: http://localhost:${this.config.port}/admin/queues`);
    });

    this.emit('monitor:started');
  }

  /**
   * Stop the monitoring dashboard
   */
  public async stop(): Promise<void> {
    logger.info('Stopping queue monitoring dashboard');

    if (this.updateInterval) {
      clearInterval(this.updateInterval);
    }
    
    if (this.alertCheckInterval) {
      clearInterval(this.alertCheckInterval);
    }

    if (this.server) {
      this.server.close();
    }

    this.emit('monitor:stopped');
  }

  /**
   * Get current dashboard data
   */
  public getDashboardData(): DashboardData | null {
    return this.dashboardData;
  }

  /**
   * Get active alerts
   */
  public getActiveAlerts(): Alert[] {
    return Array.from(this.alerts.values()).filter(alert => !alert.resolved);
  }

  /**
   * Get all alerts (including resolved ones)
   */
  public getAllAlerts(): Alert[] {
    return Array.from(this.alerts.values()).sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  }

  /**
   * Resolve an alert
   */
  public resolveAlert(alertId: string, reason?: string): boolean {
    const alert = this.alerts.get(alertId);
    if (!alert) {
      return false;
    }

    alert.resolved = true;
    alert.resolvedAt = new Date();
    
    if (reason) {
      alert.actions.push(`Resolved: ${reason}`);
    }

    logger.info(`Alert ${alertId} resolved: ${reason || 'No reason provided'}`);
    this.emit('alert:resolved', { alertId, reason });
    
    return true;
  }

  /**
   * Create a manual alert
   */
  public createAlert(
    type: Alert['type'],
    severity: Alert['severity'],
    message: string,
    affected: Alert['affected'] = {}
  ): string {
    const alert: Alert = {
      id: this.generateAlertId(),
      type,
      severity,
      message,
      timestamp: new Date(),
      affected,
      resolved: false,
      actions: ['Alert created manually'],
    };

    this.alerts.set(alert.id, alert);
    
    logger.warn(`Manual alert created: ${message} (${severity})`);
    this.emit('alert:created', alert);
    
    return alert.id;
  }

  /**
   * Get queue health summary
   */
  public async getQueueHealthSummary(): Promise<{
    healthy: boolean;
    issues: string[];
    recommendations: string[];
  }> {
    const issues: string[] = [];
    const recommendations: string[] = [];

    try {
      const queueStats = await this.queueService.getQueueStats();
      const systemHealth = await this.queueService.getSystemHealth();
      const retryStats = this.retryManager.getRetryStatistics();

      // Check queue backlogs
      for (const queue of queueStats) {
        if (queue.waiting > this.config.alertThresholds.queueBacklog) {
          issues.push(`High backlog in ${queue.queueName}: ${queue.waiting} waiting jobs`);
          recommendations.push(`Increase concurrency for ${queue.queueName} queue`);
        }
      }

      // Check error rates
      const totalJobs = queueStats.reduce((sum, q) => sum + q.totalJobs, 0);
      const failedJobs = queueStats.reduce((sum, q) => sum + q.failed, 0);
      const errorRate = totalJobs > 0 ? failedJobs / totalJobs : 0;
      
      if (errorRate > this.config.alertThresholds.errorRate) {
        issues.push(`High error rate: ${(errorRate * 100).toFixed(1)}%`);
        recommendations.push('Review error logs and implement better error handling');
      }

      // Check Redis health
      if (systemHealth.redis.status !== 'connected') {
        issues.push(`Redis connection issues: ${systemHealth.redis.status}`);
        recommendations.push('Check Redis server status and network connectivity');
      }

      // Check dead letter queue
      if (retryStats.deadLetterJobsCount > this.config.alertThresholds.deadLetterJobs) {
        issues.push(`High number of dead letter jobs: ${retryStats.deadLetterJobsCount}`);
        recommendations.push('Review and recover failed jobs from dead letter queue');
      }

      return {
        healthy: issues.length === 0,
        issues,
        recommendations,
      };

    } catch (error) {
      return {
        healthy: false,
        issues: [`Failed to check queue health: ${error}`],
        recommendations: ['Check monitoring system configuration'],
      };
    }
  }

  /**
   * Export monitoring data
   */
  public async exportData(format: 'json' | 'csv' = 'json', timeRange?: { from: Date; to: Date }): Promise<string> {
    const data = {
      timestamp: new Date(),
      dashboardData: this.dashboardData,
      alerts: this.getAllAlerts(),
      systemHealth: await this.queueService.getSystemHealth(),
      batchStatistics: this.batchManager.getBatchStatistics(),
      retryStatistics: this.retryManager.getRetryStatistics(),
    };

    // Filter by time range if provided
    if (timeRange) {
      data.alerts = data.alerts.filter(alert => 
        alert.timestamp >= timeRange.from && alert.timestamp <= timeRange.to
      );
    }

    if (format === 'json') {
      return JSON.stringify(data, null, 2);
    } else {
      // Convert to CSV format
      return this.convertToCSV(data);
    }
  }

  // Private methods

  private setupExpress(): void {
    this.app.use(express.json());
    this.app.use(express.static('public')); // Serve static files if any

    // Authentication middleware
    if (this.config.dashboard.enableAuth) {
      this.app.use((req: Request, res: Response, next) => {
        const authHeader = req.headers.authorization;
        const token = authHeader && authHeader.split(' ')[1];
        
        if (!token || token !== this.config.dashboard.authToken) {
          return res.status(401).json({ error: 'Unauthorized' });
        }
        
        next();
      });
    }

    // API routes
    this.setupAPIRoutes();
    
    // Dashboard route
    this.app.get('/dashboard', (req: Request, res: Response) => {
      res.send(this.generateDashboardHTML());
    });
  }

  private setupAPIRoutes(): void {
    // Get dashboard data
    this.app.get('/api/dashboard', (req: Request, res: Response) => {
      res.json(this.dashboardData);
    });

    // Get system health
    this.app.get('/api/health', async (req: Request, res: Response) => {
      try {
        const health = await this.queueService.getSystemHealth();
        res.json(health);
      } catch (error) {
        res.status(500).json({ error: 'Failed to get system health' });
      }
    });

    // Get queue statistics
    this.app.get('/api/queues', async (req: Request, res: Response) => {
      try {
        const stats = await this.queueService.getQueueStats();
        res.json(stats);
      } catch (error) {
        res.status(500).json({ error: 'Failed to get queue stats' });
      }
    });

    // Get batch statistics
    this.app.get('/api/batches', (req: Request, res: Response) => {
      const stats = this.batchManager.getBatchStatistics();
      res.json(stats);
    });

    // Get progress snapshot
    this.app.get('/api/progress', async (req: Request, res: Response) => {
      try {
        const snapshot = await this.progressTracker.getCurrentSnapshot();
        res.json(snapshot);
      } catch (error) {
        res.status(500).json({ error: 'Failed to get progress snapshot' });
      }
    });

    // Get alerts
    this.app.get('/api/alerts', (req: Request, res: Response) => {
      const includeResolved = req.query.resolved === 'true';
      const alerts = includeResolved ? this.getAllAlerts() : this.getActiveAlerts();
      res.json(alerts);
    });

    // Resolve alert
    this.app.post('/api/alerts/:id/resolve', (req: Request, res: Response) => {
      const { id } = req.params;
      const { reason } = req.body;
      
      const success = this.resolveAlert(id, reason);
      
      if (success) {
        res.json({ success: true, message: 'Alert resolved' });
      } else {
        res.status(404).json({ error: 'Alert not found' });
      }
    });

    // Create alert
    this.app.post('/api/alerts', (req: Request, res: Response) => {
      const { type, severity, message, affected } = req.body;
      
      const alertId = this.createAlert(type, severity, message, affected);
      
      res.json({ id: alertId, message: 'Alert created' });
    });

    // Export data
    this.app.get('/api/export', async (req: Request, res: Response) => {
      try {
        const format = req.query.format as string || 'json';
        const data = await this.exportData(format as any);
        
        const filename = `queue-monitor-${new Date().toISOString().split('T')[0]}.${format}`;
        
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Type', format === 'json' ? 'application/json' : 'text/csv');
        
        res.send(data);
      } catch (error) {
        res.status(500).json({ error: 'Failed to export data' });
      }
    });

    // Health check endpoint
    this.app.get('/api/healthcheck', async (req: Request, res: Response) => {
      try {
        const health = await this.getQueueHealthSummary();
        res.json(health);
      } catch (error) {
        res.status(500).json({ error: 'Health check failed' });
      }
    });
  }

  private setupBullBoard(): void {
    const serverAdapter = new ExpressAdapter();
    serverAdapter.setBasePath('/admin/queues');

    // Get all queues from the queue service
    const queueAdapters: BullAdapter[] = [];
    
    // This would need to be implemented to get Bull queue instances
    // For now, we'll create a placeholder
    
    createBullBoard({
      queues: queueAdapters,
      serverAdapter,
    });

    this.app.use('/admin/queues', serverAdapter.getRouter());
  }

  private setupEventListeners(): void {
    // Listen to queue events
    this.queueService.on('queue:event', (event: QueueEvent) => {
      this.handleQueueEvent(event);
    });

    // Listen to batch events
    this.batchManager.on('batch:completed', (data) => {
      this.handleBatchEvent('batch_completed', data);
    });

    this.batchManager.on('batch:failed', (data) => {
      this.handleBatchEvent('batch_failed', data);
    });

    // Listen to retry manager events
    this.retryManager.on('circuit_breaker:opened', (data) => {
      this.handleCircuitBreakerEvent('opened', data);
    });

    this.retryManager.on('dead_letter:added', (data) => {
      this.handleDeadLetterEvent('added', data);
    });

    // Listen to progress tracker events
    this.progressTracker.on('snapshot:updated', (snapshot: RealTimeProgressSnapshot) => {
      this.handleProgressUpdate(snapshot);
    });
  }

  private async startDataCollection(): Promise<void> {
    this.updateInterval = setInterval(async () => {
      try {
        await this.updateDashboardData();
      } catch (error) {
        logger.error('Failed to update dashboard data:', error);
      }
    }, this.config.refreshInterval);

    // Initial update
    await this.updateDashboardData();
  }

  private startAlertMonitoring(): void {
    this.alertCheckInterval = setInterval(async () => {
      try {
        await this.checkForAlerts();
      } catch (error) {
        logger.error('Failed to check for alerts:', error);
      }
    }, this.config.refreshInterval);
  }

  private async updateDashboardData(): Promise<void> {
    try {
      const queueStats = await this.queueService.getQueueStats();
      const systemHealth = await this.queueService.getSystemHealth();
      const batchStats = this.batchManager.getBatchStatistics();
      const retryStats = this.retryManager.getRetryStatistics();
      const progressSnapshot = await this.progressTracker.getCurrentSnapshot();
      const allBatches = this.batchManager.getAllBatches();

      // Calculate system overview
      const totalCases = allBatches.reduce((sum, batch) => sum + batch.totalCases, 0);
      const casesProcessed = allBatches.reduce((sum, batch) => sum + batch.chunksCompleted * 100, 0); // Assuming 100 cases per chunk
      const casesInProgress = allBatches.reduce((sum, batch) => 
        sum + batch.chunks.filter(chunk => chunk.status === JobStatus.ACTIVE).length * 100, 0);
      const casesFailed = allBatches.reduce((sum, batch) => sum + batch.chunksFailed * 100, 0);
      
      const overallProgress = totalCases > 0 ? (casesProcessed / totalCases) * 100 : 0;

      // Calculate court progress
      const courtProgress = Object.values(UKCourt).map(court => {
        const courtBatches = allBatches.filter(batch => batch.court === court);
        const courtCases = courtBatches.reduce((sum, batch) => sum + batch.totalCases, 0);
        const courtProcessed = courtBatches.reduce((sum, batch) => sum + batch.chunksCompleted * 100, 0);
        
        return {
          court,
          progress: courtCases > 0 ? (courtProcessed / courtCases) * 100 : 0,
          status: this.getCourtStatus(courtBatches),
          casesProcessed: courtProcessed,
          totalCases: courtCases,
          estimatedCompletion: this.getCourtEstimatedCompletion(courtBatches),
        };
      });

      // Get circuit breaker states
      const circuitBreakers = await Promise.all(
        Object.values(QueueType).map(async queueType => {
          const state = await this.retryManager.getCircuitBreakerState(queueType);
          return {
            queueType,
            state: state.state,
            failureCount: state.failureCount,
            lastFailure: state.lastFailureTime,
          };
        })
      );

      this.dashboardData = {
        timestamp: new Date(),
        systemOverview: {
          totalBatches: batchStats.totalBatches,
          activeBatches: batchStats.activeBatches,
          totalCases,
          casesProcessed,
          casesInProgress,
          casesFailed,
          overallProgress,
          estimatedCompletion: progressSnapshot.overallProgress.estimatedCompletion,
        },
        queueMetrics: queueStats,
        courtProgress,
        performanceMetrics: {
          throughput: progressSnapshot.performanceMetrics.casesPerHour,
          errorRate: progressSnapshot.performanceMetrics.errorRate,
          averageProcessingTime: progressSnapshot.performanceMetrics.averageChunkTime,
          systemResourceUsage: {
            cpuUsage: progressSnapshot.performanceMetrics.systemResourceUsage.cpuUsage,
            memoryUsage: progressSnapshot.performanceMetrics.systemResourceUsage.memoryUsage,
            redisMemory: progressSnapshot.performanceMetrics.systemResourceUsage.redisMemory,
          },
        },
        alerts: this.getActiveAlerts(),
        recentEvents: progressSnapshot.recentEvents,
        circuitBreakers,
        retryStatistics: {
          totalRetries: retryStats.totalRetryAttempts,
          successfulRetries: retryStats.successfulRetries,
          deadLetterJobs: retryStats.deadLetterJobsCount,
          averageRetryCount: retryStats.averageRetryCount,
        },
      };

      this.emit('dashboard:updated', this.dashboardData);

    } catch (error) {
      logger.error('Failed to update dashboard data:', error);
    }
  }

  private async checkForAlerts(): Promise<void> {
    if (!this.dashboardData) return;

    const { queueMetrics, performanceMetrics, retryStatistics, circuitBreakers } = this.dashboardData;

    // Check queue backlogs
    for (const queue of queueMetrics) {
      if (queue.waiting > this.config.alertThresholds.queueBacklog) {
        this.createAutoAlert(
          'queue_backlog',
          'high',
          `High queue backlog: ${queue.queueName} has ${queue.waiting} waiting jobs`,
          { queues: [queue.queueName as QueueType] }
        );
      }
    }

    // Check error rate
    if (performanceMetrics.errorRate > this.config.alertThresholds.errorRate) {
      this.createAutoAlert(
        'error_rate',
        'high',
        `High error rate: ${(performanceMetrics.errorRate * 100).toFixed(1)}%`,
        {}
      );
    }

    // Check dead letter jobs
    if (retryStatistics.deadLetterJobs > this.config.alertThresholds.deadLetterJobs) {
      this.createAutoAlert(
        'dead_letter',
        'medium',
        `High number of dead letter jobs: ${retryStatistics.deadLetterJobs}`,
        {}
      );
    }

    // Check circuit breakers
    const openCircuitBreakers = circuitBreakers.filter(cb => cb.state === 'open');
    if (openCircuitBreakers.length > 0) {
      this.createAutoAlert(
        'circuit_breaker',
        'critical',
        `Circuit breaker(s) open: ${openCircuitBreakers.map(cb => cb.queueType).join(', ')}`,
        { queues: openCircuitBreakers.map(cb => cb.queueType) }
      );
    }
  }

  private createAutoAlert(
    type: Alert['type'],
    severity: Alert['severity'],
    message: string,
    affected: Alert['affected']
  ): void {
    // Check if similar alert already exists
    const existingAlert = Array.from(this.alerts.values()).find(alert => 
      alert.type === type && 
      !alert.resolved && 
      alert.message === message
    );

    if (existingAlert) {
      return; // Don't create duplicate alerts
    }

    this.createAlert(type, severity, message, affected);
  }

  private handleQueueEvent(event: QueueEvent): void {
    // Handle specific queue events that might trigger alerts
    if (event.type === 'job_failed') {
      // Could create alerts based on failure patterns
    }
  }

  private handleBatchEvent(type: string, data: any): void {
    // Handle batch completion/failure events
    if (type === 'batch_failed') {
      this.createAlert(
        'error_rate',
        'high',
        `Batch failed: ${data.batchId} for court ${data.court}`,
        { courts: [data.court] }
      );
    }
  }

  private handleCircuitBreakerEvent(action: string, data: any): void {
    if (action === 'opened') {
      this.createAlert(
        'circuit_breaker',
        'critical',
        `Circuit breaker opened for ${data.queueType}`,
        { queues: [data.queueType] }
      );
    }
  }

  private handleDeadLetterEvent(action: string, data: any): void {
    if (action === 'added') {
      this.createAlert(
        'dead_letter',
        'medium',
        `Job moved to dead letter queue: ${data.jobId}`,
        { queues: [data.queueType] }
      );
    }
  }

  private handleProgressUpdate(snapshot: RealTimeProgressSnapshot): void {
    // Handle progress updates that might trigger alerts
    const errorRate = snapshot.performanceMetrics.errorRate;
    if (errorRate > this.config.alertThresholds.errorRate) {
      this.createAutoAlert(
        'error_rate',
        'high',
        `Error rate exceeds threshold: ${(errorRate * 100).toFixed(1)}%`,
        {}
      );
    }
  }

  private generateAlertId(): string {
    return `alert_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  private getCourtStatus(batches: any[]): string {
    if (batches.length === 0) return 'Not Started';
    
    const allCompleted = batches.every(batch => batch.status === BatchStatus.COMPLETED);
    const anyFailed = batches.some(batch => batch.status === BatchStatus.FAILED);
    const anyActive = batches.some(batch => 
      batch.status === BatchStatus.SCRAPING || 
      batch.status === BatchStatus.PROCESSING
    );

    if (allCompleted) return 'Completed';
    if (anyFailed) return 'Failed';
    if (anyActive) return 'In Progress';
    return 'Queued';
  }

  private getCourtEstimatedCompletion(batches: any[]): Date | undefined {
    const activeBatches = batches.filter(batch => batch.estimatedCompletion);
    if (activeBatches.length === 0) return undefined;

    // Return the latest estimated completion
    return activeBatches.reduce((latest, batch) => {
      return !latest || batch.estimatedCompletion > latest 
        ? batch.estimatedCompletion 
        : latest;
    }, null);
  }

  private generateDashboardHTML(): string {
    // Generate basic HTML dashboard
    // In production, this would be a proper React/Vue/Angular app
    return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${this.config.dashboard.title}</title>
        <style>
            body { font-family: Arial, sans-serif; margin: 0; padding: 20px; background-color: #f5f5f5; }
            .container { max-width: 1200px; margin: 0 auto; }
            .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 20px; border-radius: 8px; margin-bottom: 20px; }
            .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; margin-bottom: 20px; }
            .card { background: white; padding: 20px; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
            .metric { font-size: 2em; font-weight: bold; color: #333; }
            .label { color: #666; margin-bottom: 10px; }
            .alert { padding: 10px; margin: 5px 0; border-radius: 4px; }
            .alert.critical { background-color: #ffebee; border-left: 4px solid #f44336; }
            .alert.high { background-color: #fff3e0; border-left: 4px solid #ff9800; }
            .alert.medium { background-color: #fff9c4; border-left: 4px solid #ffc107; }
            .alert.low { background-color: #e8f5e8; border-left: 4px solid #4caf50; }
            .progress-bar { width: 100%; height: 20px; background-color: #ddd; border-radius: 10px; overflow: hidden; }
            .progress-fill { height: 100%; background: linear-gradient(90deg, #4caf50, #8bc34a); transition: width 0.3s ease; }
            .refresh-btn { background: #667eea; color: white; border: none; padding: 10px 20px; border-radius: 4px; cursor: pointer; }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <h1>${this.config.dashboard.title}</h1>
                <p>Real-time monitoring for LexNovus UK queue processing system</p>
                <button class="refresh-btn" onclick="location.reload()">Refresh</button>
            </div>
            
            <div class="cards">
                <div class="card">
                    <div class="label">System Overview</div>
                    <div id="system-overview">Loading...</div>
                </div>
                
                <div class="card">
                    <div class="label">Queue Status</div>
                    <div id="queue-status">Loading...</div>
                </div>
                
                <div class="card">
                    <div class="label">Court Progress</div>
                    <div id="court-progress">Loading...</div>
                </div>
                
                <div class="card">
                    <div class="label">Alerts</div>
                    <div id="alerts">Loading...</div>
                </div>
            </div>
        </div>

        <script>
            async function loadDashboard() {
                try {
                    const response = await fetch('/api/dashboard');
                    const data = await response.json();
                    
                    updateSystemOverview(data.systemOverview);
                    updateQueueStatus(data.queueMetrics);
                    updateCourtProgress(data.courtProgress);
                    updateAlerts(data.alerts);
                } catch (error) {
                    console.error('Failed to load dashboard data:', error);
                }
            }
            
            function updateSystemOverview(data) {
                const html = \`
                    <div class="metric">\${data.overallProgress.toFixed(1)}%</div>
                    <div>Overall Progress</div>
                    <div class="progress-bar">
                        <div class="progress-fill" style="width: \${data.overallProgress}%"></div>
                    </div>
                    <p>\${data.casesProcessed.toLocaleString()} / \${data.totalCases.toLocaleString()} cases processed</p>
                \`;
                document.getElementById('system-overview').innerHTML = html;
            }
            
            function updateQueueStatus(queues) {
                const html = queues.map(queue => \`
                    <div style="margin-bottom: 10px;">
                        <strong>\${queue.queueName}</strong><br>
                        Active: \${queue.active} | Waiting: \${queue.waiting} | Failed: \${queue.failed}
                    </div>
                \`).join('');
                document.getElementById('queue-status').innerHTML = html || 'No queue data';
            }
            
            function updateCourtProgress(courts) {
                const html = courts.slice(0, 6).map(court => \`
                    <div style="margin-bottom: 15px;">
                        <strong>\${court.court}</strong><br>
                        <div class="progress-bar">
                            <div class="progress-fill" style="width: \${court.progress}%"></div>
                        </div>
                        <small>\${court.progress.toFixed(1)}% - \${court.status}</small>
                    </div>
                \`).join('');
                document.getElementById('court-progress').innerHTML = html || 'No court data';
            }
            
            function updateAlerts(alerts) {
                if (!alerts || alerts.length === 0) {
                    document.getElementById('alerts').innerHTML = '<div style="color: green;">No active alerts</div>';
                    return;
                }
                
                const html = alerts.slice(0, 5).map(alert => \`
                    <div class="alert \${alert.severity}">
                        <strong>\${alert.type}</strong> - \${alert.severity}<br>
                        \${alert.message}
                        <small style="display: block; margin-top: 5px;">
                            \${new Date(alert.timestamp).toLocaleString()}
                        </small>
                    </div>
                \`).join('');
                document.getElementById('alerts').innerHTML = html;
            }
            
            // Load dashboard data
            loadDashboard();
            
            // Auto-refresh every 30 seconds
            setInterval(loadDashboard, 30000);
        </script>
    </body>
    </html>
    `;
  }

  private convertToCSV(data: any): string {
    // Basic CSV conversion - would need to be more sophisticated in production
    const lines = ['Timestamp,Metric,Value'];
    
    if (data.dashboardData) {
      const dash = data.dashboardData;
      lines.push(`${dash.timestamp},TotalBatches,${dash.systemOverview.totalBatches}`);
      lines.push(`${dash.timestamp},ActiveBatches,${dash.systemOverview.activeBatches}`);
      lines.push(`${dash.timestamp},OverallProgress,${dash.systemOverview.overallProgress}`);
      lines.push(`${dash.timestamp},Throughput,${dash.performanceMetrics.throughput}`);
      lines.push(`${dash.timestamp},ErrorRate,${dash.performanceMetrics.errorRate}`);
    }
    
    return lines.join('\n');
  }
}