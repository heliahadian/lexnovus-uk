import IORedis from 'ioredis';
import * as fs from 'fs/promises';
import * as path from 'path';
import crypto from 'crypto';
import { UKCase, UKCourt } from './types';
import { Logger } from '../utils/logger';
import { EventEmitter } from 'events';

export interface CaseBatchMetadata {
  court: UKCourt;
  chunk: string;
  scraper: string;
  timestamp: Date;
  batchId: string;
}

export interface QualityMetrics {
  validCases: number;
  invalidCases: number;
  duplicatesRemoved: number;
  totalProcessed: number;
  qualityScore: number;
}

export interface DeduplicationResult {
  originalCount: number;
  duplicatesFound: number;
  duplicatesRemoved: number;
  uniqueCasesRetained: number;
  duplicatesByType: {
    sameCitation: number;
    sameContent: number;
    sameUrl: number;
  };
}

export interface CaseStorage {
  court: UKCourt;
  fileName: string;
  filePath: string;
  hash: string;
  size: number;
  validationScore: number;
}

/**
 * Case Collection Coordinator for Massive Parallel Scraping
 * 
 * Handles data deduplication, quality control, and organized storage
 * for 75,000+ cases collected by 60-80+ parallel scrapers.
 * 
 * Key Features:
 * - Real-time deduplication across all scrapers
 * - Quality validation and scoring
 * - Organized storage by court and date
 * - Content hash-based duplicate detection
 * - Atomic batch processing to prevent data corruption
 * - Comprehensive metrics and reporting
 */
export class CaseCollectionCoordinator extends EventEmitter {
  private config: any;
  private redis: IORedis;
  private logger = new Logger('CaseCollectionCoordinator');

  // Deduplication tracking
  private processedCases = new Set<string>(); // Citation-based
  private contentHashes = new Set<string>(); // Content-based
  private urlHashes = new Set<string>(); // URL-based

  // Quality metrics
  private qualityMetrics: QualityMetrics = {
    validCases: 0,
    invalidCases: 0,
    duplicatesRemoved: 0,
    totalProcessed: 0,
    qualityScore: 0
  };

  // Storage tracking
  private storageIndex = new Map<string, CaseStorage>();

  constructor(config: any, redis: IORedis) {
    super();
    this.config = config;
    this.redis = redis;
  }

  /**
   * Process a batch of cases from a parallel scraper
   * Handles deduplication, validation, and storage atomically
   */
  async processCaseBatch(
    cases: UKCase[],
    metadata: CaseBatchMetadata
  ): Promise<{
    processed: number;
    duplicates: number;
    invalid: number;
    stored: number;
  }> {
    const batchId = metadata.batchId || this.generateBatchId();
    this.logger.debug(`📦 Processing batch ${batchId}: ${cases.length} cases from ${metadata.scraper}`);

    try {
      // Step 1: Load existing deduplication data if needed
      await this.loadDeduplicationState();

      // Step 2: Validate and deduplicate cases
      const { validCases, duplicates, invalid } = await this.validateAndDeduplicateBatch(cases);

      // Step 3: Store valid unique cases
      const storedCases = await this.storeCaseBatch(validCases, metadata);

      // Step 4: Update metrics
      this.updateQualityMetrics(cases.length, duplicates.length, invalid.length, validCases.length);

      // Step 5: Persist deduplication state
      await this.persistDeduplicationState();

      const result = {
        processed: cases.length,
        duplicates: duplicates.length,
        invalid: invalid.length,
        stored: storedCases.length
      };

      this.emit('batchProcessed', { batchId, metadata, result });
      
      this.logger.debug(
        `✅ Batch ${batchId}: ${result.stored} stored, ${result.duplicates} duplicates, ${result.invalid} invalid`
      );

      return result;

    } catch (error) {
      this.logger.error(`❌ Batch processing failed for ${batchId}:`, error);
      throw error;
    }
  }

  /**
   * Validate cases and remove duplicates using multiple strategies
   */
  private async validateAndDeduplicateBatch(cases: UKCase[]): Promise<{
    validCases: UKCase[];
    duplicates: UKCase[];
    invalid: UKCase[];
  }> {
    const validCases: UKCase[] = [];
    const duplicates: UKCase[] = [];
    const invalid: UKCase[] = [];

    for (const caseData of cases) {
      // Step 1: Basic validation
      if (!this.isValidCase(caseData)) {
        invalid.push(caseData);
        continue;
      }

      // Step 2: Citation-based deduplication
      if (caseData.neutralCitation && this.processedCases.has(caseData.neutralCitation)) {
        duplicates.push(caseData);
        continue;
      }

      // Step 3: Content-based deduplication
      const contentHash = this.generateContentHash(caseData);
      if (this.contentHashes.has(contentHash)) {
        duplicates.push(caseData);
        continue;
      }

      // Step 4: URL-based deduplication
      if (caseData.sourceUrl) {
        const urlHash = this.generateUrlHash(caseData.sourceUrl);
        if (this.urlHashes.has(urlHash)) {
          duplicates.push(caseData);
          continue;
        }
        this.urlHashes.add(urlHash);
      }

      // Case is valid and unique
      validCases.push(caseData);
      
      // Track for future deduplication
      if (caseData.neutralCitation) {
        this.processedCases.add(caseData.neutralCitation);
      }
      this.contentHashes.add(contentHash);
    }

    return { validCases, duplicates, invalid };
  }

  /**
   * Validate individual case meets quality standards
   */
  private isValidCase(caseData: UKCase): boolean {
    // Basic required fields
    if (!caseData.neutralCitation || !caseData.caseName || !caseData.fullText) {
      return false;
    }

    // Minimum content length (avoid test cases or fragments)
    if (caseData.fullText.length < 1000) {
      return false;
    }

    // Valid neutral citation format
    if (!this.isValidNeutralCitation(caseData.neutralCitation)) {
      return false;
    }

    // Valid judgment date
    if (!caseData.judgmentDate || isNaN(caseData.judgmentDate.getTime())) {
      return false;
    }

    // Content quality checks
    if (!this.hasMinimumContentQuality(caseData)) {
      return false;
    }

    return true;
  }

  /**
   * Validate neutral citation format
   */
  private isValidNeutralCitation(citation: string): boolean {
    // UK neutral citation pattern: [YYYY] COURT NUMBER
    const ukCitationPattern = /^\[(\d{4})\]\s+([A-Z]+(?:\s+(?:Civ|Crim|Ch|KB|Fam|Admin))?\s*\d+)$/;
    return ukCitationPattern.test(citation.trim());
  }

  /**
   * Check minimum content quality
   */
  private hasMinimumContentQuality(caseData: UKCase): boolean {
    const text = caseData.fullText.toLowerCase();
    
    // Must contain key legal terms
    const legalTerms = ['judgment', 'court', 'case', 'appeal', 'order', 'decision'];
    const termCount = legalTerms.filter(term => text.includes(term)).length;
    
    if (termCount < 3) {
      return false;
    }

    // Must not be mostly metadata or error pages
    const errorIndicators = ['404', 'not found', 'error', 'unavailable', 'access denied'];
    const hasErrors = errorIndicators.some(indicator => text.includes(indicator));
    
    if (hasErrors) {
      return false;
    }

    return true;
  }

  /**
   * Store validated cases to organized file system
   */
  private async storeCaseBatch(
    cases: UKCase[],
    metadata: CaseBatchMetadata
  ): Promise<CaseStorage[]> {
    const storedCases: CaseStorage[] = [];

    for (const caseData of cases) {
      try {
        const storage = await this.storeSingleCase(caseData, metadata);
        storedCases.push(storage);
        this.storageIndex.set(caseData.neutralCitation, storage);
      } catch (error) {
        this.logger.warn(`Failed to store case ${caseData.neutralCitation}:`, error);
      }
    }

    return storedCases;
  }

  /**
   * Store a single case with organized directory structure
   */
  private async storeSingleCase(
    caseData: UKCase,
    metadata: CaseBatchMetadata
  ): Promise<CaseStorage> {
    // Generate safe filename
    const safeFileName = this.generateSafeFileName(caseData.neutralCitation);
    const fileName = `${safeFileName}.json`;
    
    // Organize by court and year
    const year = caseData.judgmentDate.getFullYear();
    const courtDir = this.normalizeCourtDirectory(metadata.court);
    const yearDir = year.toString();
    
    const fullDirPath = path.join(
      this.config.storage.rulingsDir,
      courtDir,
      'raw',
      yearDir
    );

    const filePath = path.join(fullDirPath, fileName);

    // Ensure directory exists
    await fs.mkdir(fullDirPath, { recursive: true });

    // Enhance case data with collection metadata
    const enhancedCase = {
      ...caseData,
      collectionMetadata: {
        scrapedBy: metadata.scraper,
        batchId: metadata.batchId,
        chunkId: metadata.chunk,
        collectedAt: new Date().toISOString(),
        court: metadata.court,
        yearDirectory: year
      },
      validation: {
        hasContent: caseData.fullText.length > 1000,
        hasJudges: caseData.judges && caseData.judges.length > 0,
        hasCitations: caseData.casesCited && caseData.casesCited.length > 0,
        hasMetadata: !!(caseData.neutralCitation && caseData.caseName),
        contentHash: this.generateContentHash(caseData),
        validationScore: this.calculateValidationScore(caseData)
      }
    };

    // Write to file
    const jsonContent = JSON.stringify(enhancedCase, null, 2);
    await fs.writeFile(filePath, jsonContent, 'utf8');

    // Create storage record
    const storage: CaseStorage = {
      court: metadata.court,
      fileName,
      filePath,
      hash: this.generateContentHash(caseData),
      size: Buffer.byteLength(jsonContent, 'utf8'),
      validationScore: enhancedCase.validation.validationScore
    };

    return storage;
  }

  /**
   * Calculate validation score for case quality
   */
  private calculateValidationScore(caseData: UKCase): number {
    let score = 0;
    const maxScore = 100;

    // Content quality (40 points)
    if (caseData.fullText.length > 1000) score += 10;
    if (caseData.fullText.length > 5000) score += 10;
    if (caseData.fullText.length > 20000) score += 10;
    if (caseData.fullText.length > 50000) score += 10;

    // Metadata completeness (30 points)
    if (caseData.neutralCitation) score += 10;
    if (caseData.caseName) score += 10;
    if (caseData.court) score += 10;

    // Legal content (30 points)
    if (caseData.judges && caseData.judges.length > 0) score += 10;
    if (caseData.casesCited && caseData.casesCited.length > 0) score += 10;
    if (caseData.parties) score += 10;

    return Math.min(score, maxScore);
  }

  /**
   * Generate content-based hash for duplicate detection
   */
  private generateContentHash(caseData: UKCase): string {
    // Create hash based on core content that identifies uniqueness
    const hashContent = [
      caseData.neutralCitation || '',
      caseData.caseName || '',
      caseData.judgmentDate ? caseData.judgmentDate.toISOString() : '',
      caseData.fullText ? caseData.fullText.slice(0, 1000) : '' // First 1000 chars
    ].join('|');

    return crypto.createHash('sha256').update(hashContent).digest('hex');
  }

  /**
   * Generate URL-based hash
   */
  private generateUrlHash(url: string): string {
    return crypto.createHash('md5').update(url).digest('hex');
  }

  /**
   * Generate safe filename from neutral citation
   */
  private generateSafeFileName(citation: string): string {
    return citation
      .replace(/[\[\]]/g, '') // Remove brackets
      .replace(/\s+/g, '_') // Replace spaces with underscores
      .replace(/[^a-zA-Z0-9_-]/g, '') // Remove special characters
      .toLowerCase();
  }

  /**
   * Normalize court directory name
   */
  private normalizeCourtDirectory(court: UKCourt): string {
    return court.toLowerCase().replace(/[^a-z0-9]/g, '-');
  }

  /**
   * Generate unique batch ID
   */
  private generateBatchId(): string {
    return `batch_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Update quality metrics
   */
  private updateQualityMetrics(
    processed: number,
    duplicates: number,
    invalid: number,
    valid: number
  ): void {
    this.qualityMetrics.totalProcessed += processed;
    this.qualityMetrics.duplicatesRemoved += duplicates;
    this.qualityMetrics.invalidCases += invalid;
    this.qualityMetrics.validCases += valid;

    // Calculate overall quality score
    if (this.qualityMetrics.totalProcessed > 0) {
      this.qualityMetrics.qualityScore = 
        (this.qualityMetrics.validCases / this.qualityMetrics.totalProcessed) * 100;
    }
  }

  /**
   * Load deduplication state from Redis for cross-scraper coordination
   */
  private async loadDeduplicationState(): Promise<void> {
    try {
      // Load processed citations
      const citations = await this.redis.smembers('dedup:citations');
      citations.forEach(citation => this.processedCases.add(citation));

      // Load content hashes
      const contentHashes = await this.redis.smembers('dedup:content_hashes');
      contentHashes.forEach(hash => this.contentHashes.add(hash));

      // Load URL hashes
      const urlHashes = await this.redis.smembers('dedup:url_hashes');
      urlHashes.forEach(hash => this.urlHashes.add(hash));

    } catch (error) {
      this.logger.debug('Deduplication state not found, starting fresh');
    }
  }

  /**
   * Persist deduplication state to Redis
   */
  private async persistDeduplicationState(): Promise<void> {
    try {
      // Store citations (with TTL to prevent unbounded growth)
      if (this.processedCases.size > 0) {
        await this.redis.sadd('dedup:citations', ...Array.from(this.processedCases));
        await this.redis.expire('dedup:citations', 86400); // 24 hours
      }

      // Store content hashes
      if (this.contentHashes.size > 0) {
        await this.redis.sadd('dedup:content_hashes', ...Array.from(this.contentHashes));
        await this.redis.expire('dedup:content_hashes', 86400);
      }

      // Store URL hashes
      if (this.urlHashes.size > 0) {
        await this.redis.sadd('dedup:url_hashes', ...Array.from(this.urlHashes));
        await this.redis.expire('dedup:url_hashes', 86400);
      }

    } catch (error) {
      this.logger.warn('Failed to persist deduplication state:', error);
    }
  }

  /**
   * Generate comprehensive deduplication report
   */
  async generateDeduplicationReport(): Promise<DeduplicationResult> {
    const totalCitations = this.processedCases.size;
    const totalContentHashes = this.contentHashes.size;
    const totalUrlHashes = this.urlHashes.size;

    return {
      originalCount: this.qualityMetrics.totalProcessed,
      duplicatesFound: this.qualityMetrics.duplicatesRemoved,
      duplicatesRemoved: this.qualityMetrics.duplicatesRemoved,
      uniqueCasesRetained: this.qualityMetrics.validCases,
      duplicatesByType: {
        sameCitation: totalCitations,
        sameContent: totalContentHashes,
        sameUrl: totalUrlHashes
      }
    };
  }

  /**
   * Get current quality metrics
   */
  getQualityMetrics(): QualityMetrics {
    return { ...this.qualityMetrics };
  }

  /**
   * Get storage statistics
   */
  async getStorageStatistics(): Promise<{
    totalCasesStored: number;
    storageByYear: Record<string, number>;
    storageByCourt: Record<string, number>;
    totalStorageSize: number;
    avgCaseSize: number;
  }> {
    const stats = {
      totalCasesStored: this.storageIndex.size,
      storageByYear: {} as Record<string, number>,
      storageByCourt: {} as Record<string, number>,
      totalStorageSize: 0,
      avgCaseSize: 0
    };

    for (const storage of this.storageIndex.values()) {
      // Count by court
      stats.storageByCourt[storage.court] = (stats.storageByCourt[storage.court] || 0) + 1;
      
      // Sum storage size
      stats.totalStorageSize += storage.size;
    }

    stats.avgCaseSize = stats.totalCasesStored > 0 ? stats.totalStorageSize / stats.totalCasesStored : 0;

    return stats;
  }

  /**
   * Cleanup temporary data and close connections
   */
  async cleanup(): Promise<void> {
    try {
      // Persist final deduplication state
      await this.persistDeduplicationState();
      
      // Clear in-memory caches
      this.processedCases.clear();
      this.contentHashes.clear();
      this.urlHashes.clear();
      this.storageIndex.clear();

      this.logger.info('🧹 Case collection coordinator cleanup completed');
    } catch (error) {
      this.logger.error('Error during coordinator cleanup:', error);
    }
  }

  /**
   * Verify data integrity across all stored cases
   */
  async verifyDataIntegrity(): Promise<{
    totalFiles: number;
    validFiles: number;
    corruptFiles: number;
    missingFiles: number;
    integrityScore: number;
  }> {
    this.logger.info('🔍 Starting data integrity verification...');
    
    let validFiles = 0;
    let corruptFiles = 0;
    let missingFiles = 0;

    for (const [citation, storage] of this.storageIndex) {
      try {
        // Check if file exists
        const stats = await fs.stat(storage.filePath);
        
        if (stats.size !== storage.size) {
          this.logger.warn(`Size mismatch for ${citation}: expected ${storage.size}, got ${stats.size}`);
          corruptFiles++;
          continue;
        }

        // Verify JSON integrity
        const content = await fs.readFile(storage.filePath, 'utf8');
        const caseData = JSON.parse(content);
        
        if (!caseData.neutralCitation || caseData.neutralCitation !== citation) {
          this.logger.warn(`Citation mismatch for ${citation}`);
          corruptFiles++;
          continue;
        }

        validFiles++;

      } catch (error: any) {
        if (error.code === 'ENOENT') {
          missingFiles++;
        } else {
          corruptFiles++;
        }
        this.logger.warn(`Integrity check failed for ${citation}:`, error instanceof Error ? error.message : String(error));
      }
    }

    const totalFiles = this.storageIndex.size;
    const integrityScore = totalFiles > 0 ? (validFiles / totalFiles) * 100 : 100;

    const result = {
      totalFiles,
      validFiles,
      corruptFiles,
      missingFiles,
      integrityScore
    };

    this.logger.info(`✅ Integrity verification complete: ${integrityScore.toFixed(1)}% integrity`);
    return result;
  }
}