// Argument Extraction Pipeline - Main orchestrator for LLM-based argument extraction
// Coordinates chunking, extraction, deduplication, and storage

import * as fs from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { OpenAI } from 'openai';
import Bottleneck from 'bottleneck';

import { UKCase } from '../scraper/types';
import { UKCourtDecision } from '../database/entities/uk-case.entity';
import { ArgumentChunkingStrategy, TextChunk } from '../ai/argument-chunking-strategy';
import { ArgumentDeduplicator } from '../ai/argument-deduplicator';
import { UKLegalPrompts } from '../ai/uk-legal-prompts';
import { ArgumentStorageService, StorageResult } from './argument-storage-service';
import {
  ExtractedArgument,
  LegalArgumentExtraction,
  ArgumentExtractionProgress,
  ChunkExtractionResult,
  TokenUsage,
  ExtractionMetadata,
} from './ai-types';
import { Logger } from '../utils/logger';
import { EventEmitter } from 'events';

export interface PipelineConfig {
  openaiApiKey: string;
  model: string;
  maxTokens: number;
  temperature: number;
  maxConcurrentRequests: number;
  requestsPerMinute: number;
  batchSize: number;
  progressFile: string;
  enableNeo4j: boolean;
  neo4jUri?: string;
  neo4jUsername?: string;
  neo4jPassword?: string;
}

export interface PipelineStats {
  totalCases: number;
  processedCases: number;
  failedCases: number;
  argumentsExtracted: number;
  totalTokensUsed: number;
  totalCostUsd: number;
  avgArgumentsPerCase: number;
  avgProcessingTimeMs: number;
  deduplicationRate: number;
}

export interface CaseExtractionResult {
  caseId: string;
  neutralCitation: string;
  success: boolean;
  argumentCount: number;
  tokenUsage: TokenUsage;
  processingTimeMs: number;
  error?: string;
}

const DEFAULT_CONFIG: PipelineConfig = {
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  model: 'gpt-4o',
  maxTokens: 16384,
  temperature: 0.1,
  maxConcurrentRequests: 20,
  requestsPerMinute: 800,
  batchSize: 50,
  progressFile: 'rulings/full-download/argument-extraction-progress.json',
  enableNeo4j: true,
};

export class ArgumentExtractionPipeline extends EventEmitter {
  private readonly logger = new Logger('ArgumentExtractionPipeline');
  private readonly config: PipelineConfig;
  private readonly openai: OpenAI;
  private readonly rateLimiter: Bottleneck;
  private readonly chunkingStrategy: ArgumentChunkingStrategy;
  private readonly deduplicator: ArgumentDeduplicator;
  private readonly prompts: UKLegalPrompts;
  private storageService: ArgumentStorageService | null = null;
  private progress: ArgumentExtractionProgress;
  private stats: PipelineStats;

  constructor(
    private readonly dataSource: DataSource,
    config?: Partial<PipelineConfig>
  ) {
    super();
    this.config = { ...DEFAULT_CONFIG, ...config };

    this.openai = new OpenAI({
      apiKey: this.config.openaiApiKey,
    });

    this.rateLimiter = new Bottleneck({
      maxConcurrent: this.config.maxConcurrentRequests,
      minTime: Math.ceil(60000 / this.config.requestsPerMinute),
    });

    this.chunkingStrategy = new ArgumentChunkingStrategy({
      maxChunkSize: 10000,
      overlapSize: 800,
      preserveArgumentBoundaries: true,
      detectSectionTypes: true,
    });

    this.deduplicator = new ArgumentDeduplicator({
      similarityThreshold: 0.85,
      requireSameType: true,
      requireSameParty: true,
    });

    this.prompts = new UKLegalPrompts();

    this.progress = this.initializeProgress();
    this.stats = this.initializeStats();
  }

  async initialize(): Promise<void> {
    // Initialize storage service
    this.storageService = new ArgumentStorageService(
      this.dataSource,
      { enableNeo4jSync: this.config.enableNeo4j },
      this.config.enableNeo4j && this.config.neo4jUri
        ? {
            uri: this.config.neo4jUri,
            username: this.config.neo4jUsername || 'neo4j',
            password: this.config.neo4jPassword || '',
          }
        : undefined
    );

    // Load existing progress if available
    await this.loadProgress();

    this.logger.info('Pipeline initialized', {
      model: this.config.model,
      maxConcurrent: this.config.maxConcurrentRequests,
      neo4jEnabled: this.config.enableNeo4j,
    });
  }

  async runPilot(count: number = 1000): Promise<PipelineStats> {
    this.logger.info(`Starting pilot run with ${count} cases`);
    this.progress.phase = 'pilot';

    // Get sample of cases across court types
    const cases = await this.getSampleCases(count);

    if (cases.length === 0) {
      throw new Error('No cases available for pilot run');
    }

    this.logger.info(`Retrieved ${cases.length} cases for pilot`);
    this.progress.totalCases = cases.length;

    // Process cases
    for (let i = 0; i < cases.length; i += this.config.batchSize) {
      const batch = cases.slice(i, i + this.config.batchSize);
      await this.processCaseBatch(batch);

      // Save progress after each batch
      await this.saveProgress();

      this.emit('batchComplete', {
        processed: i + batch.length,
        total: cases.length,
        stats: this.stats,
      });
    }

    this.logger.info('Pilot run complete', this.stats);
    return this.stats;
  }

  async processAllCases(): Promise<PipelineStats> {
    this.logger.info('Starting full extraction run');
    this.progress.phase = 'full';

    // Get all batch files
    const batchDir = 'rulings/full-download/batches';
    const batchFiles = await this.getBatchFiles(batchDir);

    // Filter out completed batches
    const remainingBatches = batchFiles.filter(
      f => !this.progress.completedBatches.includes(f)
    );

    this.logger.info(`Processing ${remainingBatches.length} remaining batch files`);

    for (const batchFile of remainingBatches) {
      await this.processBatchFile(path.join(batchDir, batchFile));
      this.progress.completedBatches.push(batchFile);
      await this.saveProgress();
    }

    return this.stats;
  }

  async processBatchFile(filePath: string): Promise<void> {
    this.logger.info(`Processing batch file: ${filePath}`);
    this.progress.currentBatch = path.basename(filePath);

    const cases = await this.loadJsonlFile(filePath);

    for (let i = 0; i < cases.length; i += this.config.batchSize) {
      const batch = cases.slice(i, i + this.config.batchSize);
      await this.processCaseBatch(batch);
      this.progress.currentOffset = i + batch.length;
      await this.saveProgress();
    }
  }

  private async processCaseBatch(cases: UKCase[]): Promise<CaseExtractionResult[]> {
    const results: CaseExtractionResult[] = [];

    // Process cases with rate limiting
    const promises = cases.map(case_ =>
      this.rateLimiter.schedule(() => this.processCase(case_))
    );

    const caseResults = await Promise.allSettled(promises);

    for (let i = 0; i < caseResults.length; i++) {
      const result = caseResults[i];
      const case_ = cases[i];

      if (result.status === 'fulfilled') {
        results.push(result.value);
        if (result.value.success) {
          this.progress.processedCases++;
          this.progress.argumentsExtracted += result.value.argumentCount;
          this.stats.processedCases++;
          this.stats.argumentsExtracted += result.value.argumentCount;
          this.stats.totalTokensUsed += result.value.tokenUsage.totalTokens;
          this.stats.totalCostUsd += result.value.tokenUsage.cost || 0;
        } else {
          this.progress.failedCases++;
          this.progress.failedCaseIds.push(case_.neutralCitation);
          this.stats.failedCases++;
        }
      } else {
        this.progress.failedCases++;
        this.progress.failedCaseIds.push(case_.neutralCitation);
        this.stats.failedCases++;
        results.push({
          caseId: '',
          neutralCitation: case_.neutralCitation,
          success: false,
          argumentCount: 0,
          tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          processingTimeMs: 0,
          error: result.reason?.message || 'Unknown error',
        });
      }
    }

    // Update stats
    this.updateStats();

    return results;
  }

  private async processCase(case_: UKCase): Promise<CaseExtractionResult> {
    const startTime = Date.now();
    let totalTokenUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    try {
      // Convert to decision format for prompts
      const decision = this.toDecision(case_);

      // Step 1: Chunk the full text
      const chunks = this.chunkingStrategy.chunk(case_.fullText);

      if (chunks.length === 0) {
        return {
          caseId: case_.id || '',
          neutralCitation: case_.neutralCitation,
          success: false,
          argumentCount: 0,
          tokenUsage: totalTokenUsage,
          processingTimeMs: Date.now() - startTime,
          error: 'No text to process',
        };
      }

      // Step 2: Extract arguments from each chunk
      const chunkResults: ChunkExtractionResult[] = [];

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const context = this.chunkingStrategy.getChunkContext(chunk, chunks);

        const result = await this.extractFromChunk(chunk, decision, context, i, chunks.length);
        chunkResults.push(result);

        totalTokenUsage.promptTokens += result.tokenUsage.promptTokens;
        totalTokenUsage.completionTokens += result.tokenUsage.completionTokens;
        totalTokenUsage.totalTokens += result.tokenUsage.totalTokens;
      }

      // Step 3: Deduplicate arguments across chunks
      const deduplicationResult = this.deduplicator.deduplicateArguments(chunkResults);

      // Step 4: Store arguments
      if (this.storageService && deduplicationResult.arguments.length > 0) {
        await this.storageService.saveArguments(
          case_.id || '',
          case_.neutralCitation,
          case_.court,
          case_.judgmentDate,
          deduplicationResult.arguments
        );

        // Mark case as processed
        if (case_.id) {
          await this.storageService.markCaseProcessed(case_.id);
        }
      }

      // Calculate cost
      totalTokenUsage.cost = this.calculateCost(totalTokenUsage);

      return {
        caseId: case_.id || '',
        neutralCitation: case_.neutralCitation,
        success: true,
        argumentCount: deduplicationResult.arguments.length,
        tokenUsage: totalTokenUsage,
        processingTimeMs: Date.now() - startTime,
      };
    } catch (error) {
      this.logger.error(`Failed to process case ${case_.neutralCitation}`, { error });
      return {
        caseId: case_.id || '',
        neutralCitation: case_.neutralCitation,
        success: false,
        argumentCount: 0,
        tokenUsage: totalTokenUsage,
        processingTimeMs: Date.now() - startTime,
        error: (error as Error).message,
      };
    }
  }

  private async extractFromChunk(
    chunk: TextChunk,
    decision: UKCourtDecision,
    context: string,
    chunkIndex: number,
    totalChunks: number
  ): Promise<ChunkExtractionResult> {
    const startTime = Date.now();

    const systemPrompt = this.prompts.getSystemPrompt();
    const userPrompt = this.prompts.createArgumentExtractionPrompt(chunk.text, decision);

    const response = await this.openai.chat.completions.create({
      model: this.config.model,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `${context}\n\nChunk ${chunkIndex + 1} of ${totalChunks}:\n\n${userPrompt}`,
        },
      ],
      max_tokens: this.config.maxTokens,
      temperature: this.config.temperature,
      response_format: { type: 'json_object' },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) {
      throw new Error('No response content from OpenAI');
    }

    const parsed = JSON.parse(content) as LegalArgumentExtraction;

    return {
      chunkIndex,
      totalChunks,
      arguments: parsed.arguments || [],
      entities: parsed.entities || [],
      precedentRelationships: parsed.precedentRelationships || [],
      tokenUsage: {
        promptTokens: response.usage?.prompt_tokens || 0,
        completionTokens: response.usage?.completion_tokens || 0,
        totalTokens: response.usage?.total_tokens || 0,
      },
      processingTimeMs: Date.now() - startTime,
    };
  }

  private toDecision(case_: UKCase): UKCourtDecision {
    return {
      id: case_.id || '',
      neutralCitation: case_.neutralCitation,
      caseName: case_.caseName,
      caseNumber: case_.caseNumber || '',
      judgmentDate: case_.judgmentDate,
      court: case_.court,
      legalAreas: case_.legalAreas || [],
      summary: case_.summary || '',
      fullText: case_.fullText,
      rawHtml: case_.rawHtml,
      sourceUrl: case_.sourceUrl,
      keywords: case_.keywords || [],
      statutesCited: case_.statutesCited || [],
      casesCited: case_.casesCited || [],
      judges: case_.judges || [],
      parties: case_.parties || {},
      outcome: case_.outcome || { decision: '', orders: [] },
      embedding: case_.embedding || [],
      scrapedAt: case_.scrapedAt,
      lastUpdated: case_.lastUpdated || new Date(),
      processed: false,
      inNeo4j: false,
    } as UKCourtDecision;
  }

  private calculateCost(usage: TokenUsage): number {
    // GPT-4o pricing (as of 2025)
    const inputCostPer1M = 2.50;
    const outputCostPer1M = 10.00;

    const inputCost = (usage.promptTokens / 1_000_000) * inputCostPer1M;
    const outputCost = (usage.completionTokens / 1_000_000) * outputCostPer1M;

    return inputCost + outputCost;
  }

  private async getSampleCases(count: number): Promise<UKCase[]> {
    // Get sample distribution across courts
    const courtDistribution = {
      'Supreme Court': Math.ceil(count * 0.05),
      'Court of Appeal (Civil)': Math.ceil(count * 0.075),
      'Court of Appeal (Criminal)': Math.ceil(count * 0.075),
      'High Court (King\'s Bench)': Math.ceil(count * 0.15),
      'High Court (Chancery)': Math.ceil(count * 0.075),
      'High Court (Family)': Math.ceil(count * 0.075),
      'Upper Tribunal': Math.ceil(count * 0.15),
      'First-tier Tribunal': Math.ceil(count * 0.35),
    };

    const cases: UKCase[] = [];

    for (const [court, limit] of Object.entries(courtDistribution)) {
      const courtCases = await this.dataSource
        .createQueryBuilder()
        .select('*')
        .from('uk_court_decisions', 'c')
        .where('c.court = :court', { court })
        .andWhere('c.processed = false')
        .orderBy('c.judgment_date', 'DESC')
        .limit(limit)
        .getRawMany();

      cases.push(...courtCases.map(this.rawToUKCase));
    }

    return cases;
  }

  private rawToUKCase(raw: any): UKCase {
    return {
      id: raw.id,
      neutralCitation: raw.neutral_citation || raw.neutralCitation,
      caseName: raw.case_name || raw.caseName,
      caseNumber: raw.case_number || raw.caseNumber,
      court: raw.court,
      judgmentDate: new Date(raw.judgment_date || raw.judgmentDate),
      fullText: raw.full_text || raw.fullText,
      rawHtml: raw.raw_html || raw.rawHtml,
      sourceUrl: raw.source_url || raw.sourceUrl,
      judges: raw.judges || [],
      parties: raw.parties || {},
      outcome: raw.outcome,
      legalAreas: raw.legal_areas || raw.legalAreas || [],
      statutesCited: raw.statutes_cited || raw.statutesCited || [],
      casesCited: raw.cases_cited || raw.casesCited || [],
      keywords: raw.keywords || [],
      summary: raw.summary,
      embedding: raw.embedding,
      scrapedAt: new Date(raw.scraped_at || raw.scrapedAt),
      lastUpdated: raw.last_updated ? new Date(raw.last_updated) : undefined,
    };
  }

  private async getBatchFiles(directory: string): Promise<string[]> {
    try {
      const files = await fs.promises.readdir(directory);
      return files.filter(f => f.endsWith('.jsonl')).sort();
    } catch {
      return [];
    }
  }

  private async loadJsonlFile(filePath: string): Promise<UKCase[]> {
    const content = await fs.promises.readFile(filePath, 'utf-8');
    const lines = content.split('\n').filter(line => line.trim());

    return lines.map(line => {
      const parsed = JSON.parse(line);
      return {
        ...parsed,
        judgmentDate: new Date(parsed.judgmentDate),
        scrapedAt: new Date(parsed.scrapedAt),
      };
    });
  }

  private initializeProgress(): ArgumentExtractionProgress {
    return {
      phase: 'pilot',
      startedAt: new Date().toISOString(),
      lastUpdatedAt: new Date().toISOString(),
      totalCases: 0,
      processedCases: 0,
      failedCases: 0,
      argumentsExtracted: 0,
      currentBatch: '',
      currentOffset: 0,
      completedBatches: [],
      failedCaseIds: [],
      stats: {
        avgArgumentsPerCase: 0,
        avgProcessingTimeMs: 0,
        totalCostUsd: 0,
        deduplicationRate: 0,
      },
    };
  }

  private initializeStats(): PipelineStats {
    return {
      totalCases: 0,
      processedCases: 0,
      failedCases: 0,
      argumentsExtracted: 0,
      totalTokensUsed: 0,
      totalCostUsd: 0,
      avgArgumentsPerCase: 0,
      avgProcessingTimeMs: 0,
      deduplicationRate: 0,
    };
  }

  private updateStats(): void {
    if (this.stats.processedCases > 0) {
      this.stats.avgArgumentsPerCase =
        this.stats.argumentsExtracted / this.stats.processedCases;
    }

    // Update progress stats
    this.progress.stats = {
      avgArgumentsPerCase: this.stats.avgArgumentsPerCase,
      avgProcessingTimeMs: this.stats.avgProcessingTimeMs,
      totalCostUsd: this.stats.totalCostUsd,
      deduplicationRate: this.stats.deduplicationRate,
    };
  }

  private async loadProgress(): Promise<void> {
    try {
      const content = await fs.promises.readFile(this.config.progressFile, 'utf-8');
      this.progress = JSON.parse(content);
      this.logger.info('Loaded existing progress', {
        processed: this.progress.processedCases,
        total: this.progress.totalCases,
      });
    } catch {
      this.logger.info('No existing progress file, starting fresh');
    }
  }

  private async saveProgress(): Promise<void> {
    this.progress.lastUpdatedAt = new Date().toISOString();

    // Ensure directory exists
    const dir = path.dirname(this.config.progressFile);
    await fs.promises.mkdir(dir, { recursive: true });

    await fs.promises.writeFile(
      this.config.progressFile,
      JSON.stringify(this.progress, null, 2)
    );
  }

  async estimateCost(caseCount?: number): Promise<{
    estimatedCases: number;
    estimatedTokens: number;
    estimatedCostUsd: number;
    estimatedTimeHours: number;
  }> {
    const count = caseCount || (await this.storageService?.getUnprocessedCaseCount()) || 0;

    // Estimates based on analysis
    const avgTokensPerCase = 25000;
    const avgProcessingTimeMinutes = 0.5;

    const estimatedTokens = count * avgTokensPerCase;
    const estimatedCostUsd = this.calculateCost({
      promptTokens: estimatedTokens * 0.6,
      completionTokens: estimatedTokens * 0.4,
      totalTokens: estimatedTokens,
    });

    return {
      estimatedCases: count,
      estimatedTokens,
      estimatedCostUsd,
      estimatedTimeHours: (count * avgProcessingTimeMinutes) / 60,
    };
  }

  getProgress(): ArgumentExtractionProgress {
    return { ...this.progress };
  }

  getStats(): PipelineStats {
    return { ...this.stats };
  }

  async close(): Promise<void> {
    await this.saveProgress();
    await this.storageService?.close();
  }
}
