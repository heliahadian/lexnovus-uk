/**
 * Production Batch Scraper Integration Demo
 * 
 * Demonstrates the complete batch scraping system with:
 * - 60 concurrent workers
 * - Court-specific rate limiting
 * - Circuit breaker resilience
 * - Progress tracking and monitoring
 * - Error recovery and retries
 */

import { BatchScraperService } from '../services/batch-scraper-service';
import { UKCourt } from '../scraper/types';
import { Logger } from '../utils/logger';
import { performance } from 'perf_hooks';

interface DemoConfig {
  courts: UKCourt[];
  casesPerCourt: number;
  chunkSize: number;
  maxWorkers: number;
  demoMode: 'full' | 'test' | 'monitor';
  outputFile?: string;
}

class BatchScraperDemo {
  private readonly logger: Logger;
  private batchService?: BatchScraperService;
  private startTime = 0;
  private progressInterval?: NodeJS.Timeout;
  private metricsInterval?: NodeJS.Timeout;

  constructor() {
    this.logger = new Logger('BatchScraperDemo');
  }

  /**
   * Run the complete batch scraping demonstration
   */
  async run(config: DemoConfig): Promise<void> {
    this.logger.info('='.repeat(80));
    this.logger.info('🚀 LexNovus UK Production Batch Scraper Demo');
    this.logger.info('='.repeat(80));
    
    this.printConfiguration(config);
    
    try {
      this.startTime = performance.now();
      
      // Initialize batch scraper service
      this.batchService = new BatchScraperService();
      this.setupEventHandlers();
      
      if (config.demoMode === 'monitor') {
        await this.runMonitoringDemo();
      } else {
        await this.runScrapingDemo(config);
      }
      
    } catch (error) {
      this.logger.error(`Demo failed: ${error}`);
      throw error;
    } finally {
      await this.cleanup();
    }
  }

  /**
   * Run the actual scraping demonstration
   */
  private async runScrapingDemo(config: DemoConfig): Promise<void> {
    if (!this.batchService) throw new Error('Batch service not initialized');

    this.logger.info('\n📊 Starting batch scraping operation...');
    
    // Configure batch scraping options
    const batchOptions = {
      courts: config.courts,
      casesPerCourt: config.casesPerCourt,
      chunkSize: config.chunkSize,
      maxConcurrentWorkers: config.maxWorkers,
      dateRanges: this.buildDateRanges(config.courts)
    };

    // Start monitoring
    this.startMonitoring();

    try {
      const results = await this.batchService.scrapeBatch(batchOptions);
      
      this.logger.info('\n✅ Batch scraping completed successfully!');
      this.printResults(results);
      
      if (config.outputFile) {
        await this.saveResults(results, config.outputFile);
      }
      
    } catch (error) {
      this.logger.error(`Batch scraping failed: ${error}`);
      throw error;
    } finally {
      this.stopMonitoring();
    }
  }

  /**
   * Run monitoring demonstration
   */
  private async runMonitoringDemo(): Promise<void> {
    this.logger.info('\n📈 Running monitoring demonstration...');
    this.logger.info('This will simulate various scenarios and show monitoring capabilities');

    // Simulate different scenarios
    await this.simulateScenarios();
  }

  /**
   * Setup event handlers for comprehensive monitoring
   */
  private setupEventHandlers(): void {
    if (!this.batchService) return;

    // Progress tracking
    this.batchService.on('progress', (update) => {
      const { progress } = update;
      this.logger.info(
        `📈 Progress: ${progress.percentage.toFixed(1)}% ` +
        `(${progress.current}/${progress.total}) - ${progress.stage}`
      );
    });

    // Batch events
    this.batchService.on('batchCompleted', (results) => {
      this.logger.info(`🎉 Batch completed: ${results.batchId}`);
    });

    this.batchService.on('batchFailed', ({ batchId, error }) => {
      this.logger.error(`❌ Batch failed: ${batchId} - ${error}`);
    });

    // Court processing events
    this.batchService.on('courtCompleted', ({ court, result }) => {
      this.logger.info(
        `⚖️  Court ${court} completed: ${result.scrapedCases}/${result.targetCases} ` +
        `(${(result.successRate * 100).toFixed(1)}%)`
      );
    });

    this.batchService.on('courtFailed', ({ court, error }) => {
      this.logger.error(`❌ Court ${court} failed: ${error}`);
    });

    // Chunk processing events
    this.batchService.on('chunkError', ({ chunk, error }) => {
      this.logger.warn(`⚠️  Chunk error: ${chunk.chunkId} - ${error.error}`);
    });

    // Worker events
    this.batchService.on('workerError', (error) => {
      this.logger.error(`🔧 Worker error: ${error}`);
    });

    // Circuit breaker events
    this.batchService.on('circuitBreakerStateChange', (state) => {
      this.logger.warn(`🔗 Circuit breaker state: ${state}`);
    });
  }

  /**
   * Start monitoring intervals
   */
  private startMonitoring(): void {
    // Progress monitoring every 10 seconds
    this.progressInterval = setInterval(() => {
      this.logSystemStatus();
    }, 10000);

    // Detailed metrics every 30 seconds
    this.metricsInterval = setInterval(() => {
      this.logDetailedMetrics();
    }, 30000);
  }

  /**
   * Stop monitoring intervals
   */
  private stopMonitoring(): void {
    if (this.progressInterval) {
      clearInterval(this.progressInterval);
      this.progressInterval = undefined;
    }
    
    if (this.metricsInterval) {
      clearInterval(this.metricsInterval);
      this.metricsInterval = undefined;
    }
  }

  /**
   * Log current system status
   */
  private logSystemStatus(): void {
    if (!this.batchService) return;

    const elapsed = performance.now() - this.startTime;
    const stats = this.batchService.getStats();
    
    this.logger.info('📊 System Status:');
    this.logger.info(`   Runtime: ${(elapsed / 1000).toFixed(1)}s`);
    this.logger.info(`   Average cases/sec: ${stats.averageCasesPerSecond.toFixed(2)}`);
    this.logger.info(`   Peak workers: ${stats.peakConcurrentWorkers}`);
    this.logger.info(`   Total retries: ${stats.totalRetries}`);
    this.logger.info(`   Circuit breaker trips: ${stats.circuitBreakerTrips}`);
  }

  /**
   * Log detailed metrics
   */
  private logDetailedMetrics(): void {
    if (!this.batchService) return;

    this.logger.info('🔍 Detailed Metrics:');
    
    // This would be implemented with actual worker pool and rate limiter access
    this.logger.info('   Worker Pool: [Metrics would be displayed here]');
    this.logger.info('   Rate Limiter: [Court-specific limits and usage]');
    this.logger.info('   Circuit Breaker: [Current state and history]');
  }

  /**
   * Build date ranges for courts
   */
  private buildDateRanges(courts: UKCourt[]): { [court: string]: { from: Date; to: Date } } {
    const ranges: { [court: string]: { from: Date; to: Date } } = {};
    
    // Different date ranges based on court priority
    const highPriorityCourts = [UKCourt.UKSC, UKCourt.EWCA_CIV, UKCourt.EWCA_CRIM];
    
    courts.forEach(court => {
      if (highPriorityCourts.includes(court)) {
        // High priority courts: recent cases (last 2 years)
        ranges[court] = {
          from: new Date('2022-01-01'),
          to: new Date()
        };
      } else {
        // Standard courts: broader range (last 3 years)
        ranges[court] = {
          from: new Date('2021-01-01'),
          to: new Date()
        };
      }
    });

    return ranges;
  }

  /**
   * Simulate various scenarios for demonstration
   */
  private async simulateScenarios(): Promise<void> {
    this.logger.info('\n🎭 Simulating various scenarios:');
    
    // Scenario 1: Normal operation
    this.logger.info('1️⃣  Normal operation scenario');
    await this.delay(2000);
    
    // Scenario 2: Rate limiting
    this.logger.info('2️⃣  Rate limiting scenario');
    await this.delay(2000);
    
    // Scenario 3: Circuit breaker trip
    this.logger.info('3️⃣  Circuit breaker trip scenario');
    await this.delay(2000);
    
    // Scenario 4: Recovery and scale-up
    this.logger.info('4️⃣  Recovery and scale-up scenario');
    await this.delay(2000);
    
    this.logger.info('✅ All scenarios completed');
  }

  /**
   * Print configuration details
   */
  private printConfiguration(config: DemoConfig): void {
    this.logger.info('⚙️  Configuration:');
    this.logger.info(`   Courts: ${config.courts.join(', ')}`);
    this.logger.info(`   Cases per court: ${config.casesPerCourt.toLocaleString()}`);
    this.logger.info(`   Total target cases: ${(config.courts.length * config.casesPerCourt).toLocaleString()}`);
    this.logger.info(`   Chunk size: ${config.chunkSize}`);
    this.logger.info(`   Max workers: ${config.maxWorkers}`);
    this.logger.info(`   Demo mode: ${config.demoMode}`);
    
    if (config.outputFile) {
      this.logger.info(`   Output file: ${config.outputFile}`);
    }
  }

  /**
   * Print final results
   */
  private printResults(results: any): void {
    const elapsed = performance.now() - this.startTime;
    
    this.logger.info('\n📋 Final Results:');
    this.logger.info('=' .repeat(50));
    this.logger.info(`Batch ID: ${results.batchId}`);
    this.logger.info(`Total runtime: ${(elapsed / 1000 / 60).toFixed(1)} minutes`);
    this.logger.info(`Target cases: ${results.totalCasesTargeted.toLocaleString()}`);
    this.logger.info(`Scraped cases: ${results.totalCasesScraped.toLocaleString()}`);
    this.logger.info(`Success rate: ${(results.successRate * 100).toFixed(1)}%`);
    this.logger.info(`Processing rate: ${results.stats.averageCasesPerSecond.toFixed(2)} cases/second`);
    this.logger.info(`Peak concurrent workers: ${results.stats.peakConcurrentWorkers}`);
    this.logger.info(`Total retries: ${results.stats.totalRetries}`);
    this.logger.info(`Circuit breaker trips: ${results.stats.circuitBreakerTrips}`);
    
    this.logger.info('\n📊 Court-specific results:');
    results.courtResults.forEach((courtResult: any) => {
      this.logger.info(
        `  ${courtResult.court}: ${courtResult.scrapedCases}/${courtResult.targetCases} ` +
        `(${(courtResult.successRate * 100).toFixed(1)}%) - ` +
        `${courtResult.chunksProcessed}/${courtResult.totalChunks} chunks`
      );
    });
    
    if (results.errors.length > 0) {
      this.logger.info(`\n⚠️  Total errors encountered: ${results.errors.length}`);
      this.logger.info('Top error types:');
      
      const errorCounts = new Map();
      results.errors.forEach((error: any) => {
        const count = errorCounts.get(error.error) || 0;
        errorCounts.set(error.error, count + 1);
      });
      
      Array.from(errorCounts.entries())
        .sort(([,a], [,b]) => b - a)
        .slice(0, 5)
        .forEach(([error, count]) => {
          this.logger.info(`  ${error}: ${count} occurrences`);
        });
    }
  }

  /**
   * Save results to file
   */
  private async saveResults(results: any, filename: string): Promise<void> {
    const fs = await import('fs');
    const path = await import('path');
    
    const outputPath = path.resolve(filename);
    const jsonResults = JSON.stringify(results, null, 2);
    
    fs.writeFileSync(outputPath, jsonResults, 'utf8');
    this.logger.info(`💾 Results saved to: ${outputPath}`);
  }

  /**
   * Cleanup resources
   */
  private async cleanup(): void {
    this.stopMonitoring();
    
    if (this.batchService) {
      // Service cleanup would be handled internally
      this.batchService = undefined;
    }
    
    this.logger.info('🧹 Cleanup completed');
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

/**
 * Main execution function
 */
async function main(): Promise<void> {
  const demo = new BatchScraperDemo();
  
  // Parse command line arguments
  const args = process.argv.slice(2);
  const demoMode = (args[0] as any) || 'test';
  
  // Configure demo based on mode
  let config: DemoConfig;
  
  switch (demoMode) {
    case 'full':
      config = {
        courts: [
          UKCourt.UKSC,
          UKCourt.EWCA_CIV,
          UKCourt.EWCA_CRIM,
          UKCourt.EWHC_KB,
          UKCourt.EWHC_CH,
          UKCourt.EWHC_FAM
        ],
        casesPerCourt: 2000,
        chunkSize: 100,
        maxWorkers: 60,
        demoMode: 'full',
        outputFile: 'batch-scraping-results.json'
      };
      break;
      
    case 'monitor':
      config = {
        courts: [],
        casesPerCourt: 0,
        chunkSize: 0,
        maxWorkers: 0,
        demoMode: 'monitor'
      };
      break;
      
    default: // test
      config = {
        courts: [UKCourt.UKSC, UKCourt.EWCA_CIV],
        casesPerCourt: 50,
        chunkSize: 10,
        maxWorkers: 10,
        demoMode: 'test',
        outputFile: 'test-results.json'
      };
  }
  
  try {
    await demo.run(config);
    console.log('\n🎉 Demo completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error(`\n❌ Demo failed: ${error}`);
    process.exit(1);
  }
}

// Run if called directly
if (require.main === module) {
  main().catch(console.error);
}

export { BatchScraperDemo, DemoConfig };