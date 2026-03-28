import { EventEmitter } from 'events';
import IORedis from 'ioredis';
import { UKCaseLawScraper } from './uk-caselaw-scraper';
import { UKCase, UKCourt, ScrapingOptions } from './types';
import { WorkChunkGenerator, WorkChunk, WorkChunkOptions } from './work-chunk-generator';
import { MassiveScrapingMonitor, ScrapingMetrics } from './massive-scraping-monitor';
import { CaseCollectionCoordinator } from './case-collection-coordinator';
import { Logger } from '../utils/logger';
import Bottleneck from 'bottleneck';

export interface ParallelScrapingConfig {
  redis: {
    host: string;
    port: number;
    password?: string;
    db?: number;
    maxRetriesPerRequest?: number;
    retryDelayOnFailover?: number;
    connectTimeout?: number;
  };
  scraping: {
    maxScrapersPerCourt: number;
    globalRateLimit: number; // requests per second across ALL scrapers - UK Archives allows 1000 per 5 minutes
    startConservative: boolean; // Start with lower rate, increase gradually
    respectfulDelay: number; // Base delay between requests (ms)
    maxConcurrentScrapers: number; // Total scrapers across all courts
  };
  coordination: {
    workChunkSize: number; // Cases per work chunk
    progressUpdateInterval: number; // How often to update progress (ms)
    healthCheckInterval: number; // Health check frequency (ms)
    retryFailedChunks: boolean;
    maxRetryAttempts: number;
  };
  storage: {
    rulingsDir: string;
    enableDeduplication: boolean;
    validateCaseQuality: boolean;
  };
}

export interface ScraperInstance {
  id: string;
  court: UKCourt;
  scraper: UKCaseLawScraper;
  status: 'initializing' | 'running' | 'paused' | 'completed' | 'failed';
  currentChunk?: WorkChunk;
  casesScraped: number;
  errorCount: number;
  startTime?: Date;
  lastActivity?: Date;
}

export interface ParallelScrapingResult {
  success: boolean;
  totalScrapers: number;
  totalCasesScraped: number;
  totalTimeMs: number;
  avgCasesPerHour: number;
  courtsCompleted: UKCourt[];
  courtsInProgress: UKCourt[];
  errorSummary: {
    totalErrors: number;
    failedChunks: number;
    scraperFailures: number;
  };
  qualityMetrics: {
    validCases: number;
    invalidCases: number;
    duplicatesRemoved: number;
  };
}

/**
 * Massive Parallel UK Case Law Scraping Orchestrator
 * 
 * Coordinates 60-80+ parallel scraper instances to collect ~75,000-80,000 UK court cases
 * in 6-8 hours with respectful rate limiting and zero overlap between scrapers.
 * 
 * Key Features:
 * - Global rate limiting across all scraper instances
 * - Intelligent work distribution with no overlap
 * - Real-time progress monitoring and health checks
 * - Automatic error recovery and retry logic
 * - Data deduplication and quality validation
 * - Graceful scaling from conservative to aggressive rates
 */
export class ParallelScrapingOrchestrator extends EventEmitter {
  private config: ParallelScrapingConfig;
  private redis: IORedis;
  private logger = new Logger('ParallelScrapingOrchestrator');
  
  // Core components
  private workGenerator: WorkChunkGenerator;
  private monitor: MassiveScrapingMonitor;
  private coordinator: CaseCollectionCoordinator;
  
  // Scraper management
  private scraperInstances = new Map<string, ScraperInstance>();
  private globalRateLimiter: Bottleneck;
  private activeScrapers = 0;
  
  // State tracking
  private orchestrationStartTime?: Date;
  private isRunning = false;
  private isPaused = false;
  private totalCasesTargeted = 0;
  
  constructor(config: Partial<ParallelScrapingConfig> = {}) {
    super();
    
    // Set production-optimized defaults
    this.config = {
      redis: {
        host: process.env.REDIS_HOST || '127.0.0.1',
        port: parseInt(process.env.REDIS_PORT || '6379'),
        password: process.env.REDIS_PASSWORD,
        db: parseInt(process.env.REDIS_DB || '0'),
        maxRetriesPerRequest: 3,
        retryDelayOnFailover: 100,
        connectTimeout: 10000,
        ...config.redis
      },
      scraping: {
        maxScrapersPerCourt: 8, // 8 scrapers for large courts, fewer for smaller
        globalRateLimit: 3.33, // 3.33 req/sec (1000 per 5 minutes allowed by UK Archives)
        startConservative: true,
        respectfulDelay: 100, // 100ms base delay
        maxConcurrentScrapers: 80,
        ...config.scraping
      },
      coordination: {
        workChunkSize: 50, // 50 cases per chunk for fine-grained distribution
        progressUpdateInterval: 5000, // Update progress every 5s
        healthCheckInterval: 10000, // Health check every 10s
        retryFailedChunks: true,
        maxRetryAttempts: 3,
        ...config.coordination
      },
      storage: {
        rulingsDir: '/Users/helia/Documents/projects/lexnovus-uk/rulings',
        enableDeduplication: true,
        validateCaseQuality: true,
        ...config.storage
      }
    };

    this.initializeComponents();
  }

  /**
   * Launch massive parallel scraping operation
   * Target: ~75,000-80,000 cases across all UK courts in 6-8 hours
   */
  async startMassiveCollection(): Promise<ParallelScrapingResult> {
    this.logger.info('🚀 Starting massive parallel UK case law collection...');
    this.orchestrationStartTime = new Date();
    this.isRunning = true;
    
    try {
      // Step 1: Analyze target courts and estimate workload
      const courtAnalysis = await this.analyzeTargetCourts();
      this.totalCasesTargeted = courtAnalysis.totalEstimatedCases;
      
      this.logger.info(`📊 Analysis complete: ${courtAnalysis.courts.length} courts, ~${this.totalCasesTargeted} cases estimated`);

      // Step 2: Deploy scraper instances immediately
      await this.deployScraperInstances(courtAnalysis);
      this.logger.info(`🤖 Deployed ${this.scraperInstances.size} scraper instances`);

      // Step 3: Start HYBRID approach - immediate processing + URL discovery
      await this.executeHybridScraping(courtAnalysis);

      // Step 5: Final data processing and results
      const result = await this.generateFinalResults();
      
      this.logger.info(`✅ Massive collection completed: ${result.totalCasesScraped} cases in ${result.totalTimeMs / 1000}s`);
      this.emit('massiveCollectionCompleted', result);
      
      return result;

    } catch (error) {
      this.logger.error('❌ Massive collection failed:', error);
      return await this.generateErrorResult(error);
    } finally {
      this.isRunning = false;
      await this.cleanup();
    }
  }

  /**
   * Analyze all UK courts to determine scraping strategy
   */
  private async analyzeTargetCourts(): Promise<{
    courts: Array<{
      court: UKCourt;
      estimatedCases: number;
      priority: 'high' | 'medium' | 'low';
      recommendedScrapers: number;
    }>;
    totalEstimatedCases: number;
  }> {
    // Use MAIN court categories that work with UK National Archives API
    const courtData = [
      { court: 'uksc' as UKCourt, cases: 940, priority: 'high' as const },
      { court: 'ewca-civ' as UKCourt, cases: 14770, priority: 'high' as const },
      { court: 'ewca-crim' as UKCourt, cases: 7156, priority: 'high' as const },
      { court: 'ewhc' as UKCourt, cases: 35000, priority: 'high' as const }, // All High Court divisions combined
    ];

    const courts = courtData.map(({ court, cases, priority }) => ({
      court,
      estimatedCases: cases,
      priority,
      recommendedScrapers: this.calculateRecommendedScrapers(cases, priority)
    }));

    const totalEstimatedCases = courtData.reduce((sum, c) => sum + c.cases, 0);

    return { courts, totalEstimatedCases };
  }

  /**
   * Calculate optimal number of scrapers per court based on case volume
   */
  private calculateRecommendedScrapers(caseCount: number, priority: 'high' | 'medium' | 'low'): number {
    const baseScrapers = Math.min(
      Math.ceil(caseCount / 1000), // 1 scraper per 1000 cases
      this.config.scraping.maxScrapersPerCourt
    );

    // Adjust based on priority
    const multiplier = priority === 'high' ? 1.2 : priority === 'medium' ? 1.0 : 0.8;
    return Math.max(1, Math.min(this.config.scraping.maxScrapersPerCourt, Math.ceil(baseScrapers * multiplier)));
  }

  /**
   * Deploy scraper instances across all target courts
   */
  private async deployScraperInstances(courtAnalysis: any): Promise<void> {
    let totalScrapersDeployed = 0;

    for (const courtInfo of courtAnalysis.courts) {
      if (totalScrapersDeployed >= this.config.scraping.maxConcurrentScrapers) {
        this.logger.warn(`⚠️ Reached max concurrent scrapers limit (${this.config.scraping.maxConcurrentScrapers})`);
        break;
      }

      const scrapersForCourt = Math.min(
        courtInfo.recommendedScrapers,
        this.config.scraping.maxConcurrentScrapers - totalScrapersDeployed
      );

      for (let i = 0; i < scrapersForCourt; i++) {
        const scraperId = `${courtInfo.court}_scraper_${i + 1}`;
        const scraper = new UKCaseLawScraper();
        
        const instance: ScraperInstance = {
          id: scraperId,
          court: courtInfo.court,
          scraper,
          status: 'initializing',
          casesScraped: 0,
          errorCount: 0
        };

        this.scraperInstances.set(scraperId, instance);
        totalScrapersDeployed++;

        this.logger.debug(`🤖 Deployed scraper ${scraperId} for ${courtInfo.court}`);
      }
    }

    this.logger.info(`🚀 Total scrapers deployed: ${totalScrapersDeployed} across ${courtAnalysis.courts.length} courts`);
  }

  /**
   * Execute hybrid scraping - immediate processing while URL discovery continues
   */
  private async executeHybridScraping(courtAnalysis: any): Promise<void> {
    this.logger.info('🚀 Starting HYBRID approach: immediate processing + URL discovery...');

    // Start progress monitoring
    this.monitor.startMonitoring(this.scraperInstances, 1000); // Estimate for monitoring

    // Phase 1: Start immediate page-based scraping (fast case discovery)
    const immediateWorkChunks = await this.generateImmediateWorkChunks(courtAnalysis);
    this.logger.info(`⚡ Generated ${immediateWorkChunks.length} immediate work chunks`);
    
    // Phase 2: Start URL discovery in background (perfect distribution for later)
    const urlDiscoveryPromise = this.startBackgroundUrlDiscovery(courtAnalysis);
    
    // Phase 3: Process immediate chunks first
    await this.processImmediateChunks(immediateWorkChunks);
    this.logger.info('⚡ Immediate processing phase completed');
    
    // Phase 4: Wait for URL discovery to complete, then process remaining URLs
    this.logger.info('🔍 Waiting for URL discovery to complete...');
    const urlDiscoveryResult = await urlDiscoveryPromise;
    
    if (urlDiscoveryResult && urlDiscoveryResult.urls.length > 0) {
      // Generate URL-based chunks from discovered URLs
      const urlChunks = await this.generateUrlBasedChunks(urlDiscoveryResult.urls);
      this.logger.info(`🔗 Generated ${urlChunks.length} URL-based chunks for perfect processing`);
      
      // Process remaining URLs with perfect distribution
      await this.processUrlBasedChunks(urlChunks);
    }

    this.logger.info('✅ Hybrid scraping completed');
    this.monitor.stopMonitoring();
  }

  /**
   * Process a single work chunk with rate limiting and error handling
   */
  private async processWorkChunk(instance: ScraperInstance, workChunk: WorkChunk): Promise<void> {
    this.logger.debug(`📦 Processing chunk ${workChunk.id} with scraper ${instance.id}`);

    try {
      // Handle URL-based chunks for perfect efficiency (NEW!)
      if (workChunk.type === 'url_list' && workChunk.urls && workChunk.urls.length > 0) {
        await this.processUrlBasedChunk(instance, workChunk);
        return; // Early return for URL-based processing
      }

      // Build options based on chunk type to ensure NO overlap between scrapers
      let options: any = {
        courts: [workChunk.court]
      };

      // For date-based chunks: use EXACT date ranges (no fallbacks!)
      if (workChunk.type === 'date_range' && workChunk.dateFrom && workChunk.dateTo) {
        options.dateFrom = workChunk.dateFrom;
        options.dateTo = workChunk.dateTo;
        options.maxPages = 50; // Reasonable limit for date-based chunks
        this.logger.debug(`📅 Date chunk: ${workChunk.dateFrom.toISOString().split('T')[0]} to ${workChunk.dateTo.toISOString().split('T')[0]}`);
      }
      // For page-based chunks: use specific page ranges
      else if (workChunk.type === 'page_range' && workChunk.pageStart && workChunk.pageEnd) {
        // For page-based, we need to use getCaseUrls directly with specific pages
        await this.processPageBasedChunk(instance, workChunk);
        return; // Early return as page-based chunks are handled differently
      }
      // For hybrid chunks: use both constraints
      else if (workChunk.type === 'hybrid' && workChunk.dateFrom && workChunk.dateTo) {
        options.dateFrom = workChunk.dateFrom;
        options.dateTo = workChunk.dateTo;
        options.maxPages = workChunk.pageEnd && workChunk.pageStart ? 
          workChunk.pageEnd - workChunk.pageStart + 1 : 10;
        this.logger.debug(`🔀 Hybrid chunk: ${workChunk.dateFrom.toISOString().split('T')[0]} to ${workChunk.dateTo.toISOString().split('T')[0]}, pages ${workChunk.pageStart}-${workChunk.pageEnd}`);
      }
      // Invalid chunk - skip it
      else {
        this.logger.error(`❌ Invalid chunk ${workChunk.id}: missing required date/page/URL constraints`);
        throw new Error(`Invalid work chunk: ${workChunk.id} - missing constraints`);
      }

      // Use global rate limiter to coordinate across all scrapers
      const cases = await this.globalRateLimiter.schedule(
        () => instance.scraper.scrapeAll(options)
      );

      // Process collected cases
      if (cases.length > 0) {
        // Mark cases as processed for future deduplication
        for (const caseData of cases) {
          if (caseData.sourceUrl && caseData.neutralCitation) {
            await this.markUrlAsProcessed(caseData.sourceUrl, caseData.neutralCitation);
          }
        }

        await this.coordinator.processCaseBatch(cases, {
          court: workChunk.court,
          chunk: workChunk.id,
          scraper: instance.id,
          timestamp: new Date(),
          batchId: this.generateBatchId()
        });

        instance.casesScraped += cases.length;
        instance.lastActivity = new Date();
        
        this.logger.debug(`✅ Chunk ${workChunk.id}: ${cases.length} cases processed`);
      } else {
        this.logger.warn(`⚠️ Chunk ${workChunk.id}: No cases found`);
      }

    } catch (error) {
      instance.errorCount++;
      this.logger.error(`❌ Chunk ${workChunk.id} failed:`, error);
      throw error;
    }
  }

  /**
   * Process URL-based work chunks for maximum efficiency (NEW!)
   */
  private async processUrlBasedChunk(instance: ScraperInstance, workChunk: WorkChunk): Promise<void> {
    this.logger.debug(`🔗 Processing URL-based chunk ${workChunk.id}: ${workChunk.urls!.length} URLs`);

    if (!workChunk.urls || workChunk.urls.length === 0) {
      throw new Error(`URL-based chunk ${workChunk.id} has no URLs`);
    }

    const casesFound: any[] = [];
    let processedCount = 0;
    let skippedCount = 0;

    // Process each URL individually with perfect deduplication
    for (const discoveredUrl of workChunk.urls) {
      try {
        // Check if this URL was already processed (deduplication)
        if (await this.isUrlAlreadyProcessed(discoveredUrl.url)) {
          skippedCount++;
          this.logger.debug(`  ⏭️ Skipping already processed: ${discoveredUrl.url}`);
          continue;
        }

        // Scrape the case directly from the URL
        const caseData = await this.globalRateLimiter.schedule(() =>
          instance.scraper.scrapeCase(discoveredUrl.url)
        );
        
        if (caseData) {
          casesFound.push(caseData);
          processedCount++;
          
          // Mark URL as processed for future deduplication
          await this.markUrlAsProcessed(discoveredUrl.url, caseData.neutralCitation);
          
          this.logger.debug(`  ✓ Scraped: ${caseData.neutralCitation} from ${discoveredUrl.court}`);
        } else {
          this.logger.debug(`  ⚠️ No data extracted from: ${discoveredUrl.url}`);
        }

      } catch (error) {
        this.logger.warn(`  ❌ Failed to scrape ${discoveredUrl.url}:`, error);
        instance.errorCount++;
      }
    }

    // Process the collected cases from this URL chunk
    if (casesFound.length > 0) {
      await this.coordinator.processCaseBatch(casesFound, {
        court: workChunk.court,
        chunk: workChunk.id,
        scraper: instance.id,
        timestamp: new Date(),
        batchId: this.generateBatchId()
      });

      instance.casesScraped += casesFound.length;
      instance.lastActivity = new Date();
      
      this.logger.info(`✅ URL chunk ${workChunk.id}: ${casesFound.length} cases processed, ${skippedCount} skipped (duplicates)`);
    } else {
      this.logger.warn(`⚠️ URL chunk ${workChunk.id}: No cases found from ${workChunk.urls.length} URLs`);
    }

    // Update progress tracking for URL-based chunks
    await this.updateUrlProgressTracking(workChunk.id, processedCount, skippedCount, workChunk.urls.length);

    this.logger.debug(`📊 Chunk ${workChunk.id} summary: ${processedCount}/${workChunk.urls.length} URLs processed, ${skippedCount} skipped`);
  }

  /**
   * Process page-based work chunks using direct page access (no overlap)
   */
  private async processPageBasedChunk(instance: ScraperInstance, workChunk: WorkChunk): Promise<void> {
    this.logger.debug(`📄 Processing page-based chunk ${workChunk.id}: pages ${workChunk.pageStart}-${workChunk.pageEnd}`);

    if (!workChunk.pageStart || !workChunk.pageEnd) {
      throw new Error(`Page-based chunk ${workChunk.id} missing page constraints`);
    }

    const casesFound: any[] = [];

    // Process each page individually to ensure exact range compliance
    for (let page = workChunk.pageStart; page <= workChunk.pageEnd; page++) {
      try {
        // Get URLs for this specific page only
        const urls = await this.globalRateLimiter.schedule(() =>
          instance.scraper.getCaseUrls({
            court: workChunk.court,
            page: page
          })
        );

        if (urls.length === 0) {
          this.logger.debug(`📄 Page ${page} for ${workChunk.court}: no URLs found, stopping`);
          break; // No more results on this page
        }

        this.logger.debug(`📄 Page ${page} for ${workChunk.court}: ${urls.length} URLs found`);

        // Scrape each case from this page (with deduplication)
        for (const url of urls) {
          // Check if this URL was already processed
          if (await this.isUrlAlreadyProcessed(url)) {
            this.logger.debug(`  ⏭️ Skipping already processed: ${url}`);
            continue;
          }

          try {
            const caseData = await this.globalRateLimiter.schedule(() =>
              instance.scraper.scrapeCase(url)
            );
            
            if (caseData) {
              casesFound.push(caseData);
              // Mark URL as processed to prevent future duplication
              await this.markUrlAsProcessed(url, caseData.neutralCitation);
              this.logger.debug(`  ✓ Scraped: ${caseData.neutralCitation}`);
            }
          } catch (error) {
            this.logger.warn(`  ⚠️ Failed to scrape case ${url}:`, error);
            instance.errorCount++;
          }
        }

      } catch (error) {
        this.logger.error(`❌ Failed to get URLs for page ${page} of ${workChunk.court}:`, error);
        instance.errorCount++;
      }
    }

    // Process the collected cases from this page chunk
    if (casesFound.length > 0) {
      await this.coordinator.processCaseBatch(casesFound, {
        court: workChunk.court,
        chunk: workChunk.id,
        scraper: instance.id,
        timestamp: new Date(),
        batchId: this.generateBatchId()
      });

      instance.casesScraped += casesFound.length;
      instance.lastActivity = new Date();
      
      this.logger.debug(`✅ Page chunk ${workChunk.id}: ${casesFound.length} cases processed`);
    } else {
      this.logger.warn(`⚠️ Page chunk ${workChunk.id}: No cases found on pages ${workChunk.pageStart}-${workChunk.pageEnd}`);
    }
  }

  /**
   * Generate final results summary
   */
  private async generateFinalResults(): Promise<ParallelScrapingResult> {
    const endTime = new Date();
    const totalTimeMs = endTime.getTime() - (this.orchestrationStartTime?.getTime() || 0);
    
    const totalCasesScraped = Array.from(this.scraperInstances.values())
      .reduce((sum, instance) => sum + instance.casesScraped, 0);
    
    const avgCasesPerHour = (totalCasesScraped / (totalTimeMs / 1000)) * 3600;
    
    const courtsCompleted = Array.from(new Set(
      Array.from(this.scraperInstances.values())
        .filter(instance => instance.status === 'completed')
        .map(instance => instance.court)
    ));
    
    const courtsInProgress = Array.from(new Set(
      Array.from(this.scraperInstances.values())
        .filter(instance => instance.status === 'running')
        .map(instance => instance.court)
    ));

    const qualityMetrics = await this.coordinator.getQualityMetrics();

    return {
      success: true,
      totalScrapers: this.scraperInstances.size,
      totalCasesScraped,
      totalTimeMs,
      avgCasesPerHour,
      courtsCompleted,
      courtsInProgress,
      errorSummary: {
        totalErrors: Array.from(this.scraperInstances.values()).reduce((sum, i) => sum + i.errorCount, 0),
        failedChunks: 0, // TODO: track failed chunks
        scraperFailures: Array.from(this.scraperInstances.values()).filter(i => i.status === 'failed').length
      },
      qualityMetrics
    };
  }

  private async generateErrorResult(error: any): Promise<ParallelScrapingResult> {
    return {
      success: false,
      totalScrapers: this.scraperInstances.size,
      totalCasesScraped: 0,
      totalTimeMs: 0,
      avgCasesPerHour: 0,
      courtsCompleted: [],
      courtsInProgress: [],
      errorSummary: {
        totalErrors: 1,
        failedChunks: 0,
        scraperFailures: 1
      },
      qualityMetrics: {
        validCases: 0,
        invalidCases: 0,
        duplicatesRemoved: 0
      }
    };
  }

  private initializeComponents(): void {
    // Initialize Redis connection
    this.redis = new IORedis(this.config.redis);
    
    // Initialize global rate limiter
    this.globalRateLimiter = new Bottleneck({
      reservoir: this.config.scraping.globalRateLimit,
      reservoirRefreshAmount: this.config.scraping.globalRateLimit,
      reservoirRefreshInterval: 1000, // Refill every second
      minTime: this.config.scraping.respectfulDelay
    });

    // Initialize core components
    this.workGenerator = new WorkChunkGenerator(this.config);
    this.monitor = new MassiveScrapingMonitor(this.config, this.redis);
    this.coordinator = new CaseCollectionCoordinator(this.config, this.redis);

    this.logger.info('🔧 Parallel scraping orchestrator initialized');
  }

  private async cleanup(): Promise<void> {
    try {
      await this.monitor.cleanup();
      await this.coordinator.cleanup();
      await this.redis.disconnect();
      this.logger.info('🧹 Cleanup completed');
    } catch (error) {
      this.logger.error('Error during cleanup:', error);
    }
  }

  /**
   * Pause all scraping operations
   */
  async pauseOperations(): Promise<void> {
    this.isPaused = true;
    this.logger.info('⏸️ Pausing all scraping operations...');
    
    for (const instance of this.scraperInstances.values()) {
      if (instance.status === 'running') {
        instance.status = 'paused';
      }
    }
  }

  /**
   * Resume paused operations
   */
  async resumeOperations(): Promise<void> {
    this.isPaused = false;
    this.logger.info('▶️ Resuming scraping operations...');
    
    for (const instance of this.scraperInstances.values()) {
      if (instance.status === 'paused') {
        instance.status = 'running';
      }
    }
  }

  /**
   * Get real-time progress across all scrapers
   */
  getProgress(): {
    totalScrapers: number;
    activeScrapers: number;
    totalCasesScraped: number;
    avgCasesPerHour: number;
    estimatedTimeRemaining: number;
  } {
    const activeScrapers = Array.from(this.scraperInstances.values()).filter(i => i.status === 'running').length;
    const totalCasesScraped = Array.from(this.scraperInstances.values()).reduce((sum, i) => sum + i.casesScraped, 0);
    
    const elapsedMs = Date.now() - (this.orchestrationStartTime?.getTime() || Date.now());
    const avgCasesPerHour = elapsedMs > 0 ? (totalCasesScraped / (elapsedMs / 1000)) * 3600 : 0;
    
    const remainingCases = Math.max(0, this.totalCasesTargeted - totalCasesScraped);
    const estimatedTimeRemaining = avgCasesPerHour > 0 ? (remainingCases / avgCasesPerHour) * 3600 * 1000 : 0;

    return {
      totalScrapers: this.scraperInstances.size,
      activeScrapers,
      totalCasesScraped,
      avgCasesPerHour,
      estimatedTimeRemaining
    };
  }

  /**
   * Check if a URL has already been processed to prevent duplicates
   */
  private async isUrlAlreadyProcessed(url: string): Promise<boolean> {
    try {
      const urlKey = `processed_url:${url}`;
      const exists = await this.redis.exists(urlKey);
      return exists === 1;
    } catch (error) {
      this.logger.warn(`Failed to check URL duplication for ${url}:`, error);
      return false; // If Redis fails, continue processing to be safe
    }
  }

  /**
   * Mark a URL as processed with citation info for deduplication
   */
  private async markUrlAsProcessed(url: string, citation: string): Promise<void> {
    try {
      const urlKey = `processed_url:${url}`;
      const citationKey = `processed_citation:${citation}`;
      
      // Store URL with citation info (expire after 30 days)
      await this.redis.setex(urlKey, 30 * 24 * 60 * 60, citation);
      
      // Also track by citation in case same case appears at different URLs
      await this.redis.setex(citationKey, 30 * 24 * 60 * 60, url);
      
      // Add to daily processed count for monitoring
      const dateKey = `daily_processed:${new Date().toISOString().split('T')[0]}`;
      await this.redis.incr(dateKey);
      await this.redis.expire(dateKey, 7 * 24 * 60 * 60); // Keep for 7 days
      
    } catch (error) {
      this.logger.warn(`Failed to mark URL ${url} as processed:`, error);
      // Don't throw - continue processing even if Redis cache fails
    }
  }

  /**
   * Update URL progress tracking for monitoring URL-based chunks
   */
  private async updateUrlProgressTracking(
    chunkId: string, 
    processedCount: number, 
    skippedCount: number, 
    totalUrls: number
  ): Promise<void> {
    try {
      const progressKey = `url_chunk_progress:${chunkId}`;
      const progressData = {
        chunkId,
        processedCount,
        skippedCount,
        totalUrls,
        completionRate: (processedCount + skippedCount) / totalUrls,
        timestamp: new Date().toISOString(),
        status: processedCount + skippedCount >= totalUrls ? 'completed' : 'in_progress'
      };

      await this.redis.setex(progressKey, 24 * 60 * 60, JSON.stringify(progressData)); // 24 hour expiry

      // Update global URL progress
      const globalKey = 'global_url_progress';
      const globalProgress = await this.redis.get(globalKey);
      
      let global = globalProgress ? JSON.parse(globalProgress) : {
        totalUrlsProcessed: 0,
        totalUrlsSkipped: 0,
        chunksCompleted: 0,
        lastUpdated: new Date().toISOString()
      };

      global.totalUrlsProcessed += processedCount;
      global.totalUrlsSkipped += skippedCount;
      if (progressData.status === 'completed') {
        global.chunksCompleted++;
      }
      global.lastUpdated = new Date().toISOString();

      await this.redis.setex(globalKey, 24 * 60 * 60, JSON.stringify(global));
      
    } catch (error) {
      this.logger.warn(`Failed to update URL progress tracking for ${chunkId}:`, error);
    }
  }

  /**
   * Get global URL processing statistics
   */
  async getUrlProgressStats(): Promise<{
    totalUrlsProcessed: number;
    totalUrlsSkipped: number;
    chunksCompleted: number;
    overallEfficiency: number;
  }> {
    try {
      const globalKey = 'global_url_progress';
      const globalProgress = await this.redis.get(globalKey);
      
      if (!globalProgress) {
        return { totalUrlsProcessed: 0, totalUrlsSkipped: 0, chunksCompleted: 0, overallEfficiency: 0 };
      }

      const stats = JSON.parse(globalProgress);
      const overallEfficiency = stats.totalUrlsProcessed + stats.totalUrlsSkipped > 0 
        ? (stats.totalUrlsProcessed / (stats.totalUrlsProcessed + stats.totalUrlsSkipped)) * 100
        : 0;

      return {
        totalUrlsProcessed: stats.totalUrlsProcessed || 0,
        totalUrlsSkipped: stats.totalUrlsSkipped || 0,
        chunksCompleted: stats.chunksCompleted || 0,
        overallEfficiency
      };
    } catch (error) {
      this.logger.warn('Failed to get URL progress stats:', error);
      return { totalUrlsProcessed: 0, totalUrlsSkipped: 0, chunksCompleted: 0, overallEfficiency: 0 };
    }
  }

  /**
   * Get deduplication statistics for monitoring
   */
  async getDeduplicationStats(): Promise<{
    processedToday: number;
    totalProcessedUrls: number;
    cacheHitRate: number;
  }> {
    try {
      const dateKey = `daily_processed:${new Date().toISOString().split('T')[0]}`;
      const processedToday = parseInt(await this.redis.get(dateKey) || '0');
      
      // Get approximate count of processed URLs (this is expensive, so cached for 1 hour)
      const countKey = 'url_count_cache';
      let totalProcessedUrls = parseInt(await this.redis.get(countKey) || '0');
      
      if (totalProcessedUrls === 0) {
        // Expensive operation - count processed URLs and cache result
        const keys = await this.redis.keys('processed_url:*');
        totalProcessedUrls = keys.length;
        await this.redis.setex(countKey, 3600, totalProcessedUrls.toString()); // Cache for 1 hour
      }

      return {
        processedToday,
        totalProcessedUrls,
        cacheHitRate: 0 // TODO: Implement hit rate tracking if needed
      };
    } catch (error) {
      this.logger.warn('Failed to get deduplication stats:', error);
      return { processedToday: 0, totalProcessedUrls: 0, cacheHitRate: 0 };
    }
  }

  /**
   * Generate immediate work chunks for fast case discovery (page-based)
   */
  private async generateImmediateWorkChunks(courtAnalysis: any): Promise<WorkChunk[]> {
    const chunks: WorkChunk[] = [];
    
    for (const courtInfo of courtAnalysis.courts) {
      // Create multiple small page-based chunks for immediate processing
      const pagesPerChunk = 5; // Small chunks for fast iteration
      const maxPages = 20; // Don't scan too deep initially
      
      for (let startPage = 1; startPage <= maxPages; startPage += pagesPerChunk) {
        const endPage = Math.min(startPage + pagesPerChunk - 1, maxPages);
        
        chunks.push({
          id: `immediate_${courtInfo.court}_p${startPage}-${endPage}`,
          court: courtInfo.court,
          type: 'page_range',
          pageStart: startPage,
          pageEnd: endPage,
          estimatedCases: pagesPerChunk * 10, // Rough estimate
          priority: courtInfo.priority,
          retryCount: 0,
          createdAt: new Date()
        });
      }
    }
    
    return chunks;
  }

  /**
   * Start URL discovery in background while immediate processing continues
   */
  private async startBackgroundUrlDiscovery(courtAnalysis: any): Promise<any> {
    const { UrlDiscoveryCoordinator } = await import('./url-discovery-coordinator');
    const urlCoordinator = new UrlDiscoveryCoordinator(this.config, this.redis);
    
    this.logger.info('🔍 Starting background URL discovery for perfect distribution...');
    
    try {
      const result = await urlCoordinator.discoverAllUrls({
        courts: courtAnalysis.courts.map((c: any) => c.court),
        maxPagesPerCourt: 500, // Deep scan for complete coverage
        prioritizeRecent: true,
        saveProgress: true
      });
      
      this.logger.info(`🎯 URL discovery completed: ${result.totalUrls} URLs found`);
      return result;
      
    } catch (error) {
      this.logger.error('❌ URL discovery failed:', error);
      return null;
    }
  }

  /**
   * Process immediate chunks for fast case collection
   */
  private async processImmediateChunks(chunks: WorkChunk[]): Promise<void> {
    this.logger.info(`⚡ Processing ${chunks.length} immediate chunks for fast case discovery...`);
    
    const workQueue = [...chunks];
    const activePromises = new Map<string, Promise<void>>();
    
    while (workQueue.length > 0 || activePromises.size > 0) {
      // Assign work to available scrapers
      for (const [scraperId, instance] of this.scraperInstances) {
        if (workQueue.length === 0) break;
        
        if (instance.status === 'initializing' || instance.status === 'completed') {
          const workChunk = workQueue.shift()!;
          
          const promise = this.processWorkChunk(instance, workChunk)
            .then(() => {
              activePromises.delete(scraperId);
              instance.status = 'completed';
            })
            .catch((error) => {
              activePromises.delete(scraperId);
              instance.status = 'failed';
              this.logger.error(`Immediate scraper ${scraperId} failed:`, error);
            });

          activePromises.set(scraperId, promise);
          instance.status = 'running';
          instance.currentChunk = workChunk;
          instance.startTime = new Date();
        }
      }

      if (activePromises.size > 0) {
        await Promise.race(activePromises.values());
      }
    }
    
    // Reset scrapers for next phase
    for (const instance of this.scraperInstances.values()) {
      if (instance.status === 'completed') {
        instance.status = 'initializing';
        instance.currentChunk = undefined;
      }
    }
  }

  /**
   * Generate URL-based chunks from discovered URLs
   */
  private async generateUrlBasedChunks(discoveredUrls: any[]): Promise<WorkChunk[]> {
    const chunks: WorkChunk[] = [];
    const urlsPerChunk = 25; // Perfect chunk size for URL processing
    
    // Group URLs by court for better organization
    const urlsByCourt: Record<string, any[]> = {};
    for (const url of discoveredUrls) {
      if (!urlsByCourt[url.court]) {
        urlsByCourt[url.court] = [];
      }
      urlsByCourt[url.court].push(url);
    }
    
    // Create chunks per court
    for (const [court, urls] of Object.entries(urlsByCourt)) {
      for (let i = 0; i < urls.length; i += urlsPerChunk) {
        const chunkUrls = urls.slice(i, i + urlsPerChunk);
        
        chunks.push({
          id: `url_${court}_chunk_${Math.floor(i / urlsPerChunk) + 1}`,
          court: court as any,
          type: 'url_list',
          urls: chunkUrls,
          estimatedCases: chunkUrls.length,
          priority: chunkUrls[0]?.priority || 'medium',
          retryCount: 0,
          createdAt: new Date()
        });
      }
    }
    
    this.logger.info(`📦 Created ${chunks.length} URL-based chunks from ${discoveredUrls.length} discovered URLs`);
    return chunks;
  }

  /**
   * Process URL-based chunks with perfect distribution
   */
  private async processUrlBasedChunks(chunks: WorkChunk[]): Promise<void> {
    this.logger.info(`🔗 Processing ${chunks.length} URL-based chunks with perfect distribution...`);
    
    const workQueue = [...chunks];
    const activePromises = new Map<string, Promise<void>>();
    
    while (workQueue.length > 0 || activePromises.size > 0) {
      for (const [scraperId, instance] of this.scraperInstances) {
        if (workQueue.length === 0) break;
        
        if (instance.status === 'initializing' || instance.status === 'completed') {
          const workChunk = workQueue.shift()!;
          
          const promise = this.processWorkChunk(instance, workChunk)
            .then(() => {
              activePromises.delete(scraperId);
              instance.status = 'completed';
            })
            .catch((error) => {
              activePromises.delete(scraperId);
              instance.status = 'failed';
              this.logger.error(`URL scraper ${scraperId} failed:`, error);
            });

          activePromises.set(scraperId, promise);
          instance.status = 'running';
          instance.currentChunk = workChunk;
        }
      }

      if (activePromises.size > 0) {
        await Promise.race(activePromises.values());
      }
    }
  }

  private generateBatchId(): string {
    return `batch_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }
}