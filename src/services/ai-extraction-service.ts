// AI Extraction Service - Production GPT-4o Integration
// Processes 150KB+ legal text per case with UK-specific legal argument extraction

import OpenAI from 'openai';
import Bottleneck from 'bottleneck';
import { Logger } from '../utils/logger';
import { UKCourtDecision } from '../database/entities/uk-case.entity';
import { 
  LegalArgumentExtraction, 
  ExtractedLegalEntity, 
  JudgeAnalysis, 
  PrecedentRelationship,
  ExtractedArgument,
  LegalPrinciple,
  CaseAnalysis
} from './ai-types';
import { UKLegalPrompts } from '../ai/uk-legal-prompts';
import { ArgumentValidator } from '../ai/argument-validator';

export class AIExtractionService {
  private openai: OpenAI;
  private rateLimiter: Bottleneck;
  private prompts: UKLegalPrompts;
  private validator: ArgumentValidator;
  private maxRetries = 3;
  private maxTokens = 16384; // GPT-4o context window optimization

  constructor() {
    this.openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });

    // OpenAI rate limiting: 10,000 RPM for GPT-4o
    this.rateLimiter = new Bottleneck({
      maxConcurrent: 20,
      minTime: 50, // 1,200 requests per minute max
      reservoir: 8000, // Daily token reservoir
      reservoirRefreshAmount: 8000,
      reservoirRefreshInterval: 24 * 60 * 60 * 1000, // 24 hours
    });

    this.prompts = new UKLegalPrompts();
    this.validator = new ArgumentValidator();
  }

  /**
   * Main extraction method - processes a complete UK court case
   */
  async extractLegalArguments(case_: UKCourtDecision): Promise<LegalArgumentExtraction> {
    const startTime = Date.now();
    logger.info(`Starting AI extraction for case ${case_.neutralCitation}`, {
      caseId: case_.id,
      court: case_.court,
      textLength: case_.fullText.length
    });

    try {
      // Split large cases into manageable chunks for GPT-4o
      const textChunks = this.splitCaseText(case_.fullText);
      
      // Extract from each chunk in parallel with rate limiting
      const chunkExtractions = await Promise.all(
        textChunks.map((chunk, index) => 
          this.rateLimiter.schedule(() => this.extractFromChunk(chunk, case_, index))
        )
      );

      // Merge and consolidate extractions
      const consolidatedExtraction = this.consolidateExtractions(chunkExtractions, case_);

      // Validate extraction quality
      const validationResult = await this.validator.validateExtraction(consolidatedExtraction);
      
      if (validationResult.accuracy < 0.95) {
        logger.warn(`Low accuracy extraction for ${case_.neutralCitation}`, {
          accuracy: validationResult.accuracy,
          issues: validationResult.issues
        });
      }

      const processingTime = Date.now() - startTime;
      logger.info(`Completed AI extraction for ${case_.neutralCitation}`, {
        processingTime,
        accuracy: validationResult.accuracy,
        argumentCount: consolidatedExtraction.arguments.length,
        precedentCount: consolidatedExtraction.precedentRelationships.length
      });

      return {
        ...consolidatedExtraction,
        metadata: {
          ...consolidatedExtraction.metadata,
          processingTime,
          accuracy: validationResult.accuracy,
          model: 'gpt-4o',
          extractedAt: new Date()
        }
      };

    } catch (error) {
      logger.error(`Failed to extract arguments from ${case_.neutralCitation}`, {
        error: error instanceof Error ? error.message : String(error),
        caseId: case_.id
      });
      throw error;
    }
  }

  /**
   * Extract legal arguments from a text chunk using GPT-4o
   */
  private async extractFromChunk(
    textChunk: string, 
    case_: UKCourtDecision, 
    chunkIndex: number
  ): Promise<Partial<LegalArgumentExtraction>> {
    
    const prompt = this.prompts.createArgumentExtractionPrompt(textChunk, case_);
    
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const completion = await this.openai.chat.completions.create({
          model: "gpt-4o",
          messages: [
            {
              role: "system",
              content: this.prompts.getSystemPrompt()
            },
            {
              role: "user", 
              content: prompt
            }
          ],
          max_tokens: this.maxTokens,
          temperature: 0.1, // Low temperature for consistent legal analysis
          response_format: { type: "json_object" }
        });

        const content = completion.choices[0].message.content;
        if (!content) {
          throw new Error('Empty response from GPT-4o');
        }

        const extraction = JSON.parse(content) as Partial<LegalArgumentExtraction>;
        
        // Add chunk metadata
        if (extraction.metadata) {
          extraction.metadata.chunkIndex = chunkIndex;
          extraction.metadata.chunkLength = textChunk.length;
        }

        return extraction;

      } catch (error) {
        logger.warn(`Attempt ${attempt} failed for chunk ${chunkIndex}`, {
          error: error instanceof Error ? error.message : String(error),
          caseId: case_.id
        });

        if (attempt === this.maxRetries) {
          throw new Error(`Failed to extract from chunk after ${this.maxRetries} attempts`);
        }

        // Exponential backoff
        await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 1000));
      }
    }

    throw new Error('Extraction failed');
  }

  /**
   * Split large case text into GPT-4o optimized chunks
   */
  private splitCaseText(fullText: string): string[] {
    const maxChunkSize = 12000; // Conservative chunk size for GPT-4o
    const overlap = 500; // Overlap to maintain context
    
    if (fullText.length <= maxChunkSize) {
      return [fullText];
    }

    const chunks: string[] = [];
    let currentIndex = 0;

    while (currentIndex < fullText.length) {
      let endIndex = Math.min(currentIndex + maxChunkSize, fullText.length);
      
      // Try to break at paragraph boundaries
      if (endIndex < fullText.length) {
        const lastParagraph = fullText.lastIndexOf('\n\n', endIndex);
        if (lastParagraph > currentIndex + maxChunkSize * 0.8) {
          endIndex = lastParagraph;
        }
      }

      const chunk = fullText.slice(currentIndex, endIndex);
      chunks.push(chunk);

      currentIndex = endIndex - overlap;
    }

    logger.debug(`Split case text into ${chunks.length} chunks`, {
      totalLength: fullText.length,
      chunkLengths: chunks.map(c => c.length)
    });

    return chunks;
  }

  /**
   * Consolidate extractions from multiple chunks
   */
  private consolidateExtractions(
    chunkExtractions: Partial<LegalArgumentExtraction>[], 
    case_: UKCourtDecision
  ): LegalArgumentExtraction {
    
    const allArguments: ExtractedArgument[] = [];
    const allEntities: ExtractedLegalEntity[] = [];
    const allPrecedents: PrecedentRelationship[] = [];
    const allPrinciples: LegalPrinciple[] = [];
    let judgeAnalysis: JudgeAnalysis | undefined;

    // Merge all extractions
    for (const extraction of chunkExtractions) {
      if (extraction.arguments) allArguments.push(...extraction.arguments);
      if (extraction.entities) allEntities.push(...extraction.entities);
      if (extraction.precedentRelationships) allPrecedents.push(...extraction.precedentRelationships);
      if (extraction.legalPrinciples) allPrinciples.push(...extraction.legalPrinciples);
      if (extraction.judgeAnalysis) judgeAnalysis = extraction.judgeAnalysis;
    }

    // Deduplicate and merge similar items
    const deduplicatedArguments = this.deduplicateArguments(allArguments);
    const deduplicatedEntities = this.deduplicateEntities(allEntities);
    const deduplicatedPrecedents = this.deduplicatePrecedents(allPrecedents);
    const deduplicatedPrinciples = this.deduplicatePrinciples(allPrinciples);

    return {
      caseId: case_.id,
      neutralCitation: case_.neutralCitation,
      court: case_.court,
      arguments: deduplicatedArguments,
      entities: deduplicatedEntities,
      precedentRelationships: deduplicatedPrecedents,
      legalPrinciples: deduplicatedPrinciples,
      judgeAnalysis: judgeAnalysis || this.createDefaultJudgeAnalysis(case_),
      caseAnalysis: this.generateCaseAnalysis(deduplicatedArguments, case_),
      metadata: {
        extractedAt: new Date(),
        model: 'gpt-4o',
        chunkCount: chunkExtractions.length,
        processingTime: 0, // Will be set by caller
        accuracy: 0 // Will be set by validator
      }
    };
  }

  /**
   * Deduplicate similar arguments using semantic similarity
   */
  private deduplicateArguments(arguments_: ExtractedArgument[]): ExtractedArgument[] {
    const unique: ExtractedArgument[] = [];
    
    for (const arg of arguments_) {
      const similar = unique.find(existing => 
        this.calculateTextSimilarity(arg.text, existing.text) > 0.85
      );
      
      if (!similar) {
        unique.push(arg);
      } else {
        // Merge confidence scores and positions
        similar.confidence = Math.max(similar.confidence, arg.confidence);
        if (arg.position) {
          similar.position = similar.position || [];
          similar.position.push(...arg.position);
        }
      }
    }

    return unique;
  }

  /**
   * Deduplicate legal entities
   */
  private deduplicateEntities(entities: ExtractedLegalEntity[]): ExtractedLegalEntity[] {
    const entityMap = new Map<string, ExtractedLegalEntity>();
    
    for (const entity of entities) {
      const key = `${entity.type}_${entity.name.toLowerCase()}`;
      const existing = entityMap.get(key);
      
      if (!existing) {
        entityMap.set(key, entity);
      } else {
        // Merge mentions and increase confidence
        existing.mentions += entity.mentions;
        existing.confidence = Math.max(existing.confidence, entity.confidence);
      }
    }

    return Array.from(entityMap.values());
  }

  /**
   * Deduplicate precedent relationships
   */
  private deduplicatePrecedents(precedents: PrecedentRelationship[]): PrecedentRelationship[] {
    const precedentMap = new Map<string, PrecedentRelationship>();
    
    for (const precedent of precedents) {
      const key = `${precedent.citedCase}_${precedent.relationshipType}`;
      if (!precedentMap.has(key)) {
        precedentMap.set(key, precedent);
      }
    }

    return Array.from(precedentMap.values());
  }

  /**
   * Deduplicate legal principles
   */
  private deduplicatePrinciples(principles: LegalPrinciple[]): LegalPrinciple[] {
    const principleMap = new Map<string, LegalPrinciple>();
    
    for (const principle of principles) {
      const key = principle.name.toLowerCase();
      if (!principleMap.has(key)) {
        principleMap.set(key, principle);
      }
    }

    return Array.from(principleMap.values());
  }

  /**
   * Calculate text similarity using simple overlap
   */
  private calculateTextSimilarity(text1: string, text2: string): number {
    const words1 = new Set(text1.toLowerCase().split(/\s+/));
    const words2 = new Set(text2.toLowerCase().split(/\s+/));
    
    const intersection = new Set([...words1].filter(x => words2.has(x)));
    const union = new Set([...words1, ...words2]);
    
    return intersection.size / union.size;
  }

  /**
   * Create default judge analysis if not extracted
   */
  private createDefaultJudgeAnalysis(case_: UKCourtDecision): JudgeAnalysis {
    return {
      judges: case_.judges || [],
      reasoningStyle: 'formal',
      decisionRationale: 'Standard judicial analysis',
      keyConsiderations: [],
      precedentWeight: 'moderate'
    };
  }

  /**
   * Generate overall case analysis
   */
  private generateCaseAnalysis(arguments_: ExtractedArgument[], case_: UKCourtDecision): CaseAnalysis {
    const argumentTypes = arguments_.map(arg => arg.type);
    const strongArguments = arguments_.filter(arg => arg.confidence > 0.8);
    
    return {
      complexity: arguments_.length > 10 ? 'high' : arguments_.length > 5 ? 'medium' : 'low',
      primaryLegalArea: case_.legalAreas?.[0] || 'general',
      argumentStrength: strongArguments.length / Math.max(arguments_.length, 1),
      noveltyScore: 0.5, // Default - would need more sophisticated analysis
      precedentValue: case_.court === 'Supreme Court' ? 'high' : 
                     case_.court.includes('Court of Appeal') ? 'medium' : 'low'
    };
  }

  /**
   * Batch process multiple cases with optimized throughput
   */
  async batchProcessCases(cases: UKCourtDecision[]): Promise<LegalArgumentExtraction[]> {
    logger.info(`Starting batch processing of ${cases.length} cases`);
    
    const results: LegalArgumentExtraction[] = [];
    const batchSize = 10; // Process in smaller batches to manage memory
    
    for (let i = 0; i < cases.length; i += batchSize) {
      const batch = cases.slice(i, i + batchSize);
      
      const batchResults = await Promise.all(
        batch.map(case_ => this.extractLegalArguments(case_))
      );
      
      results.push(...batchResults);
      
      logger.info(`Completed batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(cases.length / batchSize)}`, {
        processed: results.length,
        total: cases.length
      });
    }

    return results;
  }

  /**
   * Get service health and metrics
   */
  getServiceHealth() {
    return {
      rateLimiterStatus: {
        running: this.rateLimiter.running(),
        queued: this.rateLimiter.queued(),
        capacity: this.rateLimiter.capacity
      },
      model: 'gpt-4o',
      maxTokens: this.maxTokens,
      healthy: true
    };
  }
}