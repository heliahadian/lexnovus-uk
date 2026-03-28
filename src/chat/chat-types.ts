/**
 * Chat Service Types for LexNovus UK Legal Chatbot
 * Type definitions for conversational legal research interface
 */

// =============================================================================
// CHAT MESSAGE TYPES
// =============================================================================

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
}

export interface ChatContext {
  relevantCases: CaseReference[];
  relevantArguments: ArgumentReference[];
  searchTerms: string[];
  queryPlan?: QueryPlan;
}

export interface ChatResponse {
  answer: string;
  citations: Citation[];
  confidence: ConfidenceLevel;
  queryUsed?: string;
  context?: ChatContext;
  processingTimeMs?: number;
}

// =============================================================================
// CITATION TYPES
// =============================================================================

export interface Citation {
  citation: string;        // e.g., "[2020] EWCA Civ 1772"
  caseName: string;
  relevance: string;
  paragraphRef?: string;   // e.g., "[45]", "[67]-[69]"
  court?: string;
  year?: number;
}

export interface CaseReference {
  caseId: string;
  neutralCitation: string;
  caseName: string;
  court: string;
  year: number;
  summary?: string;
  relevanceScore?: number;
}

export interface ArgumentReference {
  argumentId: string;
  caseId: string;
  type: string;
  party: string;
  summary: string;
  outcome: string;
  doctrine?: string;
  statute?: string;
  confidence: number;
  paragraphRef?: string;
}

// =============================================================================
// QUERY PLANNING TYPES
// =============================================================================

export type QueryType =
  | 'doctrine_search'
  | 'statute_search'
  | 'case_lookup'
  | 'judge_analysis'
  | 'general_search'
  | 'statistics_query'
  | 'precedent_search'
  | 'topic_search';

export interface QueryPlan {
  queryType: QueryType;
  entities: ExtractedEntities;
  filters: QueryFilters;
  searchStrategy: SearchStrategy;
  confidence: number;
}

export interface ExtractedEntities {
  doctrines: string[];
  statutes: string[];
  judges: string[];
  citations: string[];
  keywords: string[];
  parties?: string[];
  courts?: string[];
  legalAreas?: string[];
  topics?: string[];
}

export interface QueryFilters {
  court?: string;
  yearFrom?: number;
  yearTo?: number;
  outcome?: string;
  legalArea?: string;
  party?: string;
  limit?: number;
}

export type SearchStrategy =
  | 'keyword_search'
  | 'doctrine_lookup'
  | 'statute_reference'
  | 'judge_pattern'
  | 'citation_network'
  | 'topic_lookup'
  | 'combined';

// =============================================================================
// RETRIEVAL RESULT TYPES
// =============================================================================

export interface RetrievalResult {
  cases: CaseReference[];
  arguments: ArgumentReference[];
  statistics?: QueryStatistics;
  totalMatches: number;
  searchTermsUsed: string[];
}

export interface QueryStatistics {
  totalCases?: number;
  totalArguments?: number;
  successRate?: number;
  courtBreakdown?: Record<string, number>;
  outcomeBreakdown?: Record<string, number>;
  yearRange?: { min: number; max: number };
}

// =============================================================================
// CONFIDENCE AND SCORING
// =============================================================================

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ConfidenceScore {
  level: ConfidenceLevel;
  score: number;  // 0-1
  factors: string[];
}

// =============================================================================
// SERVICE CONFIGURATION
// =============================================================================

export interface ChatServiceConfig {
  neo4jUri: string;
  neo4jUsername: string;
  neo4jPassword: string;
  llmApiKey: string;
  llmModel: string;
  llmBaseUrl?: string;  // For Groq or other providers
  maxResults: number;
  defaultConfidenceThreshold: number;
  enableCaching?: boolean;
  cacheTimeoutMs?: number;
}

export interface RetrieverConfig {
  maxCases: number;
  maxArguments: number;
  minRelevanceScore: number;
  includeRelatedCases: boolean;
  timeout: number;
}

export interface SynthesizerConfig {
  maxTokens: number;
  temperature: number;
  includeConfidence: boolean;
  citationStyle: 'neutral' | 'full' | 'minimal';
}

// =============================================================================
// ERROR TYPES
// =============================================================================

export class ChatServiceError extends Error {
  constructor(
    message: string,
    public code: ChatErrorCode,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ChatServiceError';
  }
}

export type ChatErrorCode =
  | 'QUERY_PLANNING_FAILED'
  | 'RETRIEVAL_FAILED'
  | 'SYNTHESIS_FAILED'
  | 'NO_RESULTS_FOUND'
  | 'INVALID_QUERY'
  | 'CONNECTION_ERROR'
  | 'TIMEOUT'
  | 'RATE_LIMITED';

// =============================================================================
// STATISTICS AND ANALYTICS
// =============================================================================

export interface DoctrineStats {
  doctrine: string;
  totalCases: number;
  totalArguments: number;
  successRate: number;
  courtBreakdown: Record<string, { total: number; accepted: number }>;
  topJudges: Array<{ judge: string; rulings: number; acceptanceRate: number }>;
  yearTrend: Array<{ year: number; cases: number; successRate: number }>;
}

export interface JudgeStats {
  judgeName: string;
  totalDecisions: number;
  courts: string[];
  acceptanceRate: Record<string, number>;  // doctrine -> rate
  topDoctrines: string[];
  recentCases: CaseReference[];
}

export interface CourtStats {
  court: string;
  totalCases: number;
  totalArguments: number;
  avgArgumentsPerCase: number;
  topDoctrines: string[];
  topJudges: string[];
}

export interface TopicStats {
  topic: string;
  totalCases: number;
  totalArguments: number;
  successRate: number;
  courtBreakdown: Record<string, number>;
  topCourts: string[];
}

export interface TopicListResult {
  topics: Array<{
    name: string;
    caseCount: number;
    description?: string;
  }>;
  totalTopics: number;
}
