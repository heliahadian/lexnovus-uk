// Argument Storage Service - Unified storage for PostgreSQL + Neo4j
// Handles batch inserts, updates, and sync between databases

import { DataSource, Repository, In } from 'typeorm';
import { ExtractedArgument as ExtractedArgumentEntity } from '../database/entities/extracted-argument.entity';
import {
  ExtractedArgument,
  ArgumentExtractionProgress,
  ArgumentDeduplicationResult,
} from './ai-types';
import { Logger } from '../utils/logger';
import { EventEmitter } from 'events';

export interface StorageConfig {
  batchSize: number;
  enableNeo4jSync: boolean;
  neo4jSyncBatchSize: number;
  retryAttempts: number;
  retryDelayMs: number;
}

export interface StorageResult {
  savedCount: number;
  failedCount: number;
  duplicateCount: number;
  neo4jSyncedCount: number;
  errors: string[];
  executionTimeMs: number;
}

export interface Neo4jConfig {
  uri: string;
  username: string;
  password: string;
}

export class ArgumentStorageService extends EventEmitter {
  private readonly logger = new Logger('ArgumentStorageService');
  private readonly config: StorageConfig;
  private repository: Repository<ExtractedArgumentEntity>;
  private neo4jDriver: any | null = null;

  constructor(
    private readonly dataSource: DataSource,
    config?: Partial<StorageConfig>,
    neo4jConfig?: Neo4jConfig
  ) {
    super();
    this.config = {
      batchSize: config?.batchSize ?? 100,
      enableNeo4jSync: config?.enableNeo4jSync ?? true,
      neo4jSyncBatchSize: config?.neo4jSyncBatchSize ?? 50,
      retryAttempts: config?.retryAttempts ?? 3,
      retryDelayMs: config?.retryDelayMs ?? 1000,
    };

    this.repository = this.dataSource.getRepository(ExtractedArgumentEntity);

    if (neo4jConfig && this.config.enableNeo4jSync) {
      this.initializeNeo4j(neo4jConfig);
    }
  }

  private async initializeNeo4j(config: Neo4jConfig): Promise<void> {
    try {
      // Dynamic import to avoid dependency issues if neo4j not installed
      const neo4j = await import('neo4j-driver');
      this.neo4jDriver = neo4j.default.driver(
        config.uri,
        neo4j.default.auth.basic(config.username, config.password)
      );
      this.logger.info('Neo4j driver initialized');
    } catch (error) {
      this.logger.warn('Failed to initialize Neo4j driver, sync will be disabled', { error });
      this.neo4jDriver = null;
    }
  }

  async saveArguments(
    caseId: string,
    neutralCitation: string,
    court: string,
    judgmentDate: Date,
    arguments_: ExtractedArgument[]
  ): Promise<StorageResult> {
    const startTime = Date.now();
    const result: StorageResult = {
      savedCount: 0,
      failedCount: 0,
      duplicateCount: 0,
      neo4jSyncedCount: 0,
      errors: [],
      executionTimeMs: 0,
    };

    if (arguments_.length === 0) {
      result.executionTimeMs = Date.now() - startTime;
      return result;
    }

    // Convert to entity format
    const entities = arguments_.map(arg => this.toEntity(arg, caseId, neutralCitation, court, judgmentDate));

    // Save in batches
    for (let i = 0; i < entities.length; i += this.config.batchSize) {
      const batch = entities.slice(i, i + this.config.batchSize);

      try {
        await this.saveBatchWithRetry(batch);
        result.savedCount += batch.length;
      } catch (error) {
        result.failedCount += batch.length;
        result.errors.push(`Batch ${i / this.config.batchSize + 1} failed: ${error}`);
        this.logger.error(`Failed to save batch`, { batchIndex: i, error });
      }
    }

    // Sync to Neo4j if enabled
    if (this.config.enableNeo4jSync && this.neo4jDriver && result.savedCount > 0) {
      try {
        result.neo4jSyncedCount = await this.syncToNeo4j(entities.slice(0, result.savedCount));
      } catch (error) {
        result.errors.push(`Neo4j sync failed: ${error}`);
        this.logger.error('Failed to sync to Neo4j', { error });
      }
    }

    result.executionTimeMs = Date.now() - startTime;

    this.emit('argumentsSaved', {
      caseId,
      neutralCitation,
      result,
    });

    return result;
  }

  private async saveBatchWithRetry(entities: Partial<ExtractedArgumentEntity>[]): Promise<void> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= this.config.retryAttempts; attempt++) {
      try {
        await this.repository.upsert(entities, {
          conflictPaths: ['id'],
          skipUpdateIfNoValuesChanged: true,
        });
        return;
      } catch (error) {
        lastError = error as Error;
        this.logger.warn(`Batch save attempt ${attempt} failed`, { error });

        if (attempt < this.config.retryAttempts) {
          await this.delay(this.config.retryDelayMs * attempt);
        }
      }
    }

    throw lastError;
  }

  private toEntity(
    arg: ExtractedArgument,
    caseId: string,
    neutralCitation: string,
    court: string,
    judgmentDate: Date
  ): Partial<ExtractedArgumentEntity> {
    return {
      id: arg.id,
      caseId,
      neutralCitation,
      argumentType: arg.type,
      partyType: arg.party,
      partyName: undefined, // Extract from context if available
      argumentText: arg.text,
      argumentSummary: arg.summary,
      legalBasis: arg.legalBasis || [],
      supportingCases: arg.supportingCases || [],
      contraventionCases: arg.contraventionCases || [],
      outcome: arg.outcome,
      successful: ['accepted', 'followed'].includes(arg.outcome),
      strength: arg.strength,
      confidence: arg.confidence,
      respondingJudgeName: arg.judicialResponse?.judgeName || null,
      judicialResponse: arg.judicialResponse?.reasoning,
      judicialComments: arg.judicialResponse?.judicialComments || [],
      precedentsCitedByJudge: arg.judicialResponse?.precedentCited || [],
      textPositions: arg.position || [],
      court,
      judgmentDate,
      legalAreas: [],
      inNeo4j: false,
    };
  }

  async syncToNeo4j(entities: Partial<ExtractedArgumentEntity>[]): Promise<number> {
    if (!this.neo4jDriver) {
      return 0;
    }

    const session = this.neo4jDriver.session();
    let syncedCount = 0;

    try {
      for (let i = 0; i < entities.length; i += this.config.neo4jSyncBatchSize) {
        const batch = entities.slice(i, i + this.config.neo4jSyncBatchSize);

        await session.run(`
          UNWIND $arguments AS arg

          // Create Argument node
          MERGE (a:Argument {id: arg.id})
          SET a.type = arg.argumentType,
              a.text = arg.argumentText,
              a.summary = arg.argumentSummary,
              a.outcome = arg.outcome,
              a.successful = arg.successful,
              a.strength = arg.strength,
              a.confidence = arg.confidence,
              a.court = arg.court,
              a.judgmentDate = arg.judgmentDate,
              a.partyType = arg.partyType,
              a.partyName = arg.partyName,
              a.updatedAt = datetime()

          // Link to Case
          WITH a, arg
          MATCH (c:Case {neutralCitation: arg.neutralCitation})
          MERGE (a)-[:IN_CASE]->(c)

          // Create Party node and link Party -> MAKES_ARGUMENT -> Argument
          WITH a, arg
          WHERE arg.partyType IS NOT NULL
          MERGE (p:Party {caseId: arg.caseId, partyType: arg.partyType})
          SET p.name = COALESCE(arg.partyName, arg.partyType),
              p.court = arg.court
          MERGE (p)-[:MAKES_ARGUMENT]->(a)

          // Link to responding Judge if available
          WITH a, arg
          WHERE arg.respondingJudgeName IS NOT NULL
          MERGE (j:Judge {name: arg.respondingJudgeName})
          MERGE (j)-[r:RESPONDED_TO]->(a)
          SET r.outcome = arg.outcome,
              r.reasoning = arg.judicialResponse

          // Create CITES_PRECEDENT relationships for supporting cases
          WITH a, arg
          UNWIND arg.supportingCases AS citedCase
          MATCH (cited:Case {neutralCitation: citedCase})
          MERGE (a)-[cite:CITES_PRECEDENT]->(cited)
          SET cite.type = 'supporting',
              cite.strength = arg.strength
        `, {
          arguments: batch.map(e => ({
            id: e.id,
            caseId: e.caseId,
            argumentType: e.argumentType,
            argumentText: e.argumentText?.substring(0, 5000), // Truncate for Neo4j
            argumentSummary: e.argumentSummary,
            outcome: e.outcome,
            successful: e.successful,
            strength: e.strength,
            confidence: e.confidence,
            neutralCitation: e.neutralCitation,
            court: e.court,
            judgmentDate: e.judgmentDate?.toISOString().split('T')[0],
            respondingJudgeName: e.respondingJudgeName,
            judicialResponse: e.judicialResponse?.substring(0, 2000),
            partyType: e.partyType,
            partyName: e.partyName,
            supportingCases: e.supportingCases || [],
          })),
        });

        syncedCount += batch.length;

        // Mark as synced in PostgreSQL
        const ids = batch.map(e => e.id).filter(Boolean) as string[];
        if (ids.length > 0) {
          await this.repository.update({ id: In(ids) }, { inNeo4j: true });
        }
      }
    } finally {
      await session.close();
    }

    return syncedCount;
  }

  async getArgumentsByCaseId(caseId: string): Promise<ExtractedArgumentEntity[]> {
    return this.repository.find({
      where: { caseId },
      order: { extractedAt: 'ASC' },
    });
  }

  async getArgumentsByJudge(
    judgeName: string,
    options?: { court?: string; outcomeFilter?: string[]; limit?: number }
  ): Promise<ExtractedArgumentEntity[]> {
    const query = this.repository
      .createQueryBuilder('arg')
      .where('arg.respondingJudgeName = :judgeName', { judgeName });

    if (options?.court) {
      query.andWhere('arg.court = :court', { court: options.court });
    }

    if (options?.outcomeFilter && options.outcomeFilter.length > 0) {
      query.andWhere('arg.outcome IN (:...outcomes)', { outcomes: options.outcomeFilter });
    }

    query.orderBy('arg.judgmentDate', 'DESC');

    if (options?.limit) {
      query.limit(options.limit);
    }

    return query.getMany();
  }

  async getJudgeSuccessRates(judgeName: string): Promise<{
    total: number;
    accepted: number;
    rejected: number;
    partial: number;
    acceptanceRate: number;
    byArgumentType: Record<string, { total: number; accepted: number; rate: number }>;
  }> {
    const arguments_ = await this.repository.find({
      where: { respondingJudgeName: judgeName },
      select: ['argumentType', 'outcome', 'successful'],
    });

    const total = arguments_.length;
    const accepted = arguments_.filter(a => a.outcome === 'accepted').length;
    const rejected = arguments_.filter(a => a.outcome === 'rejected').length;
    const partial = arguments_.filter(a => a.outcome === 'partially_accepted').length;

    // Group by argument type
    const byType: Record<string, { total: number; accepted: number }> = {};
    for (const arg of arguments_) {
      if (!byType[arg.argumentType]) {
        byType[arg.argumentType] = { total: 0, accepted: 0 };
      }
      byType[arg.argumentType].total++;
      if (arg.successful) {
        byType[arg.argumentType].accepted++;
      }
    }

    const byArgumentType: Record<string, { total: number; accepted: number; rate: number }> = {};
    for (const [type, stats] of Object.entries(byType)) {
      byArgumentType[type] = {
        ...stats,
        rate: stats.total > 0 ? stats.accepted / stats.total : 0,
      };
    }

    return {
      total,
      accepted,
      rejected,
      partial,
      acceptanceRate: total > 0 ? accepted / total : 0,
      byArgumentType,
    };
  }

  async getArgumentTypeSuccessRates(
    court?: string
  ): Promise<Record<string, { total: number; accepted: number; rate: number }>> {
    const query = this.repository
      .createQueryBuilder('arg')
      .select('arg.argumentType', 'type')
      .addSelect('COUNT(*)', 'total')
      .addSelect('SUM(CASE WHEN arg.successful = true THEN 1 ELSE 0 END)', 'accepted')
      .groupBy('arg.argumentType');

    if (court) {
      query.where('arg.court = :court', { court });
    }

    const results = await query.getRawMany();

    const rates: Record<string, { total: number; accepted: number; rate: number }> = {};
    for (const row of results) {
      rates[row.type] = {
        total: parseInt(row.total),
        accepted: parseInt(row.accepted),
        rate: parseInt(row.total) > 0 ? parseInt(row.accepted) / parseInt(row.total) : 0,
      };
    }

    return rates;
  }

  async markCaseProcessed(caseId: string): Promise<void> {
    // This would update the uk_court_decisions table
    await this.dataSource
      .createQueryBuilder()
      .update('uk_court_decisions')
      .set({ processed: true })
      .where('id = :caseId', { caseId })
      .execute();
  }

  async getUnprocessedCaseCount(): Promise<number> {
    const result = await this.dataSource
      .createQueryBuilder()
      .select('COUNT(*)', 'count')
      .from('uk_court_decisions', 'c')
      .where('c.processed = false')
      .getRawOne();

    return parseInt(result?.count || '0');
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async close(): Promise<void> {
    if (this.neo4jDriver) {
      await this.neo4jDriver.close();
    }
  }
}
