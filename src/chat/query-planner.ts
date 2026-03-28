/**
 * Query Planner for LexNovus UK Legal Chatbot
 * Uses LLM to analyze user questions and determine search strategy
 */

import OpenAI from 'openai';
import {
  QueryPlan,
  QueryType,
  ExtractedEntities,
  QueryFilters,
  SearchStrategy,
} from './chat-types';

export interface QueryPlannerConfig {
  apiKey: string;
  model: string;
  baseUrl?: string;
  temperature?: number;
  maxRetries?: number;
}

export class QueryPlanner {
  private client: OpenAI;
  private model: string;
  private temperature: number;
  private maxRetries: number;

  constructor(config?: Partial<QueryPlannerConfig>) {
    const apiKey = config?.apiKey || process.env.OPENAI_API_KEY || '';
    const baseUrl = config?.baseUrl || process.env.GROQ_BASE_URL;

    this.client = new OpenAI({
      apiKey,
      baseURL: baseUrl,
    });

    this.model = config?.model || process.env.OPENAI_MODEL || 'gpt-4o';
    this.temperature = config?.temperature ?? 0.1;
    this.maxRetries = config?.maxRetries ?? 2;
  }

  /**
   * Analyze a user question and generate a query plan
   */
  async analyze(question: string): Promise<QueryPlan> {
    const systemPrompt = this.buildSystemPrompt();
    const userPrompt = this.buildUserPrompt(question);

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.client.chat.completions.create({
          model: this.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: this.temperature,
          response_format: { type: 'json_object' },
        });

        const content = response.choices[0]?.message?.content;
        if (!content) {
          throw new Error('Empty response from LLM');
        }

        const parsed = JSON.parse(content);
        return this.validateAndNormalize(parsed, question);
      } catch (error) {
        lastError = error as Error;
        if (attempt < this.maxRetries) {
          await this.delay(1000 * (attempt + 1));
        }
      }
    }

    // Fallback to rule-based parsing if LLM fails
    console.warn('LLM query planning failed, using fallback:', lastError?.message);
    return this.fallbackAnalysis(question);
  }

  private buildSystemPrompt(): string {
    return `You are a UK legal query analyzer for a case law database containing 655,000+ arguments and 189,000+ cases.

Your task is to analyze user questions about UK law and extract structured information for database queries.

Extract the following from each question:

1. query_type: One of:
   - "doctrine_search" - Questions about legal doctrines (e.g., Wednesbury unreasonableness, proportionality)
   - "statute_search" - Questions about statutes or Acts (e.g., Consumer Rights Act, Human Rights Act)
   - "case_lookup" - Looking for specific cases by citation or name
   - "judge_analysis" - Questions about how specific judges rule
   - "statistics_query" - Questions about success rates, trends, frequencies
   - "precedent_search" - Questions about case citations and precedent relationships
   - "topic_search" - Questions about legal topics, categories, or areas of law (e.g., "what topics are covered", "criminal law cases", "family law")
   - "general_search" - General legal research questions

2. entities: Extract relevant entities:
   - doctrines: Legal doctrines mentioned (e.g., "Wednesbury unreasonableness", "proportionality test", "legitimate expectation")
   - statutes: Legislation mentioned (e.g., "Human Rights Act 1998", "Section 14 Consumer Rights Act 2015")
   - judges: Judge names mentioned (e.g., "Lord Justice Lewison", "Lady Hale")
   - citations: Case citations (e.g., "[2020] EWCA Civ 1772", "[2015] UKSC 36")
   - keywords: Important legal terms and concepts not covered above
   - courts: Court names if mentioned (UKSC, EWCA, EWHC)
   - legalAreas: Areas of law (contract, tort, criminal, administrative, family)
   - topics: Legal topic categories (e.g., "Criminal Law", "Family Law", "Immigration & Asylum", "Employment Law", "Contract Law", "Tort & Negligence", "Administrative & Public Law", "Property & Land Law", "Commercial Law", "Intellectual Property", "Tax Law", "Personal Injury", "Constitutional Law", "Environmental Law", "Healthcare & Medical")

3. filters: Query filters:
   - court: Specific court to filter by
   - yearFrom: Start year for date range
   - yearTo: End year for date range
   - outcome: Filter by argument outcome (accepted, rejected)
   - legalArea: Filter by area of law

Respond in JSON format only. Example:
{
  "query_type": "doctrine_search",
  "entities": {
    "doctrines": ["Wednesbury unreasonableness"],
    "statutes": [],
    "judges": [],
    "citations": [],
    "keywords": ["judicial review", "public law"],
    "courts": ["EWCA"],
    "legalAreas": ["administrative"]
  },
  "filters": {
    "court": "EWCA",
    "yearFrom": 2020,
    "yearTo": null,
    "outcome": null,
    "legalArea": "administrative"
  },
  "confidence": 0.9
}`;
  }

  private buildUserPrompt(question: string): string {
    return `Analyze this UK legal question and extract query parameters:

"${question}"

Respond with JSON only.`;
  }

  private validateAndNormalize(parsed: any, originalQuestion: string): QueryPlan {
    // Validate query type
    const validQueryTypes: QueryType[] = [
      'doctrine_search',
      'statute_search',
      'case_lookup',
      'judge_analysis',
      'statistics_query',
      'precedent_search',
      'topic_search',
      'general_search',
    ];

    const queryType: QueryType = validQueryTypes.includes(parsed.query_type)
      ? parsed.query_type
      : 'general_search';

    // Normalize entities
    const entities: ExtractedEntities = {
      doctrines: this.normalizeArray(parsed.entities?.doctrines),
      statutes: this.normalizeArray(parsed.entities?.statutes),
      judges: this.normalizeArray(parsed.entities?.judges),
      citations: this.normalizeArray(parsed.entities?.citations),
      keywords: this.normalizeArray(parsed.entities?.keywords),
      courts: this.normalizeArray(parsed.entities?.courts),
      legalAreas: this.normalizeArray(parsed.entities?.legalAreas),
      topics: this.normalizeArray(parsed.entities?.topics),
    };

    // If no keywords were extracted, extract from the question
    if (entities.keywords.length === 0 && entities.doctrines.length === 0) {
      entities.keywords = this.extractKeywordsFromQuestion(originalQuestion);
    }

    // Normalize filters
    const filters: QueryFilters = {
      court: parsed.filters?.court || undefined,
      yearFrom: this.normalizeYear(parsed.filters?.yearFrom),
      yearTo: this.normalizeYear(parsed.filters?.yearTo),
      outcome: parsed.filters?.outcome || undefined,
      legalArea: parsed.filters?.legalArea || undefined,
      limit: 20,
    };

    // Determine search strategy
    const searchStrategy = this.determineSearchStrategy(queryType, entities);

    return {
      queryType,
      entities,
      filters,
      searchStrategy,
      confidence: parsed.confidence || 0.7,
    };
  }

  private normalizeArray(arr: any): string[] {
    if (!arr) return [];
    if (!Array.isArray(arr)) return [String(arr)];
    return arr.map((item) => String(item).trim()).filter((item) => item.length > 0);
  }

  private normalizeYear(year: any): number | undefined {
    if (!year) return undefined;
    const num = parseInt(String(year), 10);
    if (isNaN(num) || num < 1900 || num > 2100) return undefined;
    return num;
  }

  private determineSearchStrategy(
    queryType: QueryType,
    entities: ExtractedEntities
  ): SearchStrategy {
    if (entities.citations.length > 0) {
      return 'citation_network';
    }
    if (entities.judges.length > 0) {
      return 'judge_pattern';
    }
    if (entities.doctrines.length > 0) {
      return 'doctrine_lookup';
    }
    if (entities.statutes.length > 0) {
      return 'statute_reference';
    }
    if (entities.topics && entities.topics.length > 0) {
      return 'topic_lookup';
    }
    if (queryType === 'topic_search') {
      return 'topic_lookup';
    }
    if (queryType === 'statistics_query') {
      return 'combined';
    }
    return 'keyword_search';
  }

  private extractKeywordsFromQuestion(question: string): string[] {
    // Remove common words and extract meaningful terms
    const stopWords = new Set([
      'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
      'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
      'should', 'may', 'might', 'must', 'shall', 'can', 'need', 'dare',
      'ought', 'used', 'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by',
      'from', 'as', 'into', 'through', 'during', 'before', 'after', 'above',
      'below', 'between', 'under', 'again', 'further', 'then', 'once',
      'here', 'there', 'when', 'where', 'why', 'how', 'all', 'each', 'few',
      'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only',
      'own', 'same', 'so', 'than', 'too', 'very', 'just', 'and', 'but',
      'if', 'or', 'because', 'until', 'while', 'about', 'what', 'which',
      'who', 'whom', 'this', 'that', 'these', 'those', 'am', 'i', 'me',
      'my', 'myself', 'we', 'our', 'ours', 'ourselves', 'you', 'your',
      'yours', 'yourself', 'yourselves', 'he', 'him', 'his', 'himself',
      'she', 'her', 'hers', 'herself', 'it', 'its', 'itself', 'they',
      'them', 'their', 'theirs', 'themselves', 'find', 'show', 'tell',
      'cases', 'case', 'argument', 'arguments', 'court', 'law', 'legal',
      'typically', 'usually', 'often', 'rate', 'success', 'successful',
    ]);

    const words = question
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 2 && !stopWords.has(word));

    // Return unique keywords
    return Array.from(new Set(words));
  }

  /**
   * Fallback rule-based analysis when LLM fails
   */
  private fallbackAnalysis(question: string): QueryPlan {
    const lowerQ = question.toLowerCase();
    let queryType: QueryType = 'general_search';
    const entities: ExtractedEntities = {
      doctrines: [],
      statutes: [],
      judges: [],
      citations: [],
      keywords: [],
      courts: [],
      legalAreas: [],
      topics: [],
    };

    // Detect topic queries
    const topicQueryPatterns = [
      'what topics', 'which topics', 'what categories', 'what areas',
      'list topics', 'list categories', 'types of cases', 'kinds of cases',
      'what types', 'what kinds', 'categories of', 'areas of law'
    ];
    if (topicQueryPatterns.some(p => lowerQ.includes(p))) {
      queryType = 'topic_search';
    }

    // Detect specific topic mentions
    const topicPatterns: Record<string, string> = {
      'criminal': 'Criminal Law',
      'family': 'Family Law',
      'immigration': 'Immigration & Asylum',
      'asylum': 'Immigration & Asylum',
      'employment': 'Employment Law',
      'contract': 'Contract Law',
      'negligence': 'Tort & Negligence',
      'tort': 'Tort & Negligence',
      'administrative': 'Administrative & Public Law',
      'public law': 'Administrative & Public Law',
      'judicial review': 'Administrative & Public Law',
      'property': 'Property & Land Law',
      'land law': 'Property & Land Law',
      'landlord': 'Property & Land Law',
      'tenant': 'Property & Land Law',
      'commercial': 'Commercial Law',
      'company': 'Commercial Law',
      'corporate': 'Commercial Law',
      'intellectual property': 'Intellectual Property',
      'patent': 'Intellectual Property',
      'trademark': 'Intellectual Property',
      'copyright': 'Intellectual Property',
      'tax': 'Tax Law',
      'personal injury': 'Personal Injury',
      'constitutional': 'Constitutional Law',
      'environmental': 'Environmental Law',
      'medical': 'Healthcare & Medical',
      'healthcare': 'Healthcare & Medical',
      'nhs': 'Healthcare & Medical',
    };

    for (const [pattern, topic] of Object.entries(topicPatterns)) {
      if (lowerQ.includes(pattern) && !entities.topics!.includes(topic)) {
        entities.topics!.push(topic);
        if (queryType === 'general_search') {
          queryType = 'topic_search';
        }
      }
    }

    // Detect query type from patterns
    if (lowerQ.includes('success rate') || lowerQ.includes('how often') ||
        lowerQ.includes('percentage') || lowerQ.includes('statistics')) {
      queryType = 'statistics_query';
    } else if (lowerQ.includes('judge') || lowerQ.includes('justice') ||
               lowerQ.includes('lord') || lowerQ.includes('lady')) {
      queryType = 'judge_analysis';
    }

    // Extract case citations
    const citationPattern = /\[\d{4}\]\s*[A-Z]+\s*(?:Civ|Crim|Ch|Admin|Fam|QB|KB)?\s*\d+/gi;
    const citations = question.match(citationPattern);
    if (citations) {
      entities.citations = citations;
      queryType = 'case_lookup';
    }

    // Extract common doctrines
    const doctrinePatterns = [
      'wednesbury',
      'proportionality',
      'legitimate expectation',
      'reasonableness',
      'natural justice',
      'procedural fairness',
      'ultra vires',
      'judicial review',
    ];
    for (const doctrine of doctrinePatterns) {
      if (lowerQ.includes(doctrine)) {
        entities.doctrines.push(doctrine);
        queryType = 'doctrine_search';
      }
    }

    // Extract statute references
    const statutePattern = /(?:section\s+\d+\s+)?(?:of\s+the\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+Act\s+\d{4})/gi;
    const statutes = question.match(statutePattern);
    if (statutes) {
      entities.statutes = statutes;
      queryType = 'statute_search';
    }

    // Extract judge names
    const judgePattern = /(?:Lord\s+Justice|Lady\s+Justice|Mr\s+Justice|Mrs\s+Justice|Lord|Lady)\s+([A-Z][a-z]+)/gi;
    const judges = question.match(judgePattern);
    if (judges) {
      entities.judges = judges;
      queryType = 'judge_analysis';
    }

    // Extract courts
    if (!entities.courts) entities.courts = [];
    if (lowerQ.includes('supreme court') || lowerQ.includes('uksc')) {
      entities.courts.push('UKSC');
    }
    if (lowerQ.includes('court of appeal') || lowerQ.includes('ewca')) {
      entities.courts.push('EWCA');
    }
    if (lowerQ.includes('high court') || lowerQ.includes('ewhc')) {
      entities.courts.push('EWHC');
    }

    // Extract keywords as fallback
    entities.keywords = this.extractKeywordsFromQuestion(question);

    return {
      queryType,
      entities,
      filters: { limit: 20 },
      searchStrategy: this.determineSearchStrategy(queryType, entities),
      confidence: 0.5,
    };
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

export default QueryPlanner;
