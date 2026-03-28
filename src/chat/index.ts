/**
 * LexNovus UK Legal Chatbot Module
 * Exports all chat service components
 */

// Main service
export { LegalChatService, createChatService } from './chat-service';
export type { ChatServiceOptions } from './chat-service';

// Components
export { Neo4jRetriever } from './neo4j-retriever';
export { QueryPlanner } from './query-planner';
export type { QueryPlannerConfig } from './query-planner';
export { ResponseSynthesizer } from './response-synthesizer';

// Types
export type {
  // Chat types
  ChatMessage,
  ChatContext,
  ChatResponse,

  // Citation types
  Citation,
  CaseReference,
  ArgumentReference,

  // Query planning types
  QueryType,
  QueryPlan,
  ExtractedEntities,
  QueryFilters,
  SearchStrategy,

  // Retrieval types
  RetrievalResult,
  QueryStatistics,

  // Confidence
  ConfidenceLevel,
  ConfidenceScore,

  // Configuration
  ChatServiceConfig,
  RetrieverConfig,
  SynthesizerConfig,

  // Statistics
  DoctrineStats,
  JudgeStats,
  CourtStats,

  // Errors
  ChatErrorCode,
} from './chat-types';

export { ChatServiceError } from './chat-types';
