import { UKCourt, ScrapingOptions } from './types';
import { UKCaseLawScraper } from './uk-caselaw-scraper';
import { Logger } from '../utils/logger';
import IORedis from 'ioredis';
import { UrlDiscoveryCoordinator, DiscoveredUrl } from './url-discovery-coordinator';

export interface WorkChunk {
  id: string;
  court: UKCourt;
  type: 'date_range' | 'page_range' | 'hybrid' | 'url_list';
  dateFrom?: Date;
  dateTo?: Date;
  pageStart?: number;
  pageEnd?: number;
  urls?: DiscoveredUrl[]; // For URL-based chunks
  estimatedCases: number;
  priority: 'high' | 'medium' | 'low';
  retryCount: number;
  assignedScraper?: string;
  createdAt?: Date; // Track when chunk was created
}

export interface WorkChunkOptions {
  maxCasesPerChunk: number;
  preferDateRanges: boolean; // true = use date ranges, false = use page ranges
  useUrlDiscovery: boolean; // NEW: true = use URL-based distribution for perfect efficiency
  overlapBuffer: number; // Small buffer to prevent edge case gaps
  discoverPagination: boolean; // Auto-discover total pages per court
}

export interface CourtWorkPlan {
  court: UKCourt;
  totalEstimatedCases: number;
  totalPages?: number;
  dateRange: {
    earliest: Date;
    latest: Date;
  };
  recommendedChunkStrategy: 'date_range' | 'page_range' | 'hybrid';
  chunks: WorkChunk[];
}

/**
 * Work Chunk Generator for Parallel UK Case Law Scraping
 * 
 * Creates non-overlapping work assignments for 60-80+ parallel scrapers
 * across all UK courts with zero duplication and optimal load distribution.
 * 
 * Strategies:
 * 1. Date Range Segmentation: Split courts by year/month ranges
 * 2. Page Range Assignment: Split by search result pagination  
 * 3. Hybrid Approach: Combine both for maximum efficiency
 * 4. Auto-Discovery: Automatically determine best strategy per court
 */
export class WorkChunkGenerator {
  private config: any;
  private redis: IORedis;
  private logger = new Logger('WorkChunkGenerator');
  private discoveryCache = new Map<string, any>();
  private urlDiscovery: UrlDiscoveryCoordinator;

  constructor(config: any, redis?: IORedis) {
    this.config = config;
    this.redis = redis || new IORedis(config.redis);
    this.urlDiscovery = new UrlDiscoveryCoordinator(config, this.redis);
  }

  /**
   * Generate work chunks for massive parallel scraping
   * Creates perfectly balanced work units across all UK courts
   */
  async generateParallelWorkChunks(courtAnalysis: any, options?: { useUrlDiscovery?: boolean }): Promise<WorkChunk[]> {
    this.logger.info('📦 Generating parallel work chunks for all UK courts...');
    
    // Use URL-based distribution if requested (recommended for maximum efficiency)
    if (options?.useUrlDiscovery || this.config.coordination.useUrlDiscovery) {
      return this.generateUrlBasedWorkChunks(courtAnalysis);
    }

    // Fallback to date-based chunks for backward compatibility
    const allChunks: WorkChunk[] = [];
    const workPlansByPriority = await this.createCourtWorkPlans(courtAnalysis);

    // Process high-priority courts first (Supreme Court, Court of Appeal)
    for (const priority of ['high', 'medium', 'low']) {
      const courtsInPriority = workPlansByPriority.filter(plan => 
        courtAnalysis.courts.find((c: any) => c.court === plan.court)?.priority === priority
      );

      this.logger.info(`🎯 Processing ${priority} priority courts: ${courtsInPriority.length} courts`);

      for (const workPlan of courtsInPriority) {
        const chunks = await this.generateChunksForCourt(workPlan);
        allChunks.push(...chunks);
        
        this.logger.debug(`📦 ${workPlan.court}: ${chunks.length} chunks, ~${workPlan.totalEstimatedCases} cases`);
      }
    }

    this.logger.info(`✅ Generated ${allChunks.length} total work chunks across ${courtAnalysis.courts.length} courts`);
    
    // Validate no overlaps
    await this.validateNoOverlaps(allChunks);
    
    return allChunks;
  }

  /**
   * Generate URL-based work chunks for perfect efficiency and zero overlap
   */
  async generateUrlBasedWorkChunks(courtAnalysis: any): Promise<WorkChunk[]> {
    this.logger.info('🔍 Using URL-based work distribution for maximum efficiency...');
    
    // Phase 1: Discover all URLs across all courts
    this.logger.info('📋 Phase 1: Discovering all case URLs...');
    const discoveryResult = await this.urlDiscovery.discoverAllUrls({
      courts: courtAnalysis.courts.map((c: any) => c.court),
      maxPagesPerCourt: this.config.coordination.maxPagesPerCourt || 500,
      prioritizeRecent: true,
      saveProgress: true
    });

    this.logger.info(`✅ Discovery complete: ${discoveryResult.totalUrls} URLs found`);
    
    // Phase 2: Distribute URLs perfectly across scrapers
    this.logger.info('📦 Phase 2: Creating perfect URL distribution...');
    const targetScrapers = this.calculateTotalScrapers(courtAnalysis);
    const urlChunks = await this.urlDiscovery.distributeUrls(discoveryResult.urls, targetScrapers);
    
    // Phase 3: Convert URL chunks to WorkChunk objects
    this.logger.info('🔧 Phase 3: Converting to work chunks...');
    const workChunks: WorkChunk[] = urlChunks.map((urls, index) => ({
      id: `url_chunk_${index + 1}`,
      court: this.determineDominantCourt(urls),
      type: 'url_list' as const,
      urls: urls,
      estimatedCases: urls.length,
      priority: this.calculateChunkPriority(urls),
      retryCount: 0
    }));

    this.logger.info(`✅ Generated ${workChunks.length} URL-based work chunks`);
    this.logger.info(`📊 Perfect distribution: ${discoveryResult.totalUrls} URLs ÷ ${workChunks.length} chunks`);
    
    workChunks.forEach((chunk, index) => {
      this.logger.debug(`   Chunk ${index + 1}: ${chunk.estimatedCases} URLs, dominant court: ${chunk.court}, priority: ${chunk.priority}`);
    });

    return workChunks;
  }

  /**
   * Create work plans for all courts with optimal chunking strategies
   */
  private async createCourtWorkPlans(courtAnalysis: any): Promise<CourtWorkPlan[]> {
    const workPlans: CourtWorkPlan[] = [];

    for (const courtInfo of courtAnalysis.courts) {
      const plan = await this.createWorkPlanForCourt(courtInfo);
      workPlans.push(plan);
    }

    return workPlans;
  }

  /**
   * Create optimized work plan for a single court
   */
  private async createWorkPlanForCourt(courtInfo: any): Promise<CourtWorkPlan> {
    this.logger.debug(`🔍 Analyzing work strategy for ${courtInfo.court}...`);

    // Try to discover pagination and date ranges
    const courtDiscovery = await this.discoverCourtStructure(courtInfo.court);
    
    // Determine optimal chunking strategy
    const strategy = this.selectChunkingStrategy(courtInfo, courtDiscovery);
    
    // Calculate date range (start from TODAY and work backwards)
    const today = new Date('2026-01-14'); // Today's date
    const dateRange = {
      earliest: new Date('2020-01-01'), // Go back to 2020 eventually
      latest: today // Start from today and work backwards
    };

    const workPlan: CourtWorkPlan = {
      court: courtInfo.court,
      totalEstimatedCases: courtInfo.estimatedCases,
      totalPages: courtDiscovery.totalPages,
      dateRange,
      recommendedChunkStrategy: strategy,
      chunks: [] // Will be generated in next step
    };

    return workPlan;
  }

  /**
   * Discover court structure by probing search results
   */
  private async discoverCourtStructure(court: UKCourt): Promise<{
    totalPages?: number;
    casesPerPage?: number;
    hasDateRangeSupport: boolean;
    responseTime: number;
  }> {
    const cacheKey = `discovery_${court}`;
    
    if (this.discoveryCache.has(cacheKey)) {
      return this.discoveryCache.get(cacheKey);
    }

    this.logger.debug(`🔍 Discovering structure for ${court}...`);

    try {
      const testScraper = new UKCaseLawScraper();
      const startTime = Date.now();
      
      // Test basic search to understand structure
      const testResults = await testScraper.getCaseUrls({
        court,
        page: 1
      });
      
      const responseTime = Date.now() - startTime;
      
      // Try to determine total pages by testing higher page numbers
      let totalPages: number | undefined;
      let casesPerPage: number | undefined = testResults.length;
      
      if (testResults.length > 0) {
        // Try page 2 to see if pagination works
        try {
          const page2Results = await testScraper.getCaseUrls({
            court,
            page: 2
          });
          
          if (page2Results.length === 0 && testResults.length < 20) {
            // Probably only one page
            totalPages = 1;
          } else {
            // Estimate total pages based on known case counts
            const knownCaseCount = this.getKnownCaseCount(court);
            if (knownCaseCount && casesPerPage) {
              totalPages = Math.ceil(knownCaseCount / casesPerPage);
            }
          }
        } catch (error) {
          this.logger.debug(`Page 2 test failed for ${court}, assuming single page`);
          totalPages = 1;
        }
      }

      const discovery = {
        totalPages,
        casesPerPage,
        hasDateRangeSupport: true, // Assume all courts support date ranges
        responseTime
      };

      this.discoveryCache.set(cacheKey, discovery);
      return discovery;

    } catch (error) {
      this.logger.warn(`Discovery failed for ${court}:`, error);
      
      // Return safe defaults
      const fallback = {
        totalPages: undefined,
        casesPerPage: 20,
        hasDateRangeSupport: true,
        responseTime: 5000
      };
      
      this.discoveryCache.set(cacheKey, fallback);
      return fallback;
    }
  }

  /**
   * Select optimal chunking strategy based on court characteristics
   */
  private selectChunkingStrategy(
    courtInfo: any, 
    discovery: any
  ): 'date_range' | 'page_range' | 'hybrid' {
    // High-volume courts with date range support: use date ranges
    if (courtInfo.estimatedCases > 5000 && discovery.hasDateRangeSupport) {
      return 'date_range';
    }
    
    // Medium courts with known pagination: use page ranges
    if (courtInfo.estimatedCases > 1000 && discovery.totalPages) {
      return 'page_range';
    }
    
    // Complex courts or uncertain structure: use hybrid approach
    if (courtInfo.estimatedCases > 2000) {
      return 'hybrid';
    }
    
    // Small courts: simple date range approach
    return 'date_range';
  }

  /**
   * Generate work chunks for a specific court based on its work plan
   */
  private async generateChunksForCourt(workPlan: CourtWorkPlan): Promise<WorkChunk[]> {
    const chunks: WorkChunk[] = [];
    
    switch (workPlan.recommendedChunkStrategy) {
      case 'date_range':
        chunks.push(...await this.generateDateRangeChunks(workPlan));
        break;
        
      case 'page_range':
        chunks.push(...await this.generatePageRangeChunks(workPlan));
        break;
        
      case 'hybrid':
        chunks.push(...await this.generateHybridChunks(workPlan));
        break;
    }

    return chunks;
  }

  /**
   * Generate date-based chunks (split by year/quarter)
   */
  private async generateDateRangeChunks(workPlan: CourtWorkPlan): Promise<WorkChunk[]> {
    const chunks: WorkChunk[] = [];
    const targetCasesPerChunk = this.config.coordination.workChunkSize;
    
    // Calculate years to split across
    const yearSpan = workPlan.dateRange.latest.getFullYear() - workPlan.dateRange.earliest.getFullYear();
    const estimatedCasesPerYear = workPlan.totalEstimatedCases / yearSpan;
    
    // Determine chunk size (yearly, quarterly, or monthly)
    let chunkType: 'year' | 'quarter' | 'month';
    if (estimatedCasesPerYear <= targetCasesPerChunk) {
      chunkType = 'year';
    } else if (estimatedCasesPerYear <= targetCasesPerChunk * 4) {
      chunkType = 'quarter';  
    } else {
      chunkType = 'month';
    }

    this.logger.debug(`📅 Using ${chunkType}-based chunks for ${workPlan.court}`);

    // Generate chunks by date ranges (NEWEST TO OLDEST for faster case discovery)
    let currentDate = new Date(workPlan.dateRange.latest);
    let chunkIndex = 0;

    while (currentDate > workPlan.dateRange.earliest) {
      let chunkStart: Date;
      const chunkEnd = new Date(currentDate);

      switch (chunkType) {
        case 'year':
          chunkStart = new Date(currentDate.getFullYear() - 1, 11, 31);
          break;
        case 'quarter':
          chunkStart = new Date(currentDate.getFullYear(), currentDate.getMonth() - 3, 1);
          break;
        case 'month':
          chunkStart = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1);
          break;
      }

      chunkStart = new Date(Math.max(chunkStart.getTime(), workPlan.dateRange.earliest.getTime()));

      const chunk: WorkChunk = {
        id: `${workPlan.court}_date_${chunkIndex++}`,
        court: workPlan.court,
        type: 'date_range',
        dateFrom: chunkStart,
        dateTo: chunkEnd,
        estimatedCases: Math.floor(estimatedCasesPerYear / (chunkType === 'year' ? 1 : chunkType === 'quarter' ? 4 : 12)),
        priority: this.getChunkPriority(chunkStart), // Recent cases are higher priority
        retryCount: 0
      };

      chunks.push(chunk);
      currentDate = new Date(chunkStart.getTime() - 1); // Previous period (going backwards)
    }

    return chunks;
  }

  /**
   * Generate page-based chunks (split by search result pages)
   */
  private async generatePageRangeChunks(workPlan: CourtWorkPlan): Promise<WorkChunk[]> {
    const chunks: WorkChunk[] = [];
    const targetCasesPerChunk = this.config.coordination.workChunkSize;
    
    if (!workPlan.totalPages) {
      this.logger.warn(`No page count available for ${workPlan.court}, falling back to date ranges`);
      return this.generateDateRangeChunks(workPlan);
    }

    const discovery = this.discoveryCache.get(`discovery_${workPlan.court}`);
    const casesPerPage = discovery?.casesPerPage || 20;
    const pagesPerChunk = Math.max(1, Math.floor(targetCasesPerChunk / casesPerPage));

    this.logger.debug(`📄 Using page-based chunks: ${pagesPerChunk} pages per chunk for ${workPlan.court}`);

    let currentPage = 1;
    let chunkIndex = 0;

    while (currentPage <= workPlan.totalPages) {
      const pageEnd = Math.min(currentPage + pagesPerChunk - 1, workPlan.totalPages);
      
      const chunk: WorkChunk = {
        id: `${workPlan.court}_page_${chunkIndex++}`,
        court: workPlan.court,
        type: 'page_range',
        pageStart: currentPage,
        pageEnd: pageEnd,
        estimatedCases: (pageEnd - currentPage + 1) * casesPerPage,
        priority: 'medium', // Page-based chunks have medium priority
        retryCount: 0
      };

      chunks.push(chunk);
      currentPage = pageEnd + 1;
    }

    return chunks;
  }

  /**
   * Generate hybrid chunks (combination of date and page strategies)
   */
  private async generateHybridChunks(workPlan: CourtWorkPlan): Promise<WorkChunk[]> {
    // For hybrid approach, split into large date ranges, then paginate within each
    const yearChunks = await this.generateDateRangeChunks({
      ...workPlan,
      recommendedChunkStrategy: 'date_range'
    });

    const hybridChunks: WorkChunk[] = [];

    // For large year chunks, further split by pages if needed
    for (const yearChunk of yearChunks) {
      if (yearChunk.estimatedCases > this.config.coordination.workChunkSize * 2) {
        // Split this year chunk into smaller page-based chunks
        const subChunks = await this.subdivideChunkByPages(yearChunk, workPlan);
        hybridChunks.push(...subChunks);
      } else {
        // Keep as-is but mark as hybrid
        hybridChunks.push({
          ...yearChunk,
          type: 'hybrid'
        });
      }
    }

    return hybridChunks;
  }

  /**
   * Subdivide a large chunk into page-based sub-chunks
   */
  private async subdivideChunkByPages(chunk: WorkChunk, workPlan: CourtWorkPlan): Promise<WorkChunk[]> {
    // This is a simplified subdivision - in production, you'd actually query
    // the date range to determine how many pages it contains
    const estimatedPagesInChunk = Math.ceil(chunk.estimatedCases / 20);
    const pagesPerSubChunk = Math.max(1, Math.floor(this.config.coordination.workChunkSize / 20));
    
    const subChunks: WorkChunk[] = [];
    let subChunkIndex = 0;
    
    for (let page = 1; page <= estimatedPagesInChunk; page += pagesPerSubChunk) {
      const pageEnd = Math.min(page + pagesPerSubChunk - 1, estimatedPagesInChunk);
      
      subChunks.push({
        id: `${chunk.id}_sub_${subChunkIndex++}`,
        court: chunk.court,
        type: 'hybrid',
        dateFrom: chunk.dateFrom,
        dateTo: chunk.dateTo,
        pageStart: page,
        pageEnd: pageEnd,
        estimatedCases: (pageEnd - page + 1) * 20,
        priority: chunk.priority,
        retryCount: 0
      });
    }

    return subChunks;
  }

  /**
   * Calculate total number of scrapers needed based on court analysis
   */
  private calculateTotalScrapers(courtAnalysis: any): number {
    return courtAnalysis.courts.reduce((total: number, court: any) => {
      return total + (court.recommendedScrapers || 2);
    }, 0);
  }

  /**
   * Determine the dominant court in a URL chunk (for metadata purposes)
   */
  private determineDominantCourt(urls: DiscoveredUrl[]): UKCourt {
    const courtCounts: Record<string, number> = {};
    
    urls.forEach(url => {
      courtCounts[url.court] = (courtCounts[url.court] || 0) + 1;
    });

    // Find court with most URLs in this chunk
    const dominantCourt = Object.entries(courtCounts)
      .sort(([,a], [,b]) => b - a)[0]?.[0];

    return dominantCourt as UKCourt || 'uksc';
  }

  /**
   * Calculate priority for a URL chunk based on the URLs it contains
   */
  private calculateChunkPriority(urls: DiscoveredUrl[]): 'high' | 'medium' | 'low' {
    const priorities = urls.map(url => url.priority);
    
    // If majority are high priority, chunk is high priority
    const highCount = priorities.filter(p => p === 'high').length;
    if (highCount > urls.length / 2) return 'high';
    
    // If majority are medium+ priority, chunk is medium priority
    const mediumPlusCount = priorities.filter(p => p === 'high' || p === 'medium').length;
    if (mediumPlusCount > urls.length / 2) return 'medium';
    
    return 'low';
  }

  /**
   * Validate that chunks don't overlap
   */
  private async validateNoOverlaps(chunks: WorkChunk[]): Promise<void> {
    this.logger.debug('🔍 Validating no overlaps between work chunks...');
    
    // Group chunks by court
    const chunksByCourt = chunks.reduce((groups, chunk) => {
      if (!groups[chunk.court]) {
        groups[chunk.court] = [];
      }
      groups[chunk.court].push(chunk);
      return groups;
    }, {} as Record<string, WorkChunk[]>);

    let overlapCount = 0;

    for (const [court, courtChunks] of Object.entries(chunksByCourt)) {
      // Check date range overlaps
      const dateRangeChunks = courtChunks.filter(c => c.dateFrom && c.dateTo);
      for (let i = 0; i < dateRangeChunks.length; i++) {
        for (let j = i + 1; j < dateRangeChunks.length; j++) {
          const chunk1 = dateRangeChunks[i];
          const chunk2 = dateRangeChunks[j];
          
          if (this.dateRangesOverlap(chunk1, chunk2)) {
            this.logger.warn(`⚠️ Date overlap detected: ${chunk1.id} and ${chunk2.id}`);
            overlapCount++;
          }
        }
      }

      // Check page range overlaps
      const pageRangeChunks = courtChunks.filter(c => c.pageStart && c.pageEnd);
      for (let i = 0; i < pageRangeChunks.length; i++) {
        for (let j = i + 1; j < pageRangeChunks.length; j++) {
          const chunk1 = pageRangeChunks[i];
          const chunk2 = pageRangeChunks[j];
          
          if (this.pageRangesOverlap(chunk1, chunk2)) {
            this.logger.warn(`⚠️ Page overlap detected: ${chunk1.id} and ${chunk2.id}`);
            overlapCount++;
          }
        }
      }
    }

    if (overlapCount > 0) {
      throw new Error(`Validation failed: ${overlapCount} overlaps detected between work chunks`);
    }

    this.logger.info('✅ No overlaps detected - all work chunks are independent');
  }

  private dateRangesOverlap(chunk1: WorkChunk, chunk2: WorkChunk): boolean {
    if (!chunk1.dateFrom || !chunk1.dateTo || !chunk2.dateFrom || !chunk2.dateTo) {
      return false;
    }
    
    return chunk1.dateFrom < chunk2.dateTo && chunk2.dateFrom < chunk1.dateTo;
  }

  private pageRangesOverlap(chunk1: WorkChunk, chunk2: WorkChunk): boolean {
    if (!chunk1.pageStart || !chunk1.pageEnd || !chunk2.pageStart || !chunk2.pageEnd) {
      return false;
    }
    
    return chunk1.pageStart <= chunk2.pageEnd && chunk2.pageStart <= chunk1.pageEnd;
  }

  private getKnownCaseCount(court: UKCourt): number {
    const knownCounts: Record<string, number> = {
      'ewca-civ': 14770,
      'ewhc-admin': 13054,
      'ewhc-ch': 8645,
      'ewca-crim': 7156,
      'ewhc-kb': 6083,
      'ewhc-comm': 3923,
      'ewhc-fam': 2957,
      'ewhc-tcc': 1893,
      'uksc': 940,
      'ukpc': 683
    };
    
    return knownCounts[court] || 1000; // Default estimate
  }

  private getChunkPriority(date: Date): 'high' | 'medium' | 'low' {
    const now = new Date();
    const ageInYears = (now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24 * 365);
    
    if (ageInYears < 2) return 'high';    // Recent cases
    if (ageInYears < 5) return 'medium';  // Moderately recent
    return 'low';                         // Older cases
  }

  /**
   * Get chunk statistics for monitoring
   */
  getChunkStatistics(chunks: WorkChunk[]): {
    totalChunks: number;
    chunksByType: Record<string, number>;
    chunksByPriority: Record<string, number>;
    estimatedTotalCases: number;
    avgCasesPerChunk: number;
  } {
    const stats = {
      totalChunks: chunks.length,
      chunksByType: {} as Record<string, number>,
      chunksByPriority: {} as Record<string, number>,
      estimatedTotalCases: 0,
      avgCasesPerChunk: 0
    };

    chunks.forEach(chunk => {
      stats.chunksByType[chunk.type] = (stats.chunksByType[chunk.type] || 0) + 1;
      stats.chunksByPriority[chunk.priority] = (stats.chunksByPriority[chunk.priority] || 0) + 1;
      stats.estimatedTotalCases += chunk.estimatedCases;
    });

    stats.avgCasesPerChunk = stats.totalChunks > 0 ? stats.estimatedTotalCases / stats.totalChunks : 0;

    return stats;
  }
}