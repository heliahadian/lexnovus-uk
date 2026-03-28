// AI Extraction Types for UK Legal Case Processing
// Comprehensive type definitions for GPT-4o legal argument extraction

export interface LegalArgumentExtraction {
  caseId: string;
  neutralCitation: string;
  court: string;
  arguments: ExtractedArgument[];
  entities: ExtractedLegalEntity[];
  precedentRelationships: PrecedentRelationship[];
  legalPrinciples: LegalPrinciple[];
  judgeAnalysis: JudgeAnalysis;
  caseAnalysis: CaseAnalysis;
  metadata: ExtractionMetadata;
}

export interface ExtractedArgument {
  id: string;
  type: ArgumentType;
  party: PartyType;
  text: string;
  summary: string;
  // Specific argument tracking for analytics
  doctrine?: string;           // e.g., "Wednesbury unreasonableness", "proportionality test"
  statute?: string;            // e.g., "Section 14 Consumer Rights Act 2015"
  specificArgument?: string;   // Normalized argument description for grouping
  legalBasis: string[];
  outcome: ArgumentOutcome;
  strength: ArgumentStrength;
  confidence: number;
  position?: TextPosition[];
  supportingCases?: string[];
  contraventionCases?: string[];
  judicialResponse?: JudicialResponse;

  // Paragraph citations (for direct citation in legal documents)
  paragraphRef?: string;       // e.g., "[45]", "[67]-[69]"
  keyQuote?: string;           // Exact key sentence from judgment (verbatim)
  ratioText?: string;          // If ratio decidendi, the precise legal principle

  // Ratio vs Obiter distinction
  isRatio?: boolean;           // true if ratio decidendi (binding), false if obiter
  bindingPrinciple?: string;   // The precise legal principle if isRatio=true

  // Dissent tracking
  isDissent?: boolean;         // true if from dissenting judgment
  dissentingJudge?: string;    // Name of dissenting judge
  majorityView?: string;       // What majority held on this point

  // Counter-argument tracking (argument exchanges)
  respondsTo?: string;         // ID of the argument this counters (null if original claim)
  exchangeSequence?: number;   // Position in argument chain: 1=original, 2=response, 3=reply
  counterParty?: string;       // Which party is responding

  // Evidence tracking
  evidence?: EvidenceItem[];   // Supporting evidence for this argument

  // Winning formulations (for accepted arguments)
  winningPhrase?: string;      // Exact quote from successful argument
  whyEffective?: string;       // Why this formulation worked (judge's words)

  // Judicial reasoning analysis (separate from response)
  judicialReasoning?: JudicialReasoningAnalysis;

  // Burden of proof
  burden?: BurdenOfProof;

  // Financial/Damages (for commercial cases)
  damages?: DamagesInfo;
}

export enum ArgumentType {
  FACTUAL = 'factual',
  LEGAL = 'legal', 
  PROCEDURAL = 'procedural',
  CONSTITUTIONAL = 'constitutional',
  STATUTORY_INTERPRETATION = 'statutory_interpretation',
  COMMON_LAW = 'common_law',
  RATIO_DECIDENDI = 'ratio_decidendi',
  OBITER_DICTA = 'obiter_dicta',
  DISSENTING = 'dissenting',
  CONCURRING = 'concurring'
}

export enum PartyType {
  APPELLANT = 'appellant',
  RESPONDENT = 'respondent', 
  CLAIMANT = 'claimant',
  DEFENDANT = 'defendant',
  APPLICANT = 'applicant',
  INTERVENOR = 'intervenor',
  COURT = 'court',
  JUDGE = 'judge'
}

export enum ArgumentOutcome {
  ACCEPTED = 'accepted',
  REJECTED = 'rejected',
  PARTIALLY_ACCEPTED = 'partially_accepted',
  RESERVED = 'reserved',
  DISTINGUISHED = 'distinguished',
  FOLLOWED = 'followed'
}

export enum ArgumentStrength {
  WEAK = 'weak',
  MODERATE = 'moderate', 
  STRONG = 'strong',
  COMPELLING = 'compelling'
}

export interface TextPosition {
  startIndex: number;
  endIndex: number;
  paragraph?: number;
  section?: string;
}

export interface JudicialResponse {
  judgeName?: string;        // Name of the judge who responded to this argument
  responseType: 'accept' | 'reject' | 'distinguish' | 'qualify' | 'question' | 'defer';
  reasoning: string;
  precedentCited?: string[];
  judicialComments: string[];
  paragraphRef?: string;     // Paragraph number of judicial response, e.g., "[89]"
  quotedReasoning?: string;  // Exact quote of key judicial statement (1-2 sentences)
}

// Panel composition for case-level judicial analysis
export interface JudgmentAttribution {
  author: string;            // Judge who wrote this judgment
  paragraphRange?: string;   // e.g., "[1]-[89]"
  agreedWith?: string;       // For concurring: "lead" or specific judge name
  additionalReasoning?: string;
}

export interface DissentingJudgment {
  author: string;
  keyDisagreement: string;
  alternativeRatio?: string;  // What they would have held
  paragraphRange?: string;
}

// Evidence tracking for arguments
export interface EvidenceItem {
  type: EvidenceType;
  description: string;
  weight: EvidenceWeight;
  citation?: string;           // Reference in judgment if any
}

export enum EvidenceType {
  DOCUMENTARY = 'documentary',
  WITNESS = 'witness',
  EXPERT = 'expert',
  CIRCUMSTANTIAL = 'circumstantial'
}

export enum EvidenceWeight {
  DECISIVE = 'decisive',
  SUPPORTING = 'supporting',
  MINOR = 'minor',
  REJECTED = 'rejected'
}

// Judicial reasoning analysis (separate entity for judge pattern analysis)
export interface JudicialReasoningAnalysis {
  style: ReasoningApproach;
  keyFactors: string[];
  burdenAnalysis?: string;           // How burden of proof was handled
  proportionalityApplied?: boolean;
  humanRightsConsidered?: boolean;
}

export enum ReasoningApproach {
  TEXTUAL = 'textual',
  PURPOSIVE = 'purposive',
  POLICY = 'policy',
  PRECEDENT_BASED = 'precedent_based'
}

// Burden of proof tracking
export interface BurdenOfProof {
  initialBearer: BurdenBearer;
  standard: BurdenStandard;
  shifted?: boolean;
  shiftReason?: string;
}

export enum BurdenBearer {
  CLAIMANT = 'claimant',
  DEFENDANT = 'defendant',
  APPELLANT = 'appellant',
  RESPONDENT = 'respondent',
  APPLICANT = 'applicant',
  PROSECUTION = 'prosecution'
}

export enum BurdenStandard {
  BALANCE_OF_PROBABILITIES = 'balance_of_probabilities',
  BEYOND_REASONABLE_DOUBT = 'beyond_reasonable_doubt',
  HEIGHTENED = 'heightened',
  PRIMA_FACIE = 'prima_facie'
}

// Damages/Financial tracking for commercial cases
export interface DamagesInfo {
  claimed?: number;
  awarded?: number;
  category: DamagesCategory;
  reduction?: string;          // Reason for reduction if any
}

export enum DamagesCategory {
  COMPENSATORY = 'compensatory',
  PUNITIVE = 'punitive',
  NOMINAL = 'nominal',
  COSTS = 'costs',
  AGGRAVATED = 'aggravated',
  EXEMPLARY = 'exemplary'
}

// Appeal tracking
export interface AppealInfo {
  isAppeal: boolean;
  appealFrom?: string;         // Citation of lower court decision
  appealOutcome?: AppealOutcome;
  leaveGranted?: boolean;
}

export enum AppealOutcome {
  ALLOWED = 'allowed',
  DISMISSED = 'dismissed',
  ALLOWED_IN_PART = 'allowed_in_part'
}

// Court hierarchy for binding precedent analysis
export interface CourtHierarchy {
  courtLevel: CourtLevel;
  jurisdiction: Jurisdiction;
}

export enum CourtLevel {
  UKSC = 1,              // Supreme Court - highest
  EWCA = 2,              // Court of Appeal
  EWHC = 3,              // High Court
  UPPER_TRIBUNAL = 4,    // Upper Tribunal
  OTHER = 5              // Other tribunals/courts
}

export enum Jurisdiction {
  ENGLAND_WALES = 'england_wales',
  SCOTLAND = 'scotland',
  NORTHERN_IRELAND = 'northern_ireland',
  UK_WIDE = 'uk_wide'
}

export interface ExtractedLegalEntity {
  id: string;
  type: LegalEntityType;
  name: string;
  fullName?: string;
  role?: string;
  court?: string;
  mentions: number;
  confidence: number;
  context: string[];
  attributes?: { [key: string]: any };
}

export enum LegalEntityType {
  JUDGE = 'judge',
  BARRISTER = 'barrister', 
  SOLICITOR = 'solicitor',
  QC_KC = 'qc_kc',
  COURT = 'court',
  PARTY = 'party',
  STATUTE = 'statute',
  REGULATION = 'regulation',
  CASE_LAW = 'case_law',
  LEGAL_PRINCIPLE = 'legal_principle',
  JURISDICTION = 'jurisdiction'
}

export interface PrecedentRelationship {
  id: string;
  citedCase: string;
  citingCase: string;
  relationshipType: PrecedentType;
  strength: PrecedentStrength;
  description: string;
  legalPrinciple?: string;
  distinguishingFactors?: string[];
  bindingLevel: BindingLevel;
  frequency: number;
  judicialTreatment: JudicialTreatment;
}

export enum PrecedentType {
  FOLLOWED = 'followed',
  DISTINGUISHED = 'distinguished',
  OVERRULED = 'overruled',
  APPLIED = 'applied',
  CONSIDERED = 'considered',
  REFERRED_TO = 'referred_to',
  APPROVED = 'approved',
  DISAPPROVED = 'disapproved',
  DOUBT_CAST = 'doubt_cast',
  EXPLAINED = 'explained'
}

export enum PrecedentStrength {
  BINDING = 'binding',
  HIGHLY_PERSUASIVE = 'highly_persuasive',
  PERSUASIVE = 'persuasive',
  ILLUSTRATIVE = 'illustrative',
  WEAK = 'weak'
}

export enum BindingLevel {
  BINDING_PRECEDENT = 'binding_precedent',
  PERSUASIVE_PRECEDENT = 'persuasive_precedent',
  OBITER_DICTA = 'obiter_dicta',
  FOREIGN_JURISDICTION = 'foreign_jurisdiction',
  ACADEMIC_AUTHORITY = 'academic_authority'
}

export enum JudicialTreatment {
  CENTRAL_TO_DECISION = 'central_to_decision',
  IMPORTANT_CONSIDERATION = 'important_consideration',
  BACKGROUND_REFERENCE = 'background_reference',
  PASSING_MENTION = 'passing_mention'
}

export interface LegalPrinciple {
  id: string;
  name: string;
  description: string;
  category: PrincipleCategory;
  source: PrincipleSource;
  jurisdiction: string[];
  established: boolean;
  strength: PrincipleStrength;
  applications: string[];
  limitations: string[];
  relatedPrinciples: string[];
}

export enum PrincipleCategory {
  CONSTITUTIONAL = 'constitutional',
  CONTRACT = 'contract',
  TORT = 'tort',
  CRIMINAL = 'criminal',
  ADMINISTRATIVE = 'administrative',
  HUMAN_RIGHTS = 'human_rights',
  FAMILY = 'family',
  COMMERCIAL = 'commercial',
  PROPERTY = 'property',
  EVIDENCE = 'evidence',
  PROCEDURE = 'procedure'
}

export enum PrincipleSource {
  COMMON_LAW = 'common_law',
  STATUTE = 'statute',
  EUROPEAN_LAW = 'european_law',
  CONSTITUTIONAL_LAW = 'constitutional_law',
  INTERNATIONAL_LAW = 'international_law'
}

export enum PrincipleStrength {
  FUNDAMENTAL = 'fundamental',
  WELL_ESTABLISHED = 'well_established',
  SETTLED = 'settled',
  DEVELOPING = 'developing',
  DISPUTED = 'disputed'
}

export interface JudgeAnalysis {
  judges: string[];
  // Lead judgment attribution
  leadJudgment?: JudgmentAttribution;
  // Concurring judgments
  concurringJudgments?: JudgmentAttribution[];
  // Dissenting judgments
  dissentingJudgments?: DissentingJudgment[];
  // Decision split (e.g., "5-0", "4-1", "3-2")
  decisionSplit?: string;
  reasoningStyle: ReasoningStyle;
  decisionRationale: string;
  keyConsiderations: string[];
  precedentWeight: PrecedentWeight;
  judicialPhilosophy?: JudicialPhilosophy;
  dissents?: DissentAnalysis[];
  unanimity?: boolean;
  writingStyle?: WritingStyle;
}

export enum ReasoningStyle {
  FORMALIST = 'formalist',
  FUNCTIONALIST = 'functionalist', 
  TEXTUALIST = 'textualist',
  PURPOSIVE = 'purposive',
  PRAGMATIC = 'pragmatic',
  CONSERVATIVE = 'conservative',
  PROGRESSIVE = 'progressive'
}

export enum PrecedentWeight {
  HEAVY_RELIANCE = 'heavy_reliance',
  MODERATE = 'moderate',
  LIGHT = 'light',
  MINIMAL = 'minimal',
  PRECEDENT_SETTING = 'precedent_setting'
}

export enum JudicialPhilosophy {
  STRICT_INTERPRETATION = 'strict_interpretation',
  LIBERAL_INTERPRETATION = 'liberal_interpretation',
  ORIGINALIST = 'originalist',
  LIVING_CONSTITUTION = 'living_constitution'
}

export interface DissentAnalysis {
  judge: string;
  reasonsForDissent: string[];
  alternativeApproach: string;
  precedentsReliedUpon: string[];
  impact: DissentImpact;
}

export enum DissentImpact {
  INFLUENTIAL = 'influential',
  NOTED = 'noted',
  MINIMAL = 'minimal',
  ACADEMIC_INTEREST = 'academic_interest'
}

export enum WritingStyle {
  TECHNICAL = 'technical',
  ACCESSIBLE = 'accessible',
  SCHOLARLY = 'scholarly',
  PRACTICAL = 'practical',
  CONCISE = 'concise',
  DETAILED = 'detailed'
}

export interface CaseAnalysis {
  complexity: CaseComplexity;
  primaryLegalArea: string;
  argumentStrength: number; // 0-1 scale
  noveltyScore: number; // 0-1 scale  
  precedentValue: PrecedentValue;
  importanceRating?: ImportanceRating;
  socialImpact?: SocialImpact;
  economicImpact?: EconomicImpact;
}

export enum CaseComplexity {
  LOW = 'low',
  MEDIUM = 'medium', 
  HIGH = 'high',
  EXTREMELY_COMPLEX = 'extremely_complex'
}

export enum PrecedentValue {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  LANDMARK = 'landmark'
}

export enum ImportanceRating {
  ROUTINE = 'routine',
  SIGNIFICANT = 'significant',
  MAJOR = 'major',
  LANDMARK = 'landmark',
  TRANSFORMATIVE = 'transformative'
}

export enum SocialImpact {
  MINIMAL = 'minimal',
  MODERATE = 'moderate',
  SIGNIFICANT = 'significant',
  WIDESPREAD = 'widespread',
  TRANSFORMATIVE = 'transformative'
}

export enum EconomicImpact {
  NEGLIGIBLE = 'negligible',
  LOW = 'low',
  MODERATE = 'moderate',
  SUBSTANTIAL = 'substantial',
  MAJOR = 'major'
}

export interface ExtractionMetadata {
  extractedAt: Date;
  model: string;
  modelVersion?: string;
  processingTime: number; // milliseconds
  chunkCount?: number;
  chunkIndex?: number;
  chunkLength?: number;
  accuracy: number; // 0-1 scale from validator
  confidence: number; // 0-1 scale overall confidence
  warningsCount?: number;
  errorsEncountered?: string[];
  promptVersion?: string;
  tokenUsage?: TokenUsage;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cost?: number; // USD
}

export interface ValidationResult {
  accuracy: number;
  confidence: number;
  issues: ValidationIssue[];
  recommendations: string[];
  passedChecks: string[];
  failedChecks: string[];
}

export interface ValidationIssue {
  type: IssueType;
  severity: IssueSeverity;
  description: string;
  field?: string;
  suggestion?: string;
}

export enum IssueType {
  MISSING_REQUIRED_FIELD = 'missing_required_field',
  INVALID_FORMAT = 'invalid_format',
  INCONSISTENT_DATA = 'inconsistent_data',
  LOW_CONFIDENCE = 'low_confidence',
  CONTRADICTORY_INFORMATION = 'contradictory_information',
  INCOMPLETE_EXTRACTION = 'incomplete_extraction',
  LEGAL_INACCURACY = 'legal_inaccuracy'
}

export enum IssueSeverity {
  CRITICAL = 'critical',
  HIGH = 'high',
  MEDIUM = 'medium', 
  LOW = 'low',
  INFO = 'info'
}

// Neo4j Relationship Types
export interface Neo4jRelationship {
  type: Neo4jRelationshipType;
  properties: { [key: string]: any };
  direction: 'OUTGOING' | 'INCOMING' | 'BOTH';
}

export enum Neo4jRelationshipType {
  CITES = 'CITES',
  FOLLOWS = 'FOLLOWS', 
  DISTINGUISHES = 'DISTINGUISHES',
  OVERRULES = 'OVERRULES',
  APPLIES = 'APPLIES',
  HEARD_BY = 'HEARD_BY',
  DECIDED_BY = 'DECIDED_BY',
  APPEALS_FROM = 'APPEALS_FROM',
  INVOLVES_PARTY = 'INVOLVES_PARTY',
  ESTABLISHES_PRINCIPLE = 'ESTABLISHES_PRINCIPLE',
  INTERPRETS_STATUTE = 'INTERPRETS_STATUTE',
  ARGUED_BY = 'ARGUED_BY',
  SUCCEEDED_BY = 'SUCCEEDED_BY'
}

// Judge-Argument Linking Types for Analytics Pipeline

export interface ArgumentJudgeLink {
  argumentId: string;
  judgeName: string;
  responseType: 'accept' | 'reject' | 'distinguish' | 'partial' | 'defer' | 'question';
  reasoning: string;
  precedentsCited: string[];
  isLeadJudgment: boolean;
  confidence: number;
}

export interface LinkedArgumentExtraction {
  caseId: string;
  neutralCitation: string;
  court: string;
  judgmentDate: Date;
  arguments: ExtractedArgumentWithLinks[];
  judgeDecisionMap: Map<string, JudgeDecisionSection>;
  linkingConfidence: number;
  metadata: ExtractionMetadata;
}

export interface ExtractedArgumentWithLinks extends ExtractedArgument {
  judgeLinks: ArgumentJudgeLink[];
  allRespondingJudges: string[];
  primaryRespondingJudge: string | null;
  consensusOutcome: ArgumentOutcome;
}

export interface JudgeDecisionSection {
  judgeName: string;
  sectionStart: number;
  sectionEnd: number;
  isLeadJudgment: boolean;
  isDissenting: boolean;
  isConcurring: boolean;
  argumentsAddressed: string[]; // argument IDs
}

export interface ArgumentExtractionProgress {
  phase: 'pilot' | 'full';
  startedAt: string;
  lastUpdatedAt: string;
  totalCases: number;
  processedCases: number;
  failedCases: number;
  argumentsExtracted: number;
  currentBatch: string;
  currentOffset: number;
  completedBatches: string[];
  failedCaseIds: string[];
  stats: {
    avgArgumentsPerCase: number;
    avgProcessingTimeMs: number;
    totalCostUsd: number;
    deduplicationRate: number;
  };
}

export interface ChunkExtractionResult {
  chunkIndex: number;
  totalChunks: number;
  arguments: ExtractedArgument[];
  entities: ExtractedLegalEntity[];
  precedentRelationships: PrecedentRelationship[];
  tokenUsage: TokenUsage;
  processingTimeMs: number;
}

export interface ArgumentDeduplicationResult {
  originalCount: number;
  deduplicatedCount: number;
  mergedCount: number;
  arguments: ExtractedArgument[];
  mergeLog: ArgumentMergeLog[];
}

export interface ArgumentMergeLog {
  targetArgumentId: string;
  mergedArgumentId: string;
  similarityScore: number;
  fieldsUpdated: string[];
}

// Re-export all types for convenience
// Usage: import { ExtractedArgument, ArgumentType, ... } from './ai-types'