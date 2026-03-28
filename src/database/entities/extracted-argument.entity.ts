import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index, ManyToOne, JoinColumn } from 'typeorm';
import { ArgumentType, PartyType, ArgumentOutcome, ArgumentStrength } from '../../services/ai-types';

@Entity('extracted_arguments')
@Index(['caseId', 'argumentType'])
@Index(['respondingJudgeName', 'outcome'])
@Index(['partyType', 'successful'])
@Index(['court', 'judgmentDate'])
export class ExtractedArgument {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  caseId: string; // FK to uk_court_decisions.id

  @Column({ length: 100 })
  @Index()
  neutralCitation: string; // [2024] UKSC 1 - for quick lookups

  @Column({
    type: 'enum',
    enum: ['factual', 'legal', 'procedural', 'constitutional', 'statutory_interpretation',
           'common_law', 'ratio_decidendi', 'obiter_dicta', 'dissenting', 'concurring']
  })
  @Index()
  argumentType: ArgumentType;

  @Column({
    type: 'enum',
    enum: ['appellant', 'respondent', 'claimant', 'defendant', 'applicant', 'intervenor', 'court', 'judge']
  })
  @Index()
  partyType: PartyType;

  @Column({ length: 300, nullable: true })
  partyName: string; // "Smith & Co Ltd"

  @Column({ type: 'text' })
  argumentText: string; // Full argument text

  @Column({ type: 'text' })
  argumentSummary: string; // 50-100 word summary

  @Column({ type: 'simple-array', nullable: true })
  legalBasis: string[]; // Statutes/principles cited

  @Column({ type: 'simple-array', nullable: true })
  supportingCases: string[]; // Case citations that support this argument

  @Column({ type: 'simple-array', nullable: true })
  contraventionCases: string[]; // Cases that contradict this argument

  @Column({
    type: 'enum',
    enum: ['accepted', 'rejected', 'partially_accepted', 'reserved', 'distinguished', 'followed']
  })
  @Index()
  outcome: ArgumentOutcome;

  @Column({ type: 'boolean' })
  @Index()
  successful: boolean; // Simplified success flag for analytics

  @Column({
    type: 'enum',
    enum: ['weak', 'moderate', 'strong', 'compelling']
  })
  strength: ArgumentStrength;

  @Column({ type: 'float' })
  confidence: number; // 0-1 extraction confidence

  // Judge Response Fields (critical for analytics)
  @Column({ length: 200, nullable: true })
  @Index()
  respondingJudgeName: string; // Judge who responded to this argument

  @Column({ type: 'text', nullable: true })
  judicialResponse: string; // Judge's reasoning on this argument

  @Column({ type: 'simple-array', nullable: true })
  judicialComments: string[]; // Additional judicial remarks

  @Column({ type: 'simple-array', nullable: true })
  precedentsCitedByJudge: string[]; // Cases judge used in response

  @Column({ type: 'boolean', default: false })
  isLeadJudgment: boolean; // Whether this is from the lead judgment

  // Position tracking for verification
  @Column({ type: 'jsonb', nullable: true })
  textPositions: { startIndex: number; endIndex: number; paragraph?: number }[];

  // Chunk tracking for deduplication
  @Column({ type: 'int', nullable: true })
  sourceChunkIndex: number;

  @Column({ type: 'boolean', default: false })
  mergedFromMultipleChunks: boolean;

  // Case metadata (denormalized for query performance)
  @Column({ length: 100 })
  @Index()
  court: string;

  @Column({ type: 'date' })
  @Index()
  judgmentDate: Date;

  @Column({ type: 'simple-array', nullable: true })
  legalAreas: string[];

  // Timestamps
  @CreateDateColumn()
  extractedAt: Date;

  // Vector embedding for semantic similarity search
  @Column({ type: 'float', array: true, nullable: true })
  embedding: number[];

  // Sync status
  @Column({ type: 'boolean', default: false })
  @Index()
  inNeo4j: boolean;
}

// Additional index definitions for complex queries
// These would be created via migration:
// CREATE INDEX idx_arg_judge_court_outcome ON extracted_arguments(responding_judge_name, court, outcome);
// CREATE INDEX idx_arg_type_court_success ON extracted_arguments(argument_type, court, successful);
// CREATE INDEX idx_arg_legal_area ON extracted_arguments USING GIN(legal_areas);
