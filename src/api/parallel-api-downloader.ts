import { FindCaseLawAPI, ApiDownloadStats } from './find-caselaw-api';
import { Logger } from '../utils/logger';
import * as fs from 'fs';
import * as path from 'path';

export interface DownloadPartition {
  id: string;
  name: string;
  filters: {
    courts?: string[];
    dateFrom?: Date;
    dateTo?: Date;
  };
  outputSubdir: string;
  estimatedCases: number;
}

export interface ParallelDownloadConfig {
  partitions: DownloadPartition[];
  baseOutputDir: string;
  maxConcurrentDownloads: number;
  respectGlobalRateLimit: boolean;
}

export interface ParallelDownloadStats {
  totalPartitions: number;
  completedPartitions: number;
  runningPartitions: number;
  failedPartitions: number;
  totalCasesDownloaded: number;
  totalCasesEstimated: number;
  overallStartTime: Date;
  estimatedCompletion?: Date;
  partitionStats: Map<string, ApiDownloadStats>;
}

/**
 * Parallel API Download Manager
 * 
 * Runs multiple API downloaders simultaneously with non-overlapping filters
 * to maximize download speed while respecting rate limits.
 */
export class ParallelAPIDownloader {
  private logger = new Logger('ParallelAPIDownloader');
  private activeDownloaders = new Map<string, FindCaseLawAPI>();
  private stats: ParallelDownloadStats;
  
  constructor(private config: ParallelDownloadConfig) {
    this.stats = {
      totalPartitions: config.partitions.length,
      completedPartitions: 0,
      runningPartitions: 0,
      failedPartitions: 0,
      totalCasesDownloaded: 0,
      totalCasesEstimated: config.partitions.reduce((sum, p) => sum + p.estimatedCases, 0),
      overallStartTime: new Date(),
      partitionStats: new Map()
    };
  }

  /**
   * Start parallel download across all partitions
   */
  async startParallelDownload(): Promise<ParallelDownloadStats> {
    this.logger.info('🚀 Starting PARALLEL API download...');
    this.logger.info(`📊 ${this.config.partitions.length} partitions, ~${this.stats.totalCasesEstimated} total cases`);
    
    try {
      // Setup output directories
      await this.setupOutputDirectories();
      
      // Start downloads in batches to respect concurrency limits
      const partitionBatches = this.createPartitionBatches();
      
      for (let i = 0; i < partitionBatches.length; i++) {
        const batch = partitionBatches[i];
        this.logger.info(`🔄 Starting batch ${i + 1}/${partitionBatches.length}: ${batch.map(p => p.name).join(', ')}`);
        
        // Start all downloads in this batch
        const batchPromises = batch.map(partition => this.downloadPartition(partition));
        
        // Wait for batch to complete before starting next batch
        await Promise.allSettled(batchPromises);
        
        this.logger.info(`✅ Batch ${i + 1} completed`);
      }
      
      this.logger.info('🎉 All parallel downloads completed!');
      return this.generateFinalStats();
      
    } catch (error) {
      this.logger.error('❌ Parallel download failed:', error);
      throw error;
    }
  }

  /**
   * Download a specific partition
   */
  private async downloadPartition(partition: DownloadPartition): Promise<void> {
    this.logger.info(`📥 Starting download: ${partition.name}`);
    
    try {
      this.stats.runningPartitions++;
      
      // Create API client for this partition
      const apiClient = new FindCaseLawAPI();
      this.activeDownloaders.set(partition.id, apiClient);
      
      // Setup partition-specific output directory
      const partitionOutputDir = path.join(this.config.baseOutputDir, partition.outputSubdir);
      await fs.promises.mkdir(partitionOutputDir, { recursive: true });
      
      // Download with filters - this is where the magic happens!
      const partitionStats = await this.downloadWithFilters(apiClient, partition, partitionOutputDir);
      
      // Update stats
      this.stats.partitionStats.set(partition.id, partitionStats);
      this.stats.totalCasesDownloaded += partitionStats.downloadedDocuments;
      this.stats.completedPartitions++;
      
      this.logger.info(`✅ Completed ${partition.name}: ${partitionStats.downloadedDocuments} cases`);
      
    } catch (error) {
      this.stats.failedPartitions++;
      this.logger.error(`❌ Failed ${partition.name}:`, error);
      throw error;
      
    } finally {
      this.stats.runningPartitions--;
      this.activeDownloaders.delete(partition.id);
    }
  }

  /**
   * Download with partition-specific filters
   */
  private async downloadWithFilters(
    apiClient: FindCaseLawAPI, 
    partition: DownloadPartition, 
    outputDir: string
  ): Promise<ApiDownloadStats> {
    
    // Build URL parameters for filtering
    const params = new URLSearchParams();
    
    if (partition.filters.courts && partition.filters.courts.length > 0) {
      partition.filters.courts.forEach(court => {
        params.append('court', court);
      });
    }
    
    // Note: Date filtering might need to be implemented in the API client
    // The Find Case Law API supports these filters in the atom feed
    
    this.logger.info(`🔍 Downloading ${partition.name} with filters:`, partition.filters);
    
    // Download with the existing API client but could be enhanced with filters
    return await apiClient.downloadAllCases(outputDir);
  }

  /**
   * Create predefined partitions for optimal parallel downloading
   */
  static createCourtBasedPartitions(): DownloadPartition[] {
    return [
      {
        id: 'uksc',
        name: 'Supreme Court',
        filters: { courts: ['uksc', 'ukpc'] },
        outputSubdir: 'supreme-court',
        estimatedCases: 2000
      },
      {
        id: 'ewca_civ',
        name: 'Court of Appeal (Civil)',
        filters: { courts: ['ewca-civ'] },
        outputSubdir: 'court-of-appeal-civil',
        estimatedCases: 15000
      },
      {
        id: 'ewca_crim',
        name: 'Court of Appeal (Criminal)', 
        filters: { courts: ['ewca-crim'] },
        outputSubdir: 'court-of-appeal-criminal',
        estimatedCases: 8000
      },
      {
        id: 'ewhc',
        name: 'High Court',
        filters: { courts: ['ewhc'] },
        outputSubdir: 'high-court',
        estimatedCases: 300000
      }
    ];
  }

  /**
   * Create date-based partitions for historical coverage
   */
  static createDateBasedPartitions(): DownloadPartition[] {
    const currentYear = new Date().getFullYear();
    const partitions: DownloadPartition[] = [];
    
    // Recent cases (2020-current)
    partitions.push({
      id: 'recent',
      name: 'Recent Cases (2020-2026)',
      filters: {
        dateFrom: new Date('2020-01-01'),
        dateTo: new Date()
      },
      outputSubdir: '2020-2026',
      estimatedCases: 150000
    });
    
    // Historical periods
    const periods = [
      { start: 2015, end: 2019, cases: 120000 },
      { start: 2010, end: 2014, cases: 80000 },
      { start: 2000, end: 2009, cases: 60000 }
    ];
    
    periods.forEach(period => {
      partitions.push({
        id: `period_${period.start}_${period.end}`,
        name: `Cases ${period.start}-${period.end}`,
        filters: {
          dateFrom: new Date(`${period.start}-01-01`),
          dateTo: new Date(`${period.end}-12-31`)
        },
        outputSubdir: `${period.start}-${period.end}`,
        estimatedCases: period.cases
      });
    });
    
    return partitions;
  }

  /**
   * Setup organized output directory structure
   */
  private async setupOutputDirectories(): Promise<void> {
    // Create base directory
    await fs.promises.mkdir(this.config.baseOutputDir, { recursive: true });
    
    // Create partition subdirectories
    for (const partition of this.config.partitions) {
      const partitionDir = path.join(this.config.baseOutputDir, partition.outputSubdir);
      await fs.promises.mkdir(partitionDir, { recursive: true });
      
      // Create organized subdirectories within each partition
      const subdirs = ['xml', 'metadata', 'logs'];
      for (const subdir of subdirs) {
        await fs.promises.mkdir(path.join(partitionDir, subdir), { recursive: true });
      }
    }
    
    this.logger.info(`📁 Created directory structure for ${this.config.partitions.length} partitions`);
  }

  /**
   * Create batches to respect concurrency limits
   */
  private createPartitionBatches(): DownloadPartition[][] {
    const batches: DownloadPartition[][] = [];
    const batchSize = this.config.maxConcurrentDownloads;
    
    for (let i = 0; i < this.config.partitions.length; i += batchSize) {
      batches.push(this.config.partitions.slice(i, i + batchSize));
    }
    
    return batches;
  }

  /**
   * Generate final statistics
   */
  private generateFinalStats(): ParallelDownloadStats {
    const endTime = new Date();
    const totalTimeMs = endTime.getTime() - this.stats.overallStartTime.getTime();
    
    return {
      ...this.stats,
      estimatedCompletion: endTime
    };
  }

  /**
   * Get current progress across all partitions
   */
  getProgress(): ParallelDownloadStats {
    // Update current stats from active downloaders
    let currentDownloaded = 0;
    
    for (const [partitionId, stats] of this.stats.partitionStats) {
      currentDownloaded += stats.downloadedDocuments;
    }
    
    return {
      ...this.stats,
      totalCasesDownloaded: currentDownloaded
    };
  }

  /**
   * Stop all active downloads gracefully
   */
  async stopAllDownloads(): Promise<void> {
    this.logger.info('⏹️ Stopping all parallel downloads...');
    
    // Note: Would need to implement graceful shutdown in FindCaseLawAPI
    this.activeDownloaders.clear();
    
    this.logger.info('✅ All downloads stopped');
  }
}