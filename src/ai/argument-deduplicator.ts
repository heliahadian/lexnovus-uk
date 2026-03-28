// Argument Deduplicator - Cross-chunk argument deduplication using Jaccard similarity
// Merges arguments that appear across multiple chunks while preserving highest-confidence versions

import { Logger } from '../utils/logger';
import {
  ExtractedArgument,
  ArgumentType,
  PartyType,
  ArgumentDeduplicationResult,
  ArgumentMergeLog,
  ChunkExtractionResult,
} from '../services/ai-types';

export interface DeduplicationConfig {
  similarityThreshold: number;      // Minimum Jaccard similarity to merge (default: 0.85)
  minWordOverlap: number;           // Minimum overlapping words (default: 10)
  requireSameType: boolean;         // Require same argument type to merge (default: true)
  requireSameParty: boolean;        // Require same party type to merge (default: true)
  preferHigherConfidence: boolean;  // Keep higher confidence text (default: true)
}

export class ArgumentDeduplicator {
  private readonly logger = new Logger('ArgumentDeduplicator');
  private readonly config: DeduplicationConfig;

  constructor(config?: Partial<DeduplicationConfig>) {
    this.config = {
      similarityThreshold: config?.similarityThreshold ?? 0.85,
      minWordOverlap: config?.minWordOverlap ?? 10,
      requireSameType: config?.requireSameType ?? true,
      requireSameParty: config?.requireSameParty ?? true,
      preferHigherConfidence: config?.preferHigherConfidence ?? true,
    };
  }

  deduplicateArguments(
    chunkExtractions: ChunkExtractionResult[]
  ): ArgumentDeduplicationResult {
    const allArguments = this.flattenArguments(chunkExtractions);
    const deduplicated: ExtractedArgument[] = [];
    const mergeLog: ArgumentMergeLog[] = [];

    this.logger.info(`Starting deduplication of ${allArguments.length} arguments`);

    for (const arg of allArguments) {
      const similarArg = this.findSimilarArgument(arg, deduplicated);

      if (similarArg) {
        const mergeEntry = this.mergeArguments(similarArg.argument, arg);
        mergeLog.push({
          targetArgumentId: similarArg.argument.id,
          mergedArgumentId: arg.id,
          similarityScore: similarArg.similarity,
          fieldsUpdated: mergeEntry.fieldsUpdated,
        });
      } else {
        deduplicated.push({ ...arg });
      }
    }

    const result: ArgumentDeduplicationResult = {
      originalCount: allArguments.length,
      deduplicatedCount: deduplicated.length,
      mergedCount: mergeLog.length,
      arguments: deduplicated,
      mergeLog,
    };

    this.logger.info(`Deduplication complete`, {
      original: result.originalCount,
      deduplicated: result.deduplicatedCount,
      merged: result.mergedCount,
      reductionPercent: Math.round((1 - result.deduplicatedCount / result.originalCount) * 100),
    });

    return result;
  }

  private flattenArguments(chunkExtractions: ChunkExtractionResult[]): ExtractedArgument[] {
    const allArguments: ExtractedArgument[] = [];

    for (const chunk of chunkExtractions) {
      for (const arg of chunk.arguments) {
        allArguments.push({
          ...arg,
          // Add chunk tracking metadata if not present
          position: arg.position || [{
            startIndex: 0,
            endIndex: arg.text.length,
            paragraph: chunk.chunkIndex,
          }],
        });
      }
    }

    // Sort by confidence descending so higher confidence arguments are processed first
    return allArguments.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
  }

  private findSimilarArgument(
    arg: ExtractedArgument,
    existing: ExtractedArgument[]
  ): { argument: ExtractedArgument; similarity: number } | null {
    let bestMatch: { argument: ExtractedArgument; similarity: number } | null = null;

    for (const existingArg of existing) {
      // Check type requirements
      if (this.config.requireSameType && arg.type !== existingArg.type) {
        continue;
      }

      if (this.config.requireSameParty && arg.party !== existingArg.party) {
        continue;
      }

      // Calculate text similarity
      const similarity = this.calculateTextSimilarity(arg.text, existingArg.text);

      if (similarity >= this.config.similarityThreshold) {
        if (!bestMatch || similarity > bestMatch.similarity) {
          bestMatch = { argument: existingArg, similarity };
        }
      }
    }

    return bestMatch;
  }

  private calculateTextSimilarity(text1: string, text2: string): number {
    const words1 = this.tokenize(text1);
    const words2 = this.tokenize(text2);

    if (words1.size === 0 || words2.size === 0) {
      return 0;
    }

    // Calculate Jaccard similarity
    const intersection = new Set([...words1].filter(x => words2.has(x)));
    const union = new Set([...words1, ...words2]);

    // Check minimum word overlap
    if (intersection.size < this.config.minWordOverlap) {
      return 0;
    }

    return intersection.size / union.size;
  }

  private tokenize(text: string): Set<string> {
    // Convert to lowercase and split into words
    const words = text
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length > 2); // Ignore very short words

    return new Set(words);
  }

  private mergeArguments(
    target: ExtractedArgument,
    source: ExtractedArgument
  ): { fieldsUpdated: string[] } {
    const fieldsUpdated: string[] = [];

    // Keep higher confidence version of text fields
    if (this.config.preferHigherConfidence && source.confidence > target.confidence) {
      target.text = source.text;
      target.summary = source.summary;
      target.confidence = source.confidence;
      fieldsUpdated.push('text', 'summary', 'confidence');
    } else {
      // Average confidence if keeping original text
      target.confidence = (target.confidence + source.confidence) / 2;
      fieldsUpdated.push('confidence');
    }

    // Merge text positions
    if (source.position && source.position.length > 0) {
      target.position = [...(target.position || []), ...source.position];
      fieldsUpdated.push('position');
    }

    // Merge supporting cases (union)
    if (source.supportingCases && source.supportingCases.length > 0) {
      const existing = new Set(target.supportingCases || []);
      const merged = new Set([...existing, ...source.supportingCases]);
      target.supportingCases = Array.from(merged);
      fieldsUpdated.push('supportingCases');
    }

    // Merge contravention cases (union)
    if (source.contraventionCases && source.contraventionCases.length > 0) {
      const existing = new Set(target.contraventionCases || []);
      const merged = new Set([...existing, ...source.contraventionCases]);
      target.contraventionCases = Array.from(merged);
      fieldsUpdated.push('contraventionCases');
    }

    // Merge legal basis (union)
    if (source.legalBasis && source.legalBasis.length > 0) {
      const existing = new Set(target.legalBasis || []);
      const merged = new Set([...existing, ...source.legalBasis]);
      target.legalBasis = Array.from(merged);
      fieldsUpdated.push('legalBasis');
    }

    // Merge judicial response if source has more detail
    if (source.judicialResponse) {
      if (!target.judicialResponse) {
        target.judicialResponse = source.judicialResponse;
        fieldsUpdated.push('judicialResponse');
      } else if (
        source.judicialResponse.reasoning &&
        source.judicialResponse.reasoning.length > (target.judicialResponse.reasoning?.length || 0)
      ) {
        // Keep longer/more detailed reasoning
        target.judicialResponse = {
          ...target.judicialResponse,
          ...source.judicialResponse,
          judicialComments: [
            ...(target.judicialResponse.judicialComments || []),
            ...(source.judicialResponse.judicialComments || []),
          ],
          precedentCited: [
            ...new Set([
              ...(target.judicialResponse.precedentCited || []),
              ...(source.judicialResponse.precedentCited || []),
            ]),
          ],
        };
        fieldsUpdated.push('judicialResponse');
      }
    }

    // Use more severe outcome if different
    if (source.outcome && source.outcome !== target.outcome) {
      // Priority: rejected > partially_accepted > accepted
      const outcomePriority: Record<string, number> = {
        rejected: 3,
        partially_accepted: 2,
        accepted: 1,
        reserved: 0,
        distinguished: 2,
        followed: 1,
      };

      const sourceP = outcomePriority[source.outcome] || 0;
      const targetP = outcomePriority[target.outcome] || 0;

      if (sourceP > targetP) {
        target.outcome = source.outcome;
        fieldsUpdated.push('outcome');
      }
    }

    return { fieldsUpdated };
  }

  calculateDeduplicationStats(result: ArgumentDeduplicationResult): {
    reductionRate: number;
    averageMergeSize: number;
    typeDistribution: Record<string, number>;
    partyDistribution: Record<string, number>;
  } {
    // Calculate how many arguments were merged into each target
    const mergeCountByTarget: Record<string, number> = {};
    for (const log of result.mergeLog) {
      mergeCountByTarget[log.targetArgumentId] = (mergeCountByTarget[log.targetArgumentId] || 0) + 1;
    }

    const mergeCounts = Object.values(mergeCountByTarget);
    const averageMergeSize = mergeCounts.length > 0
      ? mergeCounts.reduce((a, b) => a + b, 0) / mergeCounts.length
      : 0;

    // Type distribution
    const typeDistribution: Record<string, number> = {};
    for (const arg of result.arguments) {
      typeDistribution[arg.type] = (typeDistribution[arg.type] || 0) + 1;
    }

    // Party distribution
    const partyDistribution: Record<string, number> = {};
    for (const arg of result.arguments) {
      partyDistribution[arg.party] = (partyDistribution[arg.party] || 0) + 1;
    }

    return {
      reductionRate: 1 - (result.deduplicatedCount / result.originalCount),
      averageMergeSize: averageMergeSize + 1, // +1 to include the original
      typeDistribution,
      partyDistribution,
    };
  }
}
