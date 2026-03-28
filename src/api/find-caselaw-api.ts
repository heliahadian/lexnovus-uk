import axios, { AxiosResponse } from 'axios';
import { Logger } from '../utils/logger';
import * as fs from 'fs';
import * as path from 'path';
import { parseStringPromise } from 'xml2js';
import { AkomaNtosoParser } from './akomantoso-parser';
import { UKCase } from '../scraper/types';

export interface CaseLawDocument {
  id: string;
  title: string;
  uri: string;
  neutralCitation?: string;
  court: string;
  published: Date;
  updated: Date;
  xmlUrl: string;
  pdfUrl?: string;
  slug: string;
  contentHash: string;
}

export interface AtomFeedResponse {
  documents: CaseLawDocument[];
  totalPages: number;
  currentPage: number;
  hasNext: boolean;
  nextUrl?: string;
}

export interface ApiDownloadStats {
  totalDocuments: number;
  downloadedDocuments: number;
  failedDocuments: number;
  currentPage: number;
  totalPages: number;
  startTime: Date;
  estimatedCompletion?: Date;
  avgDownloadRate: number; // docs per minute
}

export interface ApiDownloadFilters {
  courts?: string[]; // Filter by specific courts
  query?: string; // Full text search
  party?: string; // Party name
  judge?: string; // Judge name
}

/**
 * Official Find Case Law API Client
 * 
 * Uses the official National Archives API for downloading all UK court cases.
 * Rate limit: 1000 requests per 5 minutes (much better than scraping!)
 * 
 * Features:
 * - Bulk download all ~71,520 cases
 * - Proper pagination handling
 * - XML and PDF access
 * - Progress tracking
 * - Error recovery
 */
export class FindCaseLawAPI {
  private logger = new Logger('FindCaseLawAPI');
  private baseUrl = 'https://caselaw.nationalarchives.gov.uk';
  private requestCount = 0;
  private requestWindow: number[] = []; // Track request times for rate limiting
  
  constructor() {
    this.logger.info('🏛️ Official Find Case Law API client initialized');
  }

  /**
   * Download ALL UK court cases using the official API
   */
  async downloadAllCases(outputDir: string, filters?: ApiDownloadFilters): Promise<ApiDownloadStats> {
    this.logger.info('🚀 Starting COMPLETE UK case law download via official API...');
    
    const stats: ApiDownloadStats = {
      totalDocuments: 0,
      downloadedDocuments: 0,
      failedDocuments: 0,
      currentPage: 1,
      totalPages: 0,
      startTime: new Date(),
      avgDownloadRate: 0
    };

    // Ensure output directory exists
    await this.ensureDirectoryExists(outputDir);
    
    try {
      // First, get the total count
      const firstPage = await this.getAtomFeed(1, 50, filters); // Max per page
      stats.totalPages = firstPage.totalPages;
      stats.totalDocuments = firstPage.totalPages * 50; // Approximate
      
      this.logger.info(`📊 Discovery complete: ~${stats.totalDocuments} cases across ${stats.totalPages} pages`);
      
      // Process all pages
      let currentPage = 1;
      let hasMore = true;
      
      while (hasMore && currentPage <= stats.totalPages) {
        try {
          this.logger.info(`📄 Processing page ${currentPage}/${stats.totalPages}...`);
          
          const feedData = await this.getAtomFeed(currentPage, 50, filters);
          stats.currentPage = currentPage;
          
          // Download all cases from this page
          for (const doc of feedData.documents) {
            try {
              await this.downloadCaseXML(doc, outputDir);
              stats.downloadedDocuments++;
              
              // Log progress periodically
              if (stats.downloadedDocuments % 100 === 0) {
                const elapsed = Date.now() - stats.startTime.getTime();
                stats.avgDownloadRate = (stats.downloadedDocuments / elapsed) * 60000; // per minute
                
                const remaining = stats.totalDocuments - stats.downloadedDocuments;
                const etaMs = remaining / stats.avgDownloadRate * 60000;
                stats.estimatedCompletion = new Date(Date.now() + etaMs);
                
                this.logger.info(`✅ Downloaded ${stats.downloadedDocuments}/${stats.totalDocuments} cases`);
                this.logger.info(`📈 Rate: ${stats.avgDownloadRate.toFixed(1)} cases/min`);
                this.logger.info(`⏰ ETA: ${stats.estimatedCompletion.toLocaleTimeString()}`);
              }
              
            } catch (error) {
              stats.failedDocuments++;
              this.logger.warn(`❌ Failed to download ${doc.uri}:`, error);
            }
          }
          
          // Move to next page
          hasMore = feedData.hasNext;
          currentPage++;
          
          // Respect rate limiting
          await this.respectRateLimit();
          
        } catch (error) {
          this.logger.error(`❌ Failed to process page ${currentPage}:`, error);
          currentPage++; // Skip this page and continue
        }
      }
      
      const elapsed = Date.now() - stats.startTime.getTime();
      this.logger.info(`🎉 COMPLETE! Downloaded ${stats.downloadedDocuments} cases in ${elapsed / 1000}s`);
      this.logger.info(`📊 Success rate: ${((stats.downloadedDocuments / stats.totalDocuments) * 100).toFixed(1)}%`);
      
      return stats;
      
    } catch (error) {
      this.logger.error('❌ Mass download failed:', error);
      throw error;
    }
  }

  /**
   * Get documents from atom feed with pagination
   */
  async getAtomFeed(page: number = 1, perPage: number = 50, filters?: ApiDownloadFilters): Promise<AtomFeedResponse> {
    return this.retryOnRateLimit(async () => {
      return this._getAtomFeed(page, perPage, filters);
    });
  }

  /**
   * Internal method for getting atom feed without retry logic
   */
  private async _getAtomFeed(page: number = 1, perPage: number = 50, filters?: ApiDownloadFilters): Promise<AtomFeedResponse> {
    // Build URL with filters
    const params = new URLSearchParams({
      page: page.toString(),
      per_page: perPage.toString()
    });
    
    // Add filter parameters
    if (filters?.courts) {
      filters.courts.forEach(court => params.append('court', court));
    }
    if (filters?.query) {
      params.append('query', filters.query);
    }
    if (filters?.party) {
      params.append('party', filters.party);
    }
    if (filters?.judge) {
      params.append('judge', filters.judge);
    }
    
    const url = `${this.baseUrl}/atom.xml?${params.toString()}`;
    
    try {
      this.logger.debug(`🔍 Fetching atom feed: page ${page}${filters?.courts ? ` (courts: ${filters.courts.join(',')})` : ''}`);
      const response = await axios.get(url);
      
      // Parse XML response
      const parsedXml = await parseStringPromise(response.data);
      const feed = parsedXml.feed;
      
      // Extract pagination info
      const lastLink = feed.link?.find((l: any) => l.$.rel === 'last');
      const nextLink = feed.link?.find((l: any) => l.$.rel === 'next');
      
      let totalPages = page; // fallback
      if (lastLink) {
        const lastUrl = new URL(lastLink.$.href);
        totalPages = parseInt(lastUrl.searchParams.get('page') || '1');
      }
      
      // Extract documents
      const documents: CaseLawDocument[] = [];
      
      if (feed.entry && Array.isArray(feed.entry)) {
        for (const entry of feed.entry) {
          const doc: CaseLawDocument = {
            id: entry.id[0],
            title: entry.title[0],
            uri: entry['tna:uri'][0],
            published: new Date(entry.published[0]),
            updated: new Date(entry.updated[0]),
            court: entry.author[0].name[0],
            xmlUrl: '',
            slug: '',
            contentHash: entry['tna:contenthash'][0]
          };

          // Find XML link
          const xmlLink = entry.link?.find((l: any) => l.$.type === 'application/akn+xml');
          if (xmlLink) {
            doc.xmlUrl = xmlLink.$.href;
          }

          // Find PDF link
          const pdfLink = entry.link?.find((l: any) => l.$.type === 'application/pdf');
          if (pdfLink) {
            doc.pdfUrl = pdfLink.$.href;
          }

          // Extract identifiers
          if (entry['tna:identifier']) {
            for (const identifier of entry['tna:identifier']) {
              if (identifier.$.type === 'ukncn') {
                doc.neutralCitation = identifier._;
                doc.slug = identifier.$.slug;
              }
            }
          }

          documents.push(doc);
        }
      }
      
      this.trackRequest();
      
      return {
        documents,
        totalPages,
        currentPage: page,
        hasNext: !!nextLink,
        nextUrl: nextLink?.$.href
      };
      
    } catch (error) {
      this.logger.error(`❌ Failed to fetch atom feed page ${page}:`, error);
      throw error;
    }
  }

  /**
   * Download XML content for a specific case
   */
  async downloadCaseXML(doc: CaseLawDocument, outputDir: string): Promise<void> {
    return this.retryOnRateLimit(async () => {
      return this._downloadCaseXML(doc, outputDir);
    });
  }

  /**
   * Internal method for downloading XML without retry logic
   */
  private async _downloadCaseXML(doc: CaseLawDocument, outputDir: string): Promise<void> {
    if (!doc.xmlUrl) {
      throw new Error(`No XML URL available for ${doc.uri}`);
    }

    try {
      const response = await axios.get(doc.xmlUrl);
      
      // Generate filename based on URI and citation
      const filename = this.generateFilename(doc);
      const filepath = path.join(outputDir, filename);
      
      // Save XML content
      await fs.promises.writeFile(filepath, response.data, 'utf8');
      
      // Also save metadata as JSON
      const metadataPath = path.join(outputDir, filename.replace('.xml', '.metadata.json'));
      await fs.promises.writeFile(metadataPath, JSON.stringify(doc, null, 2), 'utf8');
      
      this.trackRequest();
      
      this.logger.debug(`💾 Saved: ${filename}`);
      
    } catch (error) {
      this.logger.error(`❌ Failed to download XML for ${doc.uri}:`, error);
      throw error;
    }
  }

  /**
   * Generate safe filename from document info
   */
  private generateFilename(doc: CaseLawDocument): string {
    let name = doc.uri.replace(/[\/\\:*?"<>|]/g, '_');
    
    if (doc.neutralCitation) {
      const citation = doc.neutralCitation.replace(/[\/\\:*?"<>|]/g, '_');
      name = `${citation}_${name}`;
    }
    
    return `${name}.xml`;
  }

  /**
   * Ensure directory exists
   */
  private async ensureDirectoryExists(dirPath: string): Promise<void> {
    try {
      await fs.promises.access(dirPath);
    } catch {
      await fs.promises.mkdir(dirPath, { recursive: true });
      this.logger.info(`📁 Created directory: ${dirPath}`);
    }
  }

  /**
   * Track API requests for rate limiting
   */
  private trackRequest(): void {
    const now = Date.now();
    this.requestWindow.push(now);
    
    // Remove requests older than 5 minutes
    this.requestWindow = this.requestWindow.filter(time => now - time < 5 * 60 * 1000);
    this.requestCount = this.requestWindow.length;
  }

  /**
   * Respect rate limiting (1000 requests per 5 minutes)
   */
  private async respectRateLimit(): Promise<void> {
    const maxRequests = 950; // Use 95% of limit (950 out of 1000)
    
    if (this.requestCount >= maxRequests) {
      const oldestRequest = Math.min(...this.requestWindow);
      const waitTime = (5 * 60 * 1000) - (Date.now() - oldestRequest) + 2000; // Only 2 seconds buffer
      
      if (waitTime > 0) {
        this.logger.warn(`⏳ Rate limit approaching, waiting ${Math.ceil(waitTime / 1000)}s...`);
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
    }
    
    // No delay between requests - maximize speed!
    // 200 requests/min = 3.33 requests/sec = 300ms between requests
    // But we batch them, so no delay needed
  }

  /**
   * Get current rate limiting status
   */
  getRateLimitStatus(): {
    requestsInWindow: number;
    maxRequests: number;
    windowResetTime: Date;
  } {
    const oldestRequest = this.requestWindow.length > 0 ? Math.min(...this.requestWindow) : Date.now();
    
    return {
      requestsInWindow: this.requestCount,
      maxRequests: 1000,
      windowResetTime: new Date(oldestRequest + 5 * 60 * 1000)
    };
  }

  /**
   * Retry mechanism for rate limiting errors
   */
  private async retryOnRateLimit<T>(operation: () => Promise<T>, maxRetries: number = 3): Promise<T> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await operation();
      } catch (error: any) {
        if (error.response?.status === 429 && attempt < maxRetries) {
          const delay = Math.pow(2, attempt) * 30000; // Exponential backoff: 30s, 60s, 120s
          this.logger.warn(`⏳ Rate limit hit (429), attempt ${attempt}/${maxRetries}. Waiting ${delay / 1000}s...`);
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        throw error;
      }
    }
    throw new Error('Max retries exceeded');
  }

  // ============================================================
  // NEW: Methods for downloading and parsing into UKCase objects
  // ============================================================

  private parser = new AkomaNtosoParser();

  /**
   * Download a single case and parse into UKCase object
   */
  async downloadAndParseCase(doc: CaseLawDocument): Promise<UKCase | null> {
    return this.retryOnRateLimit(async () => {
      if (!doc.xmlUrl) {
        this.logger.warn(`No XML URL for ${doc.uri}`);
        return null;
      }

      try {
        const response = await axios.get(doc.xmlUrl);
        this.trackRequest();

        const ukCase = await this.parser.parse(response.data, doc.xmlUrl);
        return ukCase;
      } catch (error) {
        this.logger.error(`Failed to download/parse ${doc.uri}:`, error);
        return null;
      }
    });
  }

  /**
   * Download a page of cases and return as UKCase array
   */
  async downloadPageAsCases(page: number, perPage: number = 50, filters?: ApiDownloadFilters): Promise<{
    cases: UKCase[];
    hasNext: boolean;
    totalPages: number;
    failedCount: number;
  }> {
    const feedData = await this.getAtomFeed(page, perPage, filters);
    const cases: UKCase[] = [];
    let failedCount = 0;

    for (const doc of feedData.documents) {
      const ukCase = await this.downloadAndParseCase(doc);
      if (ukCase) {
        cases.push(ukCase);
      } else {
        failedCount++;
      }
      await this.respectRateLimit();
    }

    return {
      cases,
      hasNext: feedData.hasNext,
      totalPages: feedData.totalPages,
      failedCount
    };
  }

  /**
   * Download all cases and write to JSONL batch files
   * Uses court + year batching strategy
   */
  async downloadAllToJsonl(
    outputDir: string,
    filters?: ApiDownloadFilters,
    options: {
      onProgress?: (stats: BatchDownloadProgress) => void;
      startPage?: number;
      maxPages?: number;
    } = {}
  ): Promise<BatchDownloadResult> {
    this.logger.info('🚀 Starting batched JSONL download...');

    const stats: BatchDownloadResult = {
      totalCases: 0,
      successfulCases: 0,
      failedCases: 0,
      batchFiles: [],
      startTime: new Date(),
      endTime: new Date()
    };

    // Ensure output directories exist
    const batchDir = path.join(outputDir, 'batches');
    await fs.promises.mkdir(batchDir, { recursive: true });

    // Track batch file handles for each court+year combination
    const batchWriters = new Map<string, fs.WriteStream>();

    try {
      // Get first page to determine total
      const firstPage = await this.getAtomFeed(options.startPage || 1, 50, filters);
      const totalPages = options.maxPages
        ? Math.min(firstPage.totalPages, options.maxPages)
        : firstPage.totalPages;

      this.logger.info(`📊 Total pages to process: ${totalPages}`);

      // Process all pages
      for (let page = options.startPage || 1; page <= totalPages; page++) {
        this.logger.info(`📄 Processing page ${page}/${totalPages}...`);

        try {
          const result = await this.downloadPageAsCases(page, 50, filters);

          // Write each case to appropriate batch file
          for (const ukCase of result.cases) {
            const batchKey = this.getBatchKey(ukCase);
            const batchPath = path.join(batchDir, `${batchKey}.jsonl`);

            // Get or create writer for this batch
            if (!batchWriters.has(batchKey)) {
              const writer = fs.createWriteStream(batchPath, { flags: 'a' });
              batchWriters.set(batchKey, writer);
              if (!stats.batchFiles.includes(batchPath)) {
                stats.batchFiles.push(batchPath);
              }
            }

            // Write case as single JSON line
            const writer = batchWriters.get(batchKey)!;
            writer.write(JSON.stringify(ukCase) + '\n');
            stats.successfulCases++;
          }

          stats.failedCases += result.failedCount;
          stats.totalCases += result.cases.length + result.failedCount;

          // Report progress
          if (options.onProgress) {
            options.onProgress({
              currentPage: page,
              totalPages,
              casesProcessed: stats.successfulCases,
              casesFailedTotal: stats.failedCases,
              batchFilesCreated: stats.batchFiles.length
            });
          }

          // Log progress every 10 pages
          if (page % 10 === 0) {
            this.logger.info(`✅ Progress: ${stats.successfulCases} cases processed, ${stats.batchFiles.length} batch files`);
          }

        } catch (error) {
          this.logger.error(`❌ Page ${page} failed:`, error);
        }
      }

    } finally {
      // Close all batch writers
      const writers = Array.from(batchWriters.values());
      for (const writer of writers) {
        writer.end();
      }
    }

    stats.endTime = new Date();

    // Write progress file for resume capability
    const progressFile = path.join(outputDir, 'progress.json');
    await fs.promises.writeFile(progressFile, JSON.stringify({
      lastUpdated: stats.endTime.toISOString(),
      totalCases: stats.totalCases,
      successfulCases: stats.successfulCases,
      failedCases: stats.failedCases,
      batchFiles: stats.batchFiles,
      durationMs: stats.endTime.getTime() - stats.startTime.getTime()
    }, null, 2));

    this.logger.info(`🎉 Download complete! ${stats.successfulCases} cases in ${stats.batchFiles.length} batch files`);
    return stats;
  }

  /**
   * Determine batch file key based on case court and date
   */
  private getBatchKey(ukCase: UKCase): string {
    const courtCode = this.getCourtCode(ukCase.court);
    const year = ukCase.judgmentDate.getFullYear();

    // For large courts (EWHC), also split by quarter
    if (courtCode.startsWith('ewhc')) {
      const quarter = Math.ceil((ukCase.judgmentDate.getMonth() + 1) / 3);
      return `${courtCode}_${year}_q${quarter}`;
    }

    // For small courts (UKSC, UKPC), single file for all years
    if (courtCode === 'uksc' || courtCode === 'ukpc') {
      return courtCode;
    }

    // For medium courts, batch by year
    return `${courtCode}_${year}`;
  }

  /**
   * Convert UKCourt enum to file-safe court code
   */
  private getCourtCode(court: string): string {
    const courtMap: Record<string, string> = {
      'Supreme Court': 'uksc',
      'Court of Appeal (Civil)': 'ewca_civ',
      'Court of Appeal (Criminal)': 'ewca_crim',
      "High Court (King's Bench)": 'ewhc_kb',
      'High Court (Chancery)': 'ewhc_ch',
      'High Court (Family)': 'ewhc_fam',
      'High Court (Administrative)': 'ewhc_admin',
      'Upper Tribunal': 'ukut',
      'First-tier Tribunal': 'ukftt'
    };
    return courtMap[court] || 'other';
  }

  /**
   * Load cases from a JSONL batch file
   */
  async loadBatchFile(batchFilePath: string): Promise<UKCase[]> {
    const content = await fs.promises.readFile(batchFilePath, 'utf-8');
    const lines = content.trim().split('\n').filter(line => line.length > 0);

    return lines.map(line => {
      const parsed = JSON.parse(line);
      // Convert date strings back to Date objects
      parsed.judgmentDate = new Date(parsed.judgmentDate);
      parsed.scrapedAt = new Date(parsed.scrapedAt);
      if (parsed.lastUpdated) parsed.lastUpdated = new Date(parsed.lastUpdated);
      return parsed as UKCase;
    });
  }

  /**
   * Stream cases from a JSONL file (memory-efficient for large files)
   */
  async *streamBatchFile(batchFilePath: string): AsyncGenerator<UKCase> {
    const fileStream = fs.createReadStream(batchFilePath, { encoding: 'utf-8' });
    let buffer = '';

    for await (const chunk of fileStream) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // Keep incomplete line in buffer

      for (const line of lines) {
        if (line.trim()) {
          const parsed = JSON.parse(line);
          parsed.judgmentDate = new Date(parsed.judgmentDate);
          parsed.scrapedAt = new Date(parsed.scrapedAt);
          if (parsed.lastUpdated) parsed.lastUpdated = new Date(parsed.lastUpdated);
          yield parsed as UKCase;
        }
      }
    }

    // Handle last line
    if (buffer.trim()) {
      const parsed = JSON.parse(buffer);
      parsed.judgmentDate = new Date(parsed.judgmentDate);
      parsed.scrapedAt = new Date(parsed.scrapedAt);
      if (parsed.lastUpdated) parsed.lastUpdated = new Date(parsed.lastUpdated);
      yield parsed as UKCase;
    }
  }
}

// New interfaces for batch downloading
export interface BatchDownloadProgress {
  currentPage: number;
  totalPages: number;
  casesProcessed: number;
  casesFailedTotal: number;
  batchFilesCreated: number;
}

export interface BatchDownloadResult {
  totalCases: number;
  successfulCases: number;
  failedCases: number;
  batchFiles: string[];
  startTime: Date;
  endTime: Date;
}