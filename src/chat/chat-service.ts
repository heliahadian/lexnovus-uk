/**
 * Legal Chat Service for LexNovus UK
 * Main orchestration service for the legal research chatbot
 */

import { Neo4jRetriever } from './neo4j-retriever';
import { QueryPlanner } from './query-planner';
import { ResponseSynthesizer } from './response-synthesizer';
import {
  ChatMessage,
  ChatResponse,
  ChatServiceConfig,
  ChatServiceError,
  ChatContext,
} from './chat-types';

export interface ChatServiceOptions {
  config?: Partial<ChatServiceConfig>;
  verbose?: boolean;
}

export class LegalChatService {
  private retriever: Neo4jRetriever;
  private planner: QueryPlanner;
  private synthesizer: ResponseSynthesizer;
  private conversationHistory: ChatMessage[] = [];
  private verbose: boolean;
  private initialized: boolean = false;

  constructor(options?: ChatServiceOptions) {
    this.verbose = options?.verbose ?? false;

    // Initialize components
    this.retriever = new Neo4jRetriever({
      maxCases: options?.config?.maxResults ?? 10,
      maxArguments: 20,
      minRelevanceScore: options?.config?.defaultConfidenceThreshold ?? 0.3,
      includeRelatedCases: true,
      timeout: 30000,
    });

    this.planner = new QueryPlanner({
      apiKey: options?.config?.llmApiKey,
      model: options?.config?.llmModel,
      baseUrl: options?.config?.llmBaseUrl,
    });

    this.synthesizer = new ResponseSynthesizer({
      apiKey: options?.config?.llmApiKey,
      baseUrl: options?.config?.llmBaseUrl,
      maxTokens: 1500,
      temperature: 0.3,
      includeConfidence: true,
      citationStyle: 'neutral',
    });
  }

  /**
   * Initialize the chat service and verify connections
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    try {
      await this.retriever.initialize();
      this.initialized = true;
      if (this.verbose) {
        console.log('LegalChatService initialized successfully');
      }
    } catch (error) {
      throw new ChatServiceError(
        'Failed to initialize chat service',
        'CONNECTION_ERROR',
        { originalError: String(error) }
      );
    }
  }

  /**
   * Main chat method - processes a user message and returns a response
   */
  async chat(userMessage: string): Promise<ChatResponse> {
    if (!this.initialized) {
      await this.initialize();
    }

    const startTime = Date.now();

    // Add user message to history
    this.conversationHistory.push({
      role: 'user',
      content: userMessage,
      timestamp: new Date(),
    });

    try {
      // Step 1: Plan the query
      if (this.verbose) {
        console.log('\n1. Planning query...');
      }
      const queryPlan = await this.planner.analyze(userMessage);

      if (this.verbose) {
        console.log(`   Query type: ${queryPlan.queryType}`);
        console.log(`   Strategy: ${queryPlan.searchStrategy}`);
        console.log(`   Confidence: ${queryPlan.confidence}`);
        if (queryPlan.entities.doctrines.length > 0) {
          console.log(`   Doctrines: ${queryPlan.entities.doctrines.join(', ')}`);
        }
        if (queryPlan.entities.judges.length > 0) {
          console.log(`   Judges: ${queryPlan.entities.judges.join(', ')}`);
        }
        if (queryPlan.entities.keywords.length > 0) {
          console.log(`   Keywords: ${queryPlan.entities.keywords.join(', ')}`);
        }
      }

      // Step 2: Retrieve relevant data
      if (this.verbose) {
        console.log('\n2. Retrieving data from Neo4j...');
      }
      const context = await this.retriever.search(queryPlan);

      if (this.verbose) {
        console.log(`   Found ${context.cases.length} cases`);
        console.log(`   Found ${context.arguments.length} arguments`);
        if (context.statistics) {
          console.log(`   Statistics available: yes`);
        }
      }

      // Step 3: Synthesize response
      if (this.verbose) {
        console.log('\n3. Synthesizing response...');
      }
      const response = await this.synthesizer.generate(userMessage, context);

      // Add context and query info to response
      response.queryUsed = `${queryPlan.queryType}: ${queryPlan.searchStrategy}`;
      response.context = {
        relevantCases: context.cases,
        relevantArguments: context.arguments,
        searchTerms: context.searchTermsUsed,
        queryPlan,
      };
      response.processingTimeMs = Date.now() - startTime;

      // Add assistant response to history
      this.conversationHistory.push({
        role: 'assistant',
        content: response.answer,
        timestamp: new Date(),
      });

      if (this.verbose) {
        console.log(`\nCompleted in ${response.processingTimeMs}ms`);
        console.log(`Confidence: ${response.confidence}`);
        console.log(`Citations: ${response.citations.length}`);
      }

      return response;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      if (this.verbose) {
        console.error('\nError during chat:', errorMessage);
      }

      // Return error response
      return {
        answer: `I encountered an error while processing your question: ${errorMessage}\n\nPlease try rephrasing your question or try again later.`,
        citations: [],
        confidence: 'low',
        processingTimeMs: Date.now() - startTime,
      };
    }
  }

  /**
   * Get conversation history
   */
  getHistory(): ChatMessage[] {
    return [...this.conversationHistory];
  }

  /**
   * Clear conversation history
   */
  clearHistory(): void {
    this.conversationHistory = [];
  }

  /**
   * Get a summary of recent conversation context
   */
  getRecentContext(maxMessages: number = 5): string {
    const recent = this.conversationHistory.slice(-maxMessages);
    return recent
      .map((msg) => `${msg.role}: ${msg.content.substring(0, 200)}...`)
      .join('\n');
  }

  /**
   * Close connections and clean up
   */
  async close(): Promise<void> {
    await this.retriever.close();
    this.initialized = false;
  }

  /**
   * Health check
   */
  async healthCheck(): Promise<{ status: string; details: Record<string, any> }> {
    try {
      await this.initialize();
      return {
        status: 'healthy',
        details: {
          neo4j: 'connected',
          initialized: this.initialized,
          historyLength: this.conversationHistory.length,
        },
      };
    } catch (error) {
      return {
        status: 'unhealthy',
        details: {
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }
}

/**
 * Factory function to create and initialize a chat service
 */
export async function createChatService(
  options?: ChatServiceOptions
): Promise<LegalChatService> {
  const service = new LegalChatService(options);
  await service.initialize();
  return service;
}

export default LegalChatService;
