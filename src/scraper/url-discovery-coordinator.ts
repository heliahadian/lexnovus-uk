import { UKCourt, UKCase } from './types';

// API court codes used by UK National Archives
type UKCourtCode = 'uksc' | 'ewhc' | 'ewca-civ' | 'ewca-crim' | 'ewhc-kb' | 'ewhc-ch' | 'ewhc-admin' | 'ewhc-fam';
import { UKCaseLawScraper } from './uk-caselaw-scraper';
import { Logger } from '../utils/logger';
import IORedis from 'ioredis';

export interface DiscoveredUrl {
  url: string;
  court: UKCourtCode;
  discoveredAt: Date;
  priority: 'high' | 'medium' | 'low';
  estimatedDate?: Date; // Try to extract from URL
}

export interface UrlDiscoveryResult {
  totalUrls: number;
  urlsByCourt: Record<string, number>;
  discoveryTime: number;
  urls: DiscoveredUrl[];
  metadata: {
    totalPages: number;
    avgCasesPerPage: number;
    discoveryStarted: Date;
    discoveryCompleted: Date;
    courtsProcessed: UKCourtCode[];
  };
}

export interface UrlDiscoveryOptions {
  courts?: UKCourtCode[];
  maxPagesPerCourt?: number;
  prioritizeRecent?: boolean;
  saveProgress?: boolean;
  resumeFrom?: string; // Court to resume from
}

/**
 * URL Discovery Coordinator
 * 
 * Efficiently discovers ALL case URLs across all UK courts before distributing
 * to scrapers. This eliminates overlap and ensures perfect load balancing.
 * 
 * Strategy:
 * 1. Single-threaded discovery across all courts and pages
 * 2. Store URLs in Redis with metadata
 * 3. Perfect distribution to scrapers based on URL count
 * 4. Resumable discovery for large collections
 */
export class UrlDiscoveryCoordinator {
  private scraper: UKCaseLawScraper;
  private logger: Logger;
  private redis: IORedis;
  private config: any;

  constructor(config: any, redis?: IORedis) {
    this.config = config;
    this.scraper = new UKCaseLawScraper();
    this.logger = new Logger('UrlDiscoveryCoordinator');
    this.redis = redis || new IORedis(config.redis);
  }

  /**
   * Discover all case URLs across specified courts
   */
  async discoverAllUrls(options: UrlDiscoveryOptions = {}): Promise<UrlDiscoveryResult> {
    const startTime = Date.now();
    const discoveryStarted = new Date();
    
    this.logger.info('🔍 Starting massive URL discovery across all UK courts...');
    this.logger.info(`📋 Options: ${JSON.stringify(options, null, 2)}`);

    const courts = options.courts || ['uksc', 'ewhc', 'ewca-civ', 'ewca-crim'] as UKCourtCode[];
    const maxPagesPerCourt = options.maxPagesPerCourt || 500;
    
    const allUrls: DiscoveredUrl[] = [];
    const urlsByCourt: Record<string, number> = {};
    let totalPages = 0;

    // Clear previous discovery if not resuming
    if (!options.resumeFrom) {
      await this.clearPreviousDiscovery();
    }

    // Resume from specific court if requested
    let startIndex = 0;
    if (options.resumeFrom) {
      startIndex = courts.indexOf(options.resumeFrom as UKCourtCode);
      if (startIndex === -1) startIndex = 0;
      this.logger.info(`📍 Resuming discovery from court: ${options.resumeFrom}`);
    }

    // Process each court sequentially
    for (let i = startIndex; i < courts.length; i++) {
      const court = courts[i];
      this.logger.info(`\n🏛️  DISCOVERING URLs for ${court.toUpperCase()}...`);
      
      const courtUrls = await this.discoverUrlsForCourt(court, maxPagesPerCourt, options);
      
      allUrls.push(...courtUrls.urls);
      urlsByCourt[court] = courtUrls.urls.length;
      totalPages += courtUrls.pagesScanned;

      this.logger.info(`✅ ${court}: ${courtUrls.urls.length} URLs found across ${courtUrls.pagesScanned} pages`);
      
      // Save progress after each court for resumption
      if (options.saveProgress) {
        await this.saveDiscoveryProgress(court, courtUrls.urls);
      }
    }

    const discoveryCompleted = new Date();
    const discoveryTime = Date.now() - startTime;
    const avgCasesPerPage = totalPages > 0 ? allUrls.length / totalPages : 0;

    this.logger.info(`\n🎯 URL DISCOVERY COMPLETE!`);
    this.logger.info(`📊 Total URLs discovered: ${allUrls.length.toLocaleString()}`);
    this.logger.info(`⏱️  Discovery time: ${(discoveryTime / 1000).toFixed(1)}s`);
    this.logger.info(`📄 Total pages scanned: ${totalPages}`);
    this.logger.info(`📈 Average cases per page: ${avgCasesPerPage.toFixed(1)}`);
    
    Object.entries(urlsByCourt).forEach(([court, count]) => {
      this.logger.info(`   ${court}: ${count.toLocaleString()} URLs`);
    });

    // Prioritize URLs if requested
    if (options.prioritizeRecent) {
      allUrls.sort((a, b) => this.getUrlPriorityWeight(a) - this.getUrlPriorityWeight(b));
    }

    const result: UrlDiscoveryResult = {
      totalUrls: allUrls.length,
      urlsByCourt,
      discoveryTime,
      urls: allUrls,
      metadata: {
        totalPages,
        avgCasesPerPage,
        discoveryStarted,
        discoveryCompleted,
        courtsProcessed: courts.slice(startIndex)
      }
    };

    // Save final result to Redis
    await this.saveDiscoveryResult(result);

    return result;
  }

  /**
   * Discover URLs for a specific court
   */
  private async discoverUrlsForCourt(
    court: UKCourtCode, 
    maxPages: number,
    options: UrlDiscoveryOptions
  ): Promise<{
    urls: DiscoveredUrl[];
    pagesScanned: number;
  }> {
    const urls: DiscoveredUrl[] = [];
    let page = 1;
    let consecutiveEmptyPages = 0;
    const maxConsecutiveEmpty = 3; // Stop after 3 empty pages

    this.logger.info(`🔍 Scanning ${court} pages (max ${maxPages})...`);

    while (page <= maxPages && consecutiveEmptyPages < maxConsecutiveEmpty) {
      try {
        this.logger.debug(`📄 Scanning ${court} page ${page}...`);
        
        const pageUrls = await this.scraper.getCaseUrls({
          court,
          page
        });

        if (pageUrls.length === 0) {
          consecutiveEmptyPages++;
          this.logger.debug(`📄 Page ${page}: empty (${consecutiveEmptyPages}/${maxConsecutiveEmpty} consecutive empty)`);
          
          if (consecutiveEmptyPages >= maxConsecutiveEmpty) {
            this.logger.info(`🛑 Stopping ${court} discovery - ${maxConsecutiveEmpty} consecutive empty pages`);
            break;
          }
        } else {
          consecutiveEmptyPages = 0; // Reset counter
          
          // Convert to DiscoveredUrl objects with metadata
          const discoveredUrls: DiscoveredUrl[] = pageUrls.map(url => ({
            url,
            court,
            discoveredAt: new Date(),
            priority: this.determinePriority(url, court),
            estimatedDate: this.extractDateFromUrl(url)
          }));

          urls.push(...discoveredUrls);
          this.logger.debug(`📄 Page ${page}: ${pageUrls.length} URLs found`);
        }

        page++;

        // Respect rate limiting during discovery
        await new Promise(resolve => setTimeout(resolve, this.config.scraping.respectfulDelay || 200));

      } catch (error) {
        this.logger.warn(`⚠️ Error scanning ${court} page ${page}:`, error);
        consecutiveEmptyPages++;
        
        if (consecutiveEmptyPages >= maxConsecutiveEmpty) {
          this.logger.error(`💥 Too many errors for ${court}, stopping discovery`);
          break;
        }
      }
    }

    return {
      urls,
      pagesScanned: page - 1
    };
  }

  /**
   * Distribute URLs perfectly across scrapers
   */
  async distributeUrls(
    urls: DiscoveredUrl[], 
    scraperCount: number
  ): Promise<DiscoveredUrl[][]> {
    this.logger.info(`📦 Distributing ${urls.length} URLs across ${scraperCount} scrapers...`);

    const urlsPerScraper = Math.ceil(urls.length / scraperCount);
    const chunks: DiscoveredUrl[][] = [];

    for (let i = 0; i < scraperCount; i++) {
      const start = i * urlsPerScraper;
      const end = Math.min(start + urlsPerScraper, urls.length);
      const chunk = urls.slice(start, end);
      
      chunks.push(chunk);
      
      this.logger.debug(`📦 Scraper ${i + 1}: ${chunk.length} URLs (${start + 1}-${end})`);
    }

    this.logger.info(`✅ Perfect distribution complete:`);
    chunks.forEach((chunk, index) => {
      this.logger.info(`   Scraper ${index + 1}: ${chunk.length} URLs`);
    });

    return chunks;
  }

  /**
   * Get discovery progress from Redis
   */
  async getDiscoveryProgress(): Promise<{
    discoveredUrls: number;
    lastCourt?: string;
    completedCourts: string[];
    estimatedTotal?: number;
  }> {
    try {
      const progressKey = 'url_discovery_progress';
      const progress = await this.redis.get(progressKey);
      
      if (!progress) {
        return { discoveredUrls: 0, completedCourts: [] };
      }

      return JSON.parse(progress);
    } catch (error) {
      this.logger.warn('Failed to get discovery progress:', error);
      return { discoveredUrls: 0, completedCourts: [] };
    }
  }

  /**
   * Save discovery progress for resumption
   */
  private async saveDiscoveryProgress(court: string, urls: DiscoveredUrl[]): Promise<void> {
    try {
      const progressKey = 'url_discovery_progress';
      const urlsKey = `discovered_urls:${court}`;
      
      // Update progress tracker
      const currentProgress = await this.getDiscoveryProgress();
      const newProgress = {
        discoveredUrls: currentProgress.discoveredUrls + urls.length,
        lastCourt: court,
        completedCourts: [...currentProgress.completedCourts, court],
        lastUpdated: new Date().toISOString()
      };

      await this.redis.setex(progressKey, 24 * 60 * 60, JSON.stringify(newProgress)); // 24 hour expiry
      
      // Save court URLs
      await this.redis.setex(urlsKey, 24 * 60 * 60, JSON.stringify(urls));
      
      this.logger.debug(`💾 Saved progress: ${newProgress.discoveredUrls} total URLs, last court: ${court}`);
      
    } catch (error) {
      this.logger.warn(`Failed to save discovery progress for ${court}:`, error);
    }
  }

  /**
   * Save final discovery result to Redis
   */
  private async saveDiscoveryResult(result: UrlDiscoveryResult): Promise<void> {
    try {
      const resultKey = 'url_discovery_result';
      await this.redis.setex(resultKey, 7 * 24 * 60 * 60, JSON.stringify(result)); // 7 day expiry
      
      this.logger.info(`💾 Saved discovery result: ${result.totalUrls} URLs to Redis`);
    } catch (error) {
      this.logger.warn('Failed to save discovery result:', error);
    }
  }

  /**
   * Clear previous discovery data
   */
  private async clearPreviousDiscovery(): Promise<void> {
    try {
      const keys = await this.redis.keys('url_discovery*');
      const urlKeys = await this.redis.keys('discovered_urls:*');
      
      if (keys.length > 0 || urlKeys.length > 0) {
        await this.redis.del(...keys, ...urlKeys);
        this.logger.info(`🧹 Cleared ${keys.length + urlKeys.length} previous discovery keys`);
      }
    } catch (error) {
      this.logger.warn('Failed to clear previous discovery:', error);
    }
  }

  /**
   * Determine URL priority based on court and recency
   */
  private determinePriority(url: string, court: UKCourtCode): 'high' | 'medium' | 'low' {
    // Supreme Court cases are high priority
    if (court === 'uksc') return 'high';
    
    // Recent cases (try to extract year from URL)
    const yearMatch = url.match(/\/(\d{4})\//);
    if (yearMatch) {
      const year = parseInt(yearMatch[1]);
      const currentYear = new Date().getFullYear();
      
      if (year >= currentYear - 1) return 'high';    // Last 2 years
      if (year >= currentYear - 5) return 'medium';  // Last 5 years
    }
    
    return 'low';
  }

  /**
   * Extract date from URL pattern
   */
  private extractDateFromUrl(url: string): Date | undefined {
    try {
      // Try to extract year from URL pattern like /uksc/2025/48
      const match = url.match(/\/(\d{4})\/(\d+)/);
      if (match) {
        const year = parseInt(match[1]);
        // Estimate month based on case number (very rough)
        const caseNumber = parseInt(match[2]);
        const estimatedMonth = Math.min(Math.floor(caseNumber / 10) + 1, 12);
        return new Date(year, estimatedMonth - 1, 1);
      }
    } catch (error) {
      // Ignore date extraction errors
    }
    
    return undefined;
  }

  /**
   * Get URL priority weight for sorting (lower = higher priority)
   */
  private getUrlPriorityWeight(url: DiscoveredUrl): number {
    let weight = 0;
    
    // Priority weight
    switch (url.priority) {
      case 'high': weight += 0; break;
      case 'medium': weight += 1000; break;
      case 'low': weight += 2000; break;
    }
    
    // Date weight (more recent = lower weight)
    if (url.estimatedDate) {
      const now = new Date();
      const ageInDays = (now.getTime() - url.estimatedDate.getTime()) / (1000 * 60 * 60 * 24);
      weight += Math.floor(ageInDays / 30); // Age in months
    }
    
    return weight;
  }

  /**
   * Cleanup resources
   */
  async cleanup(): Promise<void> {
    try {
      await this.redis.disconnect();
      this.logger.info('🧹 URL discovery coordinator cleanup completed');
    } catch (error) {
      this.logger.error('Error during cleanup:', error);
    }
  }
}