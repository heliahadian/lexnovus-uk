// Argument-Aware Chunking Strategy for UK Legal Text
// Preserves argument boundaries and provides metadata about likely argument positions

import { Logger } from '../utils/logger';

export interface ChunkingConfig {
  maxChunkSize: number;           // Maximum characters per chunk (default: 10000)
  overlapSize: number;            // Overlap between chunks (default: 800)
  preserveArgumentBoundaries: boolean;
  preserveParagraphBoundaries: boolean;
  detectSectionTypes: boolean;
}

export interface TextChunk {
  index: number;
  totalChunks: number;
  text: string;
  startPosition: number;
  endPosition: number;
  sectionType: SectionType | null;
  containsArgumentMarkers: boolean;
  argumentMarkerPositions: number[];
  speakingJudge: string | null;
  metadata: ChunkMetadata;
}

export interface ChunkMetadata {
  wordCount: number;
  paragraphCount: number;
  likelyContainsRatio: boolean;
  likelyContainsObiter: boolean;
  hasJudgeSection: boolean;
  hasPartySubmission: boolean;
}

export enum SectionType {
  HEADER = 'header',
  FACTS = 'facts',
  PROCEDURAL_HISTORY = 'procedural_history',
  PARTY_SUBMISSIONS = 'party_submissions',
  ANALYSIS = 'analysis',
  JUDGMENT = 'judgment',
  DISPOSITION = 'disposition',
  DISSENT = 'dissent',
  CONCURRENCE = 'concurrence',
  UNKNOWN = 'unknown'
}

export class ArgumentChunkingStrategy {
  private readonly logger = new Logger('ArgumentChunkingStrategy');
  private readonly config: ChunkingConfig;

  // UK-specific argument markers
  private readonly UK_ARGUMENT_MARKERS = [
    // Party submissions
    /\b(submission|argument|contention|ground|point)\s+(is|was|being)\b/gi,
    /\b(appellant|respondent|claimant|defendant)\s+(submits?|argues?|contends?|maintains?)\b/gi,
    /\bCounsel for (the )?(appellant|respondent|claimant|defendant)\b/gi,
    /\bIt is submitted that\b/gi,
    /\bOn behalf of (the )?(appellant|respondent)\b/gi,
    /\bMr\.?\s+\w+\s+(QC|KC)?\s+(submits?|argues?|contends?)\b/gi,
    /\bMs\.?\s+\w+\s+(QC|KC)?\s+(submits?|argues?|contends?)\b/gi,

    // Numbered grounds/submissions
    /\b(First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth|Ninth|Tenth)\s+(ground|submission|point|argument)\b/gi,
    /\bGround\s+(\d+|[A-Z])\b/gi,

    // Court responses
    /\bThe court\s+(accepts?|rejects?|finds?|concludes?|holds?)\b/gi,
    /\bI\s+(accept|reject|find|conclude|hold)\s+that\b/gi,
    /\bIn my (judgment|view|opinion)\b/gi,
    /\bI (agree|disagree) with\b/gi,
    /\bI cannot accept\b/gi,
    /\bThis submission (succeeds?|fails?|is rejected|is accepted)\b/gi,

    // Judge speaking indicators
    /\bLord\s+(Justice|Judge)?\s+\w+\s+(said|held|stated|observed)\b/gi,
    /\bLady\s+(Justice|Judge)?\s+\w+\s+(said|held|stated|observed)\b/gi,
    /\b(Mr|Mrs|Ms)\s+Justice\s+\w+\b/gi,
  ];

  // Section type markers
  private readonly SECTION_MARKERS: Record<SectionType, RegExp[]> = {
    [SectionType.HEADER]: [
      /^Neutral Citation/i,
      /^Case No/i,
      /^IN THE (SUPREME COURT|COURT OF APPEAL|HIGH COURT)/i,
    ],
    [SectionType.FACTS]: [
      /\bThe facts\b/i,
      /\bFactual background\b/i,
      /\bBackground\b/i,
      /\bThe circumstances\b/i,
    ],
    [SectionType.PROCEDURAL_HISTORY]: [
      /\bProcedural history\b/i,
      /\bThe proceedings below\b/i,
      /\bEarlier proceedings\b/i,
    ],
    [SectionType.PARTY_SUBMISSIONS]: [
      /\bThe (appellant's?|respondent's?|claimant's?|defendant's?) (submissions?|case|arguments?)\b/i,
      /\bSubmissions\b/i,
      /\bArguments on appeal\b/i,
    ],
    [SectionType.ANALYSIS]: [
      /\bAnalysis\b/i,
      /\bDiscussion\b/i,
      /\bConsideration\b/i,
      /\bThe issues?\b/i,
    ],
    [SectionType.JUDGMENT]: [
      /\bJudgment\b/i,
      /\bDecision\b/i,
      /\bConclusion\b/i,
      /\bI would (allow|dismiss)\b/i,
    ],
    [SectionType.DISPOSITION]: [
      /\bOrder\b/i,
      /\bDisposition\b/i,
      /\bThe appeal is (allowed|dismissed)\b/i,
    ],
    [SectionType.DISSENT]: [
      /\bDissenting\b/i,
      /\bI respectfully disagree\b/i,
      /\bFor these reasons I would have\b/i,
    ],
    [SectionType.CONCURRENCE]: [
      /\bConcurring\b/i,
      /\bI agree with\b/i,
      /\bI would add\b/i,
    ],
    [SectionType.UNKNOWN]: [],
  };

  // Judge name patterns for detecting who is speaking
  private readonly JUDGE_PATTERNS = [
    /^LORD\s+(JUSTICE\s+)?(\w+)/i,
    /^LADY\s+(JUSTICE\s+)?(\w+)/i,
    /^(MR|MRS|MS)\s+JUSTICE\s+(\w+)/i,
    /^LORD\s+(\w+)\s+OF\s+\w+/i,
    /^BARONESS\s+(\w+)/i,
  ];

  constructor(config?: Partial<ChunkingConfig>) {
    this.config = {
      maxChunkSize: config?.maxChunkSize ?? 10000,
      overlapSize: config?.overlapSize ?? 800,
      preserveArgumentBoundaries: config?.preserveArgumentBoundaries ?? true,
      preserveParagraphBoundaries: config?.preserveParagraphBoundaries ?? true,
      detectSectionTypes: config?.detectSectionTypes ?? true,
    };
  }

  chunk(fullText: string): TextChunk[] {
    if (!fullText || fullText.trim().length === 0) {
      return [];
    }

    const paragraphs = this.splitIntoParagraphs(fullText);
    const chunks: TextChunk[] = [];

    let currentChunk = '';
    let currentStartPos = 0;
    let chunkStartPos = 0;

    for (let i = 0; i < paragraphs.length; i++) {
      const para = paragraphs[i];
      const paraWithNewline = para.text + '\n\n';

      // Check if adding this paragraph would exceed max size
      if (currentChunk.length + paraWithNewline.length > this.config.maxChunkSize && currentChunk.length > 0) {
        // Save current chunk
        chunks.push(this.createChunk(
          currentChunk.trim(),
          chunks.length,
          chunkStartPos,
          currentStartPos
        ));

        // Start new chunk with overlap
        const overlapText = this.getOverlapText(currentChunk);
        currentChunk = overlapText + paraWithNewline;
        chunkStartPos = currentStartPos - overlapText.length;
      } else {
        currentChunk += paraWithNewline;
      }

      currentStartPos += paraWithNewline.length;
    }

    // Don't forget the last chunk
    if (currentChunk.trim().length > 0) {
      chunks.push(this.createChunk(
        currentChunk.trim(),
        chunks.length,
        chunkStartPos,
        currentStartPos
      ));
    }

    // Update total chunks count
    const totalChunks = chunks.length;
    chunks.forEach(chunk => {
      chunk.totalChunks = totalChunks;
    });

    this.logger.info(`Chunked text into ${chunks.length} chunks`, {
      totalLength: fullText.length,
      avgChunkSize: Math.round(fullText.length / chunks.length),
      config: this.config,
    });

    return chunks;
  }

  private splitIntoParagraphs(text: string): { text: string; startPos: number }[] {
    const paragraphs: { text: string; startPos: number }[] = [];

    // First try splitting on double newlines
    let parts = text.split(/\n\s*\n/);

    // If we get very few large paragraphs, split on single newlines
    if (parts.length < 5 && text.length > this.config.maxChunkSize * 2) {
      parts = text.split(/\n/);
    }

    // If still too few parts (no newlines at all), split by sentences
    if (parts.length < 3 && text.length > this.config.maxChunkSize * 2) {
      parts = text.split(/(?<=[.!?])\s+/);
    }

    // Last resort: split by character limit
    if (parts.length === 1 && text.length > this.config.maxChunkSize) {
      parts = [];
      for (let i = 0; i < text.length; i += this.config.maxChunkSize - this.config.overlapSize) {
        parts.push(text.substring(i, i + this.config.maxChunkSize));
      }
    }

    let currentPos = 0;
    for (const part of parts) {
      if (part.trim().length > 0) {
        paragraphs.push({
          text: part.trim(),
          startPos: currentPos,
        });
      }
      currentPos += part.length + 2; // Account for \n\n
    }

    return paragraphs;
  }

  private getOverlapText(text: string): string {
    if (text.length <= this.config.overlapSize) {
      return text;
    }

    // Try to find a paragraph boundary within overlap range
    const overlapStart = text.length - this.config.overlapSize;
    const overlapSection = text.substring(overlapStart);

    const paragraphBreak = overlapSection.indexOf('\n\n');
    if (paragraphBreak !== -1 && paragraphBreak < this.config.overlapSize / 2) {
      return overlapSection.substring(paragraphBreak + 2);
    }

    // Fall back to sentence boundary
    const sentenceEnd = overlapSection.search(/[.!?]\s+[A-Z]/);
    if (sentenceEnd !== -1) {
      return overlapSection.substring(sentenceEnd + 2);
    }

    return overlapSection;
  }

  private createChunk(
    text: string,
    index: number,
    startPosition: number,
    endPosition: number
  ): TextChunk {
    const argumentMarkerPositions = this.findArgumentMarkers(text);
    const sectionType = this.config.detectSectionTypes ? this.detectSectionType(text) : null;
    const speakingJudge = this.detectSpeakingJudge(text);
    const metadata = this.extractMetadata(text);

    return {
      index,
      totalChunks: 0, // Will be updated after all chunks created
      text,
      startPosition,
      endPosition,
      sectionType,
      containsArgumentMarkers: argumentMarkerPositions.length > 0,
      argumentMarkerPositions,
      speakingJudge,
      metadata,
    };
  }

  private findArgumentMarkers(text: string): number[] {
    const positions: number[] = [];

    for (const pattern of this.UK_ARGUMENT_MARKERS) {
      // Reset lastIndex for global patterns
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;

      while ((match = pattern.exec(text)) !== null) {
        positions.push(match.index);
      }
    }

    return [...new Set(positions)].sort((a, b) => a - b);
  }

  private detectSectionType(text: string): SectionType {
    // Check first 500 characters for section headers
    const headerText = text.substring(0, 500);

    for (const [sectionType, patterns] of Object.entries(this.SECTION_MARKERS)) {
      if (sectionType === SectionType.UNKNOWN) continue;

      for (const pattern of patterns as RegExp[]) {
        if (pattern.test(headerText)) {
          return sectionType as SectionType;
        }
      }
    }

    return SectionType.UNKNOWN;
  }

  private detectSpeakingJudge(text: string): string | null {
    // Look for judge name at the start of section
    const firstLines = text.substring(0, 200);

    for (const pattern of this.JUDGE_PATTERNS) {
      const match = firstLines.match(pattern);
      if (match) {
        return match[0].trim();
      }
    }

    return null;
  }

  private extractMetadata(text: string): ChunkMetadata {
    const words = text.split(/\s+/).filter(w => w.length > 0);
    const paragraphs = text.split(/\n\s*\n/).filter(p => p.trim().length > 0);

    // Check for ratio/obiter indicators
    const ratioIndicators = [
      /\bratio decidendi\b/i,
      /\bthe ratio\b/i,
      /\bbinding (principle|authority)\b/i,
      /\bI hold that\b/i,
      /\bthe court holds\b/i,
    ];

    const obiterIndicators = [
      /\bobiter dict(um|a)\b/i,
      /\bby way of obiter\b/i,
      /\bI would add\b/i,
      /\bIt is not necessary to decide\b/i,
    ];

    const hasJudgeSection = this.JUDGE_PATTERNS.some(p => p.test(text.substring(0, 200)));
    const hasPartySubmission = /\b(appellant|respondent|claimant|defendant)\s+(submits?|argues?|contends?)\b/i.test(text);

    return {
      wordCount: words.length,
      paragraphCount: paragraphs.length,
      likelyContainsRatio: ratioIndicators.some(p => p.test(text)),
      likelyContainsObiter: obiterIndicators.some(p => p.test(text)),
      hasJudgeSection,
      hasPartySubmission,
    };
  }

  getChunkContext(chunk: TextChunk, allChunks: TextChunk[]): string {
    const contexts: string[] = [];

    if (chunk.index > 0) {
      const prevChunk = allChunks[chunk.index - 1];
      if (prevChunk.sectionType) {
        contexts.push(`Previous section: ${prevChunk.sectionType}`);
      }
      if (prevChunk.speakingJudge) {
        contexts.push(`Previous speaker: ${prevChunk.speakingJudge}`);
      }
    }

    if (chunk.sectionType) {
      contexts.push(`Current section: ${chunk.sectionType}`);
    }

    if (chunk.speakingJudge) {
      contexts.push(`Current speaker: ${chunk.speakingJudge}`);
    }

    if (chunk.metadata.likelyContainsRatio) {
      contexts.push('Likely contains ratio decidendi');
    }

    if (chunk.metadata.hasPartySubmission) {
      contexts.push('Contains party submissions');
    }

    return contexts.join('. ') || 'No specific context detected';
  }
}
