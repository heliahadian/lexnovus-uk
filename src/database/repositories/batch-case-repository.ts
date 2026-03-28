import { Repository, DataSource, QueryRunner, In, Between } from 'typeorm';
import { UKCourtDecision, UKJudge, UKCourtInfo } from '../entities/uk-case.entity';
import { UKCase } from '../../scraper/types';
import { Logger } from '../../utils/logger';

export interface BatchInsertResult {
  success: boolean;
  insertedCount: number;
  duplicatesSkipped: number;
  errors: string[];
  executionTime: number;
  memoryUsage: number;
}

export interface BatchQueryOptions {
  batchSize?: number;
  maxConcurrency?: number;
  validateDuplicates?: boolean;
  skipValidation?: boolean;
  useTransaction?: boolean;
}

export interface CaseSearchFilters {
  courts?: string[];
  dateRange?: { start: Date; end: Date };
  processed?: boolean;
  inNeo4j?: boolean;
  keywords?: string[];
  legalAreas?: string[];
  limit?: number;
  offset?: number;
}

export class BatchCaseRepository {
  private repository: Repository<UKCourtDecision>;
  private judgeRepository: Repository<UKJudge>;
  private courtRepository: Repository<UKCourtInfo>;
  private dataSource: DataSource;
  private logger = new Logger('BatchCaseRepository');

  constructor(dataSource: DataSource) {
    this.dataSource = dataSource;
    this.repository = dataSource.getRepository(UKCourtDecision);
    this.judgeRepository = dataSource.getRepository(UKJudge);
    this.courtRepository = dataSource.getRepository(UKCourtInfo);
  }

  /**
   * High-performance batch insert for court cases
   * Optimized for 1000+ cases per hour with connection pooling
   */
  async batchInsertCases(
    cases: UKCase[],
    options: BatchQueryOptions = {}
  ): Promise<BatchInsertResult> {
    const startTime = Date.now();
    const startMemory = process.memoryUsage();
    
    const {
      batchSize = 100,
      maxConcurrency = 10,
      validateDuplicates = true,
      useTransaction = true
    } = options;

    let insertedCount = 0;
    let duplicatesSkipped = 0;
    const errors: string[] = [];

    this.logger.info(`Starting batch insert of ${cases.length} cases with batch size ${batchSize}`);

    try {
      // Split cases into batches for efficient processing
      const batches = this.chunkArray(cases, batchSize);
      
      if (useTransaction) {
        return await this.dataSource.transaction(async (manager) => {
          return this.processBatches(batches, manager, options, {
            insertedCount,
            duplicatesSkipped,
            errors
          });
        });
      } else {
        return await this.processBatches(batches, this.dataSource.manager, options, {
          insertedCount,
          duplicatesSkipped,
          errors
        });
      }

    } catch (error) {
      this.logger.error('Batch insert failed:', error);
      errors.push(`Batch operation failed: ${error instanceof Error ? error.message : String(error)}`);
      
      return {
        success: false,
        insertedCount,
        duplicatesSkipped,
        errors,
        executionTime: Date.now() - startTime,
        memoryUsage: this.calculateMemoryUsage(startMemory)
      };
    }
  }

  /**
   * Process batches with optional concurrency control
   */
  private async processBatches(
    batches: UKCase[][],
    manager: any,
    options: BatchQueryOptions,
    counters: { insertedCount: number; duplicatesSkipped: number; errors: string[] }
  ): Promise<BatchInsertResult> {
    const startTime = Date.now();
    const startMemory = process.memoryUsage();
    const { maxConcurrency = 10, validateDuplicates = true } = options;

    if (maxConcurrency > 1) {
      // Process batches concurrently with limit
      const semaphore = new Array(maxConcurrency).fill(null);
      let batchIndex = 0;

      await Promise.all(
        semaphore.map(async () => {
          while (batchIndex < batches.length) {
            const currentIndex = batchIndex++;
            const batch = batches[currentIndex];
            
            try {
              const result = await this.processSingleBatch(batch, manager, validateDuplicates);
              counters.insertedCount += result.inserted;
              counters.duplicatesSkipped += result.duplicates;
              
              this.logger.info(`Batch ${currentIndex + 1}/${batches.length} completed: ${result.inserted} inserted, ${result.duplicates} duplicates`);
            } catch (error) {
              this.logger.error(`Batch ${currentIndex + 1} failed:`, error);
              counters.errors.push(`Batch ${currentIndex + 1}: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        })
      );
    } else {
      // Process batches sequentially
      for (let i = 0; i < batches.length; i++) {
        try {
          const result = await this.processSingleBatch(batches[i], manager, validateDuplicates);
          counters.insertedCount += result.inserted;
          counters.duplicatesSkipped += result.duplicates;
          
          this.logger.info(`Batch ${i + 1}/${batches.length} completed: ${result.inserted} inserted, ${result.duplicates} duplicates`);
        } catch (error) {
          this.logger.error(`Batch ${i + 1} failed:`, error);
          counters.errors.push(`Batch ${i + 1}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }

    return {
      success: counters.errors.length === 0,
      insertedCount: counters.insertedCount,
      duplicatesSkipped: counters.duplicatesSkipped,
      errors: counters.errors,
      executionTime: Date.now() - startTime,
      memoryUsage: this.calculateMemoryUsage(startMemory)
    };
  }

  /**
   * Process a single batch of cases
   */
  private async processSingleBatch(
    cases: UKCase[],
    manager: any,
    validateDuplicates: boolean
  ): Promise<{ inserted: number; duplicates: number }> {
    const caseEntities: UKCourtDecision[] = [];
    let duplicates = 0;

    // Check for duplicates if validation enabled
    if (validateDuplicates) {
      const citations = cases.map(c => c.neutralCitation);
      const existing = await manager.find(UKCourtDecision, {
        where: { neutralCitation: In(citations) },
        select: ['neutralCitation']
      });
      
      const existingCitations = new Set(existing.map(e => e.neutralCitation));

      for (const caseData of cases) {
        if (existingCitations.has(caseData.neutralCitation)) {
          duplicates++;
          continue;
        }
        caseEntities.push(this.transformToEntity(caseData));
      }
    } else {
      caseEntities.push(...cases.map(c => this.transformToEntity(c)));
    }

    if (caseEntities.length > 0) {
      // Use raw SQL for maximum performance on large batches
      await this.bulkInsertWithRawSQL(caseEntities, manager);
    }

    return { inserted: caseEntities.length, duplicates };
  }

  /**
   * Ultra-fast bulk insert using raw SQL
   */
  private async bulkInsertWithRawSQL(cases: UKCourtDecision[], manager: any): Promise<void> {
    if (cases.length === 0) return;

    const columns = [
      'neutral_citation', 'case_name', 'case_number', 'judgment_date', 'court',
      'legal_areas', 'summary', 'full_text', 'raw_html', 'source_url',
      'keywords', 'statutes_cited', 'cases_cited', 'judges', 'parties',
      'outcome', 'embedding', 'scraped_at', 'processed', 'in_neo4j'
    ];

    const values = cases.map(c => [
      c.neutralCitation,
      c.caseName,
      c.caseNumber,
      c.judgmentDate,
      c.court,
      c.legalAreas,
      c.summary,
      c.fullText,
      c.rawHtml,
      c.sourceUrl,
      c.keywords,
      c.statutesCited,
      c.casesCited,
      c.judges,
      JSON.stringify(c.parties),
      JSON.stringify(c.outcome),
      c.embedding,
      c.scrapedAt,
      c.processed,
      c.inNeo4j
    ]);

    const placeholders = values.map((_, i) => 
      `($${i * columns.length + 1}::text, $${i * columns.length + 2}::text, $${i * columns.length + 3}::text, 
       $${i * columns.length + 4}::date, $${i * columns.length + 5}::text, $${i * columns.length + 6}::text[], 
       $${i * columns.length + 7}::text, $${i * columns.length + 8}::text, $${i * columns.length + 9}::text, 
       $${i * columns.length + 10}::text, $${i * columns.length + 11}::text[], $${i * columns.length + 12}::text[], 
       $${i * columns.length + 13}::text[], $${i * columns.length + 14}::text[], $${i * columns.length + 15}::jsonb, 
       $${i * columns.length + 16}::jsonb, $${i * columns.length + 17}::float[], $${i * columns.length + 18}::timestamp, 
       $${i * columns.length + 19}::boolean, $${i * columns.length + 20}::boolean)`
    ).join(', ');

    const query = `
      INSERT INTO uk_court_decisions (${columns.join(', ')}, id, created_at, updated_at)
      VALUES ${placeholders}
      ON CONFLICT (neutral_citation) DO NOTHING
    `;

    const flatValues = values.flat();
    
    // Add generated values for each row
    const enhancedValues: any[] = [];
    for (let i = 0; i < values.length; i++) {
      enhancedValues.push(...flatValues.slice(i * columns.length, (i + 1) * columns.length));
      enhancedValues.push(
        this.generateUUID(),  // id
        new Date(),           // created_at
        new Date()            // updated_at
      );
    }

    await manager.query(query, enhancedValues);
  }

  /**
   * Batch update processing status for Neo4j preparation
   */
  async batchUpdateProcessingStatus(
    criteria: { processed?: boolean; inNeo4j?: boolean },
    updates: { processed?: boolean; inNeo4j?: boolean },
    batchSize: number = 1000
  ): Promise<{ updatedCount: number; totalBatches: number }> {
    let updatedCount = 0;
    let batchCount = 0;

    while (true) {
      const cases = await this.repository.find({
        where: criteria,
        take: batchSize,
        select: ['id']
      });

      if (cases.length === 0) break;

      await this.repository.update(
        { id: In(cases.map(c => c.id)) },
        { ...updates, lastUpdated: new Date() }
      );

      updatedCount += cases.length;
      batchCount++;

      this.logger.info(`Updated batch ${batchCount}: ${cases.length} cases`);

      if (cases.length < batchSize) break;
    }

    return { updatedCount, totalBatches: batchCount };
  }

  /**
   * Get cases ready for Neo4j import with optimized pagination
   */
  async getCasesForNeo4jImport(
    limit: number = 1000,
    offset: number = 0
  ): Promise<UKCourtDecision[]> {
    return this.repository.find({
      where: { processed: true, inNeo4j: false },
      order: { judgmentDate: 'DESC' },
      take: limit,
      skip: offset,
      relations: []
    });
  }

  /**
   * Advanced search with multiple filters and pagination
   */
  async searchCases(filters: CaseSearchFilters): Promise<{
    cases: UKCourtDecision[];
    totalCount: number;
    pageInfo: { hasNextPage: boolean; totalPages: number; currentPage: number };
  }> {
    const { limit = 50, offset = 0 } = filters;
    
    const queryBuilder = this.repository.createQueryBuilder('case');

    // Apply filters
    if (filters.courts && filters.courts.length > 0) {
      queryBuilder.andWhere('case.court IN (:...courts)', { courts: filters.courts });
    }

    if (filters.dateRange) {
      queryBuilder.andWhere('case.judgmentDate BETWEEN :start AND :end', {
        start: filters.dateRange.start,
        end: filters.dateRange.end
      });
    }

    if (filters.processed !== undefined) {
      queryBuilder.andWhere('case.processed = :processed', { processed: filters.processed });
    }

    if (filters.inNeo4j !== undefined) {
      queryBuilder.andWhere('case.inNeo4j = :inNeo4j', { inNeo4j: filters.inNeo4j });
    }

    if (filters.keywords && filters.keywords.length > 0) {
      queryBuilder.andWhere('case.keywords && :keywords', { keywords: filters.keywords });
    }

    if (filters.legalAreas && filters.legalAreas.length > 0) {
      queryBuilder.andWhere('case.legalAreas && :legalAreas', { legalAreas: filters.legalAreas });
    }

    // Get total count
    const totalCount = await queryBuilder.getCount();

    // Get paginated results
    const cases = await queryBuilder
      .orderBy('case.judgmentDate', 'DESC')
      .limit(limit)
      .offset(offset)
      .getMany();

    const currentPage = Math.floor(offset / limit) + 1;
    const totalPages = Math.ceil(totalCount / limit);

    return {
      cases,
      totalCount,
      pageInfo: {
        hasNextPage: offset + limit < totalCount,
        totalPages,
        currentPage
      }
    };
  }

  /**
   * Get database statistics for monitoring
   */
  async getDatabaseStats(): Promise<{
    totalCases: number;
    processedCases: number;
    inNeo4jCases: number;
    courtDistribution: { court: string; count: number }[];
    averageCaseSize: number;
    oldestCase: Date | null;
    newestCase: Date | null;
  }> {
    const [
      totalCases,
      processedCases,
      inNeo4jCases,
      courtStats,
      sizeStats,
      dateStats
    ] = await Promise.all([
      this.repository.count(),
      this.repository.count({ where: { processed: true } }),
      this.repository.count({ where: { inNeo4j: true } }),
      this.repository.query(`
        SELECT court, COUNT(*) as count 
        FROM uk_court_decisions 
        GROUP BY court 
        ORDER BY count DESC
      `),
      this.repository.query(`
        SELECT AVG(LENGTH(full_text)) as avg_size 
        FROM uk_court_decisions 
        WHERE full_text IS NOT NULL
      `),
      this.repository.query(`
        SELECT MIN(judgment_date) as oldest, MAX(judgment_date) as newest 
        FROM uk_court_decisions
      `)
    ]);

    return {
      totalCases,
      processedCases,
      inNeo4jCases,
      courtDistribution: courtStats.map((stat: any) => ({
        court: stat.court,
        count: parseInt(stat.count)
      })),
      averageCaseSize: sizeStats[0]?.avg_size ? Math.round(sizeStats[0].avg_size) : 0,
      oldestCase: dateStats[0]?.oldest || null,
      newestCase: dateStats[0]?.newest || null
    };
  }

  /**
   * Clean up duplicate cases based on neutral citation
   */
  async cleanupDuplicates(): Promise<{ removedCount: number; errors: string[] }> {
    const errors: string[] = [];
    let removedCount = 0;

    try {
      // Find duplicates using window function
      const duplicates = await this.repository.query(`
        WITH duplicate_cases AS (
          SELECT id, neutral_citation, 
                 ROW_NUMBER() OVER (PARTITION BY neutral_citation ORDER BY scraped_at ASC) as rn
          FROM uk_court_decisions
        )
        SELECT id FROM duplicate_cases WHERE rn > 1
      `);

      if (duplicates.length > 0) {
        const idsToRemove = duplicates.map((d: any) => d.id);
        const result = await this.repository.delete({ id: In(idsToRemove) });
        removedCount = result.affected || 0;
      }

    } catch (error) {
      errors.push(`Cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      this.logger.error('Cleanup duplicates failed:', error);
    }

    return { removedCount, errors };
  }

  // Utility methods
  private transformToEntity(caseData: UKCase): UKCourtDecision {
    const entity = new UKCourtDecision();
    entity.neutralCitation = caseData.neutralCitation;
    entity.caseName = caseData.caseName;
    entity.caseNumber = caseData.caseNumber || null;
    entity.judgmentDate = caseData.judgmentDate;
    entity.court = caseData.court;
    entity.legalAreas = caseData.legalAreas || [];
    entity.summary = caseData.summary || null;
    entity.fullText = caseData.fullText;
    entity.rawHtml = caseData.rawHtml;
    entity.sourceUrl = caseData.sourceUrl;
    entity.keywords = caseData.keywords || [];
    entity.statutesCited = caseData.statutesCited || [];
    entity.casesCited = caseData.casesCited || [];
    entity.judges = caseData.judges || [];
    entity.parties = caseData.parties || {};
    entity.outcome = caseData.outcome || { decision: '', orders: [] };
    entity.embedding = caseData.embedding || [];
    entity.scrapedAt = caseData.scrapedAt;
    entity.processed = false;
    entity.inNeo4j = false;
    return entity;
  }

  private chunkArray<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }

  private calculateMemoryUsage(startMemory: NodeJS.MemoryUsage): number {
    const currentMemory = process.memoryUsage();
    return Math.round((currentMemory.heapUsed - startMemory.heapUsed) / 1024 / 1024); // MB
  }

  private generateUUID(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }
}