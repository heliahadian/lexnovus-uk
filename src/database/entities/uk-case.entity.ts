import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

@Entity('uk_court_decisions')
@Index(['neutralCitation'], { unique: true })
@Index(['court', 'judgmentDate'])
@Index(['judgmentDate'])
export class UKCourtDecision {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true, length: 100 })
  @Index()
  neutralCitation: string; // [2024] UKSC 1

  @Column({ length: 500 })
  caseName: string;

  @Column({ length: 200, nullable: true })
  caseNumber: string;

  @Column({ type: 'date' })
  @Index()
  judgmentDate: Date;

  @Column({ 
    type: 'enum',
    enum: ['Supreme Court', 'Court of Appeal (Civil)', 'Court of Appeal (Criminal)', 
           'High Court (King\'s Bench)', 'High Court (Chancery)', 'High Court (Family)', 
           'High Court (Administrative)', 'Upper Tribunal', 'First-tier Tribunal']
  })
  @Index()
  court: string;

  @Column({ type: 'simple-array', nullable: true })
  legalAreas: string[]; // contract, tort, criminal, family, etc.

  @Column({ type: 'text', nullable: true })
  summary: string;

  @Column({ type: 'text' })
  fullText: string;

  @Column({ type: 'text' })
  rawHtml: string;

  @Column({ length: 500 })
  sourceUrl: string;

  @Column({ type: 'simple-array', nullable: true })
  keywords: string[];

  @Column({ type: 'simple-array', nullable: true })
  statutesCited: string[]; // Acts cited

  @Column({ type: 'simple-array', nullable: true })
  casesCited: string[]; // Other case citations

  @Column({ type: 'simple-array', nullable: true })
  judges: string[]; // Judge names

  @Column({ type: 'jsonb', nullable: true })
  parties: {
    appellant?: string;
    respondent?: string;
    claimant?: string;
    defendant?: string;
    applicant?: string;
    [key: string]: string | undefined;
  };

  @Column({ type: 'jsonb', nullable: true })
  outcome: {
    decision: string;
    appealAllowed?: boolean;
    damages?: number;
    costs?: number;
    orders: string[];
  };

  @Column({ type: 'float', array: true, nullable: true })
  embedding: number[]; // Vector embedding for semantic search

  @CreateDateColumn()
  scrapedAt: Date;

  @UpdateDateColumn()
  lastUpdated: Date;

  @Column({ type: 'boolean', default: false })
  @Index()
  processed: boolean; // Whether arguments have been extracted

  @Column({ type: 'boolean', default: false })
  @Index()
  inNeo4j: boolean; // Whether imported to Neo4j
}

@Entity('uk_judges')
@Index(['name'], { unique: true })
export class UKJudge {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true, length: 200 })
  name: string;

  @Column({ length: 100, nullable: true })
  title: string; // Lord Justice, Mr Justice, etc.

  @Column({ type: 'simple-array', nullable: true })
  courts: string[]; // Courts where they sit

  @Column({ type: 'date', nullable: true })
  appointedDate: Date;

  @Column({ type: 'date', nullable: true })
  retiredDate: Date;

  @Column({ type: 'simple-array', nullable: true })
  specialties: string[]; // Areas of expertise

  @Column({ type: 'jsonb', nullable: true })
  statistics: {
    totalCases: number;
    appealsAllowed: number;
    appealsRefused: number;
    avgCaseLength: number; // Average days from filing to judgment
  };

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('uk_courts')
@Index(['code'], { unique: true })
export class UKCourtInfo {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true, length: 20 })
  code: string; // UKSC, EWCA, EWHC, etc.

  @Column({ length: 200 })
  fullName: string;

  @Column({ type: 'int' })
  level: number; // 1=Supreme, 2=Appeal, 3=High, etc.

  @Column({ length: 50, nullable: true })
  jurisdiction: string; // Civil, Criminal, Family, etc.

  @Column({ type: 'jsonb', nullable: true })
  citationFormat: {
    pattern: string; // [YYYY] UKSC N
    example: string; // [2024] UKSC 1
  };

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @CreateDateColumn()
  createdAt: Date;
}