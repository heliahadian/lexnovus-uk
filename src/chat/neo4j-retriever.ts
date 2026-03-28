/**
 * Neo4j Retriever for LexNovus UK Legal Chatbot
 * Handles database queries for legal research
 */

import neo4j, { Driver, Session } from 'neo4j-driver';
import {
  CaseReference,
  ArgumentReference,
  RetrievalResult,
  QueryPlan,
  QueryStatistics,
  RetrieverConfig,
  DoctrineStats,
  JudgeStats,
} from './chat-types';

export class Neo4jRetriever {
  private driver: Driver;
  private config: RetrieverConfig;

  constructor(config?: Partial<RetrieverConfig>) {
    const uri = process.env.NEO4J_URI || 'bolt://localhost:7687';
    const username = process.env.NEO4J_USERNAME || 'neo4j';
    const password = process.env.NEO4J_PASSWORD || '';

    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      maxConnectionLifetime: 3 * 60 * 60 * 1000,
      maxConnectionPoolSize: 25,
      connectionAcquisitionTimeout: 10000,
      disableLosslessIntegers: true,
    });

    this.config = {
      maxCases: config?.maxCases ?? 10,
      maxArguments: config?.maxArguments ?? 20,
      minRelevanceScore: config?.minRelevanceScore ?? 0.3,
      includeRelatedCases: config?.includeRelatedCases ?? true,
      timeout: config?.timeout ?? 30000,
    };
  }

  async initialize(): Promise<void> {
    const session = this.driver.session();
    try {
      await session.run('RETURN 1 as test');
      console.log('Neo4j Retriever connected successfully');
    } finally {
      await session.close();
    }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }

  /**
   * Main search method - dispatches to appropriate search based on query plan
   */
  async search(queryPlan: QueryPlan): Promise<RetrievalResult> {
    const session = this.driver.session();
    try {
      switch (queryPlan.queryType) {
        case 'doctrine_search':
          return await this.searchByDoctrine(session, queryPlan);
        case 'statute_search':
          return await this.searchByStatute(session, queryPlan);
        case 'case_lookup':
          return await this.searchByCitation(session, queryPlan);
        case 'judge_analysis':
          return await this.searchByJudge(session, queryPlan);
        case 'statistics_query':
          return await this.searchForStatistics(session, queryPlan);
        case 'precedent_search':
          return await this.searchPrecedents(session, queryPlan);
        case 'topic_search':
          return await this.searchByTopic(session, queryPlan);
        case 'general_search':
        default:
          return await this.searchByKeywords(session, queryPlan);
      }
    } finally {
      await session.close();
    }
  }

  /**
   * Keyword search on arguments and cases
   */
  async searchByKeywords(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    let keywords = queryPlan.entities.keywords;
    if (keywords.length === 0) {
      return this.emptyResult([]);
    }

    // Split multi-word keywords into individual words for better matching
    const expandedKeywords: string[] = [];
    for (const keyword of keywords) {
      // Add the original phrase
      expandedKeywords.push(keyword);
      // Also add individual words (min 3 chars)
      const words = keyword.split(/\s+/).filter(w => w.length >= 3);
      expandedKeywords.push(...words);
    }
    // Deduplicate
    keywords = Array.from(new Set(expandedKeywords));

    const limit = Math.floor(queryPlan.filters.limit || this.config.maxArguments);

    const query = `
      MATCH (a:Argument)-[:IN_CASE]->(c:Case)
      WHERE any(keyword IN $keywords WHERE
        toLower(a.summary) CONTAINS toLower(keyword) OR
        toLower(coalesce(a.specificArgument, '')) CONTAINS toLower(keyword) OR
        toLower(coalesce(a.keyQuote, '')) CONTAINS toLower(keyword) OR
        toLower(coalesce(c.caseName, '')) CONTAINS toLower(keyword)
      )
      ${this.buildFilters(queryPlan.filters, 'c')}
      WITH a, c,
           size([k IN $keywords WHERE toLower(a.summary) CONTAINS toLower(k)]) as matchScore
      ORDER BY matchScore DESC, a.confidence DESC
      LIMIT $limit
      RETURN
        a.id as argumentId,
        a.type as argType,
        a.party as party,
        a.summary as summary,
        a.outcome as outcome,
        a.specificArgument as doctrine,
        a.confidence as confidence,
        a.paragraphRef as paragraphRef,
        c.id as caseId,
        c.neutralCitation as citation,
        c.caseName as caseName,
        c.court as court,
        c.judgmentDate as judgmentDate
    `;

    const result = await session.run(query, { keywords, limit: neo4j.int(limit) });

    const cases: CaseReference[] = [];
    const arguments_: ArgumentReference[] = [];
    const seenCases = new Set<string>();

    for (const record of result.records) {
      const caseId = record.get('caseId');
      if (!seenCases.has(caseId)) {
        seenCases.add(caseId);
        cases.push({
          caseId,
          neutralCitation: record.get('citation'),
          caseName: record.get('caseName'),
          court: record.get('court'),
          year: this.extractYear(record.get('judgmentDate')),
        });
      }

      arguments_.push({
        argumentId: record.get('argumentId'),
        caseId,
        type: record.get('argType'),
        party: record.get('party'),
        summary: record.get('summary'),
        outcome: record.get('outcome'),
        doctrine: record.get('doctrine'),
        confidence: record.get('confidence') || 0.5,
        paragraphRef: record.get('paragraphRef'),
      });
    }

    return {
      cases,
      arguments: arguments_,
      totalMatches: arguments_.length,
      searchTermsUsed: keywords,
    };
  }

  /**
   * Search by legal doctrine (e.g., "Wednesbury unreasonableness")
   */
  async searchByDoctrine(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    let doctrines = queryPlan.entities.doctrines;
    if (doctrines.length === 0) {
      return this.searchByKeywords(session, queryPlan);
    }

    // Expand multi-word doctrines into individual significant words
    const expandedDoctrines: string[] = [];
    for (const doctrine of doctrines) {
      expandedDoctrines.push(doctrine);
      const words = doctrine.split(/\s+/).filter(w => w.length >= 4);
      expandedDoctrines.push(...words);
    }
    doctrines = Array.from(new Set(expandedDoctrines));

    const limit = Math.floor(queryPlan.filters.limit || this.config.maxArguments);

    const query = `
      MATCH (a:Argument)-[:IN_CASE]->(c:Case)
      WHERE any(doctrine IN $doctrines WHERE
        toLower(a.summary) CONTAINS toLower(doctrine) OR
        toLower(coalesce(a.specificArgument, '')) CONTAINS toLower(doctrine) OR
        toLower(coalesce(a.keyQuote, '')) CONTAINS toLower(doctrine)
      )
      ${this.buildFilters(queryPlan.filters, 'c')}
      WITH a, c
      ORDER BY a.confidence DESC, c.judgmentDate DESC
      LIMIT $limit
      RETURN
        a.id as argumentId,
        a.type as argType,
        a.party as party,
        a.summary as summary,
        a.outcome as outcome,
        a.specificArgument as doctrine,
        a.confidence as confidence,
        a.paragraphRef as paragraphRef,
        c.id as caseId,
        c.neutralCitation as citation,
        c.caseName as caseName,
        c.court as court,
        c.judgmentDate as judgmentDate
    `;

    const result = await session.run(query, { doctrines, limit: neo4j.int(limit) });
    return this.processArgumentResults(result, doctrines);
  }

  /**
   * Search by statute reference
   */
  async searchByStatute(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    const statutes = queryPlan.entities.statutes;
    if (statutes.length === 0) {
      return this.searchByKeywords(session, queryPlan);
    }

    const limit = Math.floor(queryPlan.filters.limit || this.config.maxArguments);

    const query = `
      MATCH (a:Argument)-[:IN_CASE]->(c:Case)
      WHERE any(statute IN $statutes WHERE
        toLower(a.summary) CONTAINS toLower(statute) OR
        toLower(coalesce(a.specificArgument, '')) CONTAINS toLower(statute) OR
        toLower(coalesce(c.caseName, '')) CONTAINS toLower(statute)
      )
      ${this.buildFilters(queryPlan.filters, 'c')}
      WITH a, c
      ORDER BY a.confidence DESC, c.judgmentDate DESC
      LIMIT $limit
      RETURN
        a.id as argumentId,
        a.type as argType,
        a.party as party,
        a.summary as summary,
        a.outcome as outcome,
        a.specificArgument as doctrine,
        a.confidence as confidence,
        a.paragraphRef as paragraphRef,
        c.id as caseId,
        c.neutralCitation as citation,
        c.caseName as caseName,
        c.court as court,
        c.judgmentDate as judgmentDate
    `;

    const result = await session.run(query, { statutes, limit: neo4j.int(limit) });
    return this.processArgumentResults(result, statutes);
  }

  /**
   * Search by case citation (e.g., "[2020] EWCA Civ 1772")
   */
  async searchByCitation(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    const citations = queryPlan.entities.citations;
    if (citations.length === 0) {
      return this.searchByKeywords(session, queryPlan);
    }

    const query = `
      MATCH (c:Case)
      WHERE any(citation IN $citations WHERE
        c.neutralCitation = citation OR
        toLower(c.caseName) CONTAINS toLower(citation)
      )
      OPTIONAL MATCH (a:Argument)-[:IN_CASE]->(c)
      RETURN
        c.id as caseId,
        c.neutralCitation as citation,
        c.caseName as caseName,
        c.court as court,
        c.judgmentDate as judgmentDate,
        c.summary as caseSummary,
        collect({
          argumentId: a.id,
          argType: a.type,
          party: a.party,
          summary: a.summary,
          outcome: a.outcome,
          doctrine: a.specificArgument,
          confidence: a.confidence,
          paragraphRef: a.paragraphRef
        }) as arguments
    `;

    const result = await session.run(query, { citations });

    const cases: CaseReference[] = [];
    const arguments_: ArgumentReference[] = [];

    for (const record of result.records) {
      const caseId = record.get('caseId');
      cases.push({
        caseId,
        neutralCitation: record.get('citation'),
        caseName: record.get('caseName'),
        court: record.get('court'),
        year: this.extractYear(record.get('judgmentDate')),
        summary: record.get('caseSummary'),
      });

      const args = record.get('arguments') as any[];
      for (const arg of args) {
        if (arg.argumentId) {
          arguments_.push({
            argumentId: arg.argumentId,
            caseId,
            type: arg.argType,
            party: arg.party,
            summary: arg.summary,
            outcome: arg.outcome,
            doctrine: arg.doctrine,
            confidence: arg.confidence || 0.5,
            paragraphRef: arg.paragraphRef,
          });
        }
      }
    }

    return {
      cases,
      arguments: arguments_,
      totalMatches: cases.length,
      searchTermsUsed: citations,
    };
  }

  /**
   * Search by judge name for judicial analysis
   */
  async searchByJudge(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    const judges = queryPlan.entities.judges;
    if (judges.length === 0) {
      return this.searchByKeywords(session, queryPlan);
    }

    const limit = Math.floor(queryPlan.filters.limit || this.config.maxCases);

    // First, get cases decided by the judge
    const caseQuery = `
      MATCH (j:Judge)-[:DECIDED]->(c:Case)
      WHERE any(judgeName IN $judges WHERE
        toLower(j.name) CONTAINS toLower(judgeName)
      )
      ${this.buildFilters(queryPlan.filters, 'c')}
      WITH c
      ORDER BY c.judgmentDate DESC
      LIMIT $limit
      OPTIONAL MATCH (a:Argument)-[:IN_CASE]->(c)
      RETURN
        c.id as caseId,
        c.neutralCitation as citation,
        c.caseName as caseName,
        c.court as court,
        c.judgmentDate as judgmentDate,
        collect({
          argumentId: a.id,
          argType: a.type,
          party: a.party,
          summary: a.summary,
          outcome: a.outcome,
          doctrine: a.doctrine,
          confidence: a.confidence
        }) as arguments
    `;

    const result = await session.run(caseQuery, { judges, limit: neo4j.int(limit) });

    const cases: CaseReference[] = [];
    const arguments_: ArgumentReference[] = [];

    for (const record of result.records) {
      const caseId = record.get('caseId');
      cases.push({
        caseId,
        neutralCitation: record.get('citation'),
        caseName: record.get('caseName'),
        court: record.get('court'),
        year: this.extractYear(record.get('judgmentDate')),
      });

      const args = record.get('arguments') as any[];
      for (const arg of args) {
        if (arg.argumentId) {
          arguments_.push({
            argumentId: arg.argumentId,
            caseId,
            type: arg.argType,
            party: arg.party,
            summary: arg.summary,
            outcome: arg.outcome,
            doctrine: arg.doctrine,
            confidence: arg.confidence || 0.5,
          });
        }
      }
    }

    // Get judge statistics
    const statsQuery = `
      MATCH (j:Judge)-[:DECIDED]->(c:Case)
      WHERE any(judgeName IN $judges WHERE
        toLower(j.name) CONTAINS toLower(judgeName)
      )
      OPTIONAL MATCH (a:Argument)-[:IN_CASE]->(c)
      WITH j, c, a
      RETURN
        j.name as judgeName,
        count(DISTINCT c) as totalCases,
        collect(DISTINCT c.court) as courts,
        count(a) as totalArguments,
        sum(CASE WHEN a.outcome = 'accepted' THEN 1 ELSE 0 END) as acceptedArgs,
        sum(CASE WHEN a.outcome = 'rejected' THEN 1 ELSE 0 END) as rejectedArgs
    `;

    const statsResult = await session.run(statsQuery, { judges });
    let statistics: QueryStatistics | undefined;

    if (statsResult.records.length > 0) {
      const statsRecord = statsResult.records[0];
      const totalArgs = statsRecord.get('totalArguments') || 0;
      const acceptedArgs = statsRecord.get('acceptedArgs') || 0;
      statistics = {
        totalCases: statsRecord.get('totalCases'),
        totalArguments: totalArgs,
        successRate: totalArgs > 0 ? acceptedArgs / totalArgs : 0,
        courtBreakdown: {},
      };
    }

    return {
      cases,
      arguments: arguments_,
      statistics,
      totalMatches: cases.length,
      searchTermsUsed: judges,
    };
  }

  /**
   * Search for statistics (success rates, trends, etc.)
   */
  async searchForStatistics(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    const doctrines = queryPlan.entities.doctrines;
    const keywords = queryPlan.entities.keywords;

    // Get doctrine statistics if mentioned
    if (doctrines.length > 0) {
      return await this.getDoctrineStatistics(session, doctrines[0], queryPlan);
    }

    // Otherwise do a general statistics query
    const filters = this.buildFilters(queryPlan.filters, 'c');
    const statsQuery = `
      MATCH (a:Argument)-[:IN_CASE]->(c:Case)
      ${filters ? 'WHERE true ' + filters : ''}
      WITH a, c
      RETURN
        count(DISTINCT c) as totalCases,
        count(a) as totalArguments,
        sum(CASE WHEN a.outcome = 'accepted' THEN 1 ELSE 0 END) as accepted,
        sum(CASE WHEN a.outcome = 'rejected' THEN 1 ELSE 0 END) as rejected,
        collect(DISTINCT c.court) as courts
    `;

    const result = await session.run(statsQuery, {});

    if (result.records.length > 0) {
      const record = result.records[0];
      const total = record.get('totalArguments') || 1;
      const accepted = record.get('accepted') || 0;

      return {
        cases: [],
        arguments: [],
        statistics: {
          totalCases: record.get('totalCases'),
          totalArguments: total,
          successRate: accepted / total,
          courtBreakdown: {},
        },
        totalMatches: record.get('totalCases'),
        searchTermsUsed: keywords,
      };
    }

    return this.emptyResult(keywords);
  }

  /**
   * Search for precedent relationships
   */
  async searchPrecedents(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    const citations = queryPlan.entities.citations;
    const keywords = queryPlan.entities.keywords;

    if (citations.length === 0) {
      return this.searchByKeywords(session, queryPlan);
    }

    const query = `
      MATCH (c1:Case)-[r:CITES_PRECEDENT]->(c2:Case)
      WHERE c1.neutralCitation IN $citations OR c2.neutralCitation IN $citations
      RETURN
        c1.id as citingCaseId,
        c1.neutralCitation as citingCitation,
        c1.caseName as citingCaseName,
        c1.court as citingCourt,
        c1.judgmentDate as citingDate,
        c2.id as citedCaseId,
        c2.neutralCitation as citedCitation,
        c2.caseName as citedCaseName,
        c2.court as citedCourt,
        c2.judgmentDate as citedDate,
        r.type as relationshipType,
        r.strength as strength
      LIMIT 50
    `;

    const result = await session.run(query, { citations });

    const cases: CaseReference[] = [];
    const seenCases = new Set<string>();

    for (const record of result.records) {
      const citingId = record.get('citingCaseId');
      const citedId = record.get('citedCaseId');

      if (!seenCases.has(citingId)) {
        seenCases.add(citingId);
        cases.push({
          caseId: citingId,
          neutralCitation: record.get('citingCitation'),
          caseName: record.get('citingCaseName'),
          court: record.get('citingCourt'),
          year: this.extractYear(record.get('citingDate')),
        });
      }

      if (!seenCases.has(citedId)) {
        seenCases.add(citedId);
        cases.push({
          caseId: citedId,
          neutralCitation: record.get('citedCitation'),
          caseName: record.get('citedCaseName'),
          court: record.get('citedCourt'),
          year: this.extractYear(record.get('citedDate')),
        });
      }
    }

    return {
      cases,
      arguments: [],
      totalMatches: cases.length,
      searchTermsUsed: citations,
    };
  }

  /**
   * Search by legal topic/category
   */
  async searchByTopic(
    session: Session,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    const topics = queryPlan.entities.topics || [];
    const keywords = queryPlan.entities.keywords || [];

    // Check if this is a "list all topics" query
    const isListQuery = keywords.some(k =>
      ['topics', 'categories', 'areas', 'list', 'what', 'which', 'types'].includes(k.toLowerCase())
    );

    if (isListQuery && topics.length === 0) {
      // Return topic statistics
      return await this.getTopicStatistics(session);
    }

    // Find matching topics from keywords if no explicit topics
    let searchTopics = topics;
    if (searchTopics.length === 0) {
      searchTopics = this.matchTopicsFromKeywords(keywords);
    }

    if (searchTopics.length === 0) {
      // Fall back to keyword search
      return this.searchByKeywords(session, queryPlan);
    }

    const limit = Math.floor(queryPlan.filters.limit || this.config.maxCases);

    // Search for cases with matching topics
    const query = `
      MATCH (c:Case)
      WHERE any(topic IN $topics WHERE
        toLower(coalesce(c.primaryTopic, '')) CONTAINS toLower(topic) OR
        toLower(coalesce(c.secondaryTopic, '')) CONTAINS toLower(topic)
      )
      ${this.buildFilters(queryPlan.filters, 'c')}
      WITH c
      ORDER BY c.judgmentDate DESC
      LIMIT $limit
      OPTIONAL MATCH (a:Argument)-[:IN_CASE]->(c)
      RETURN
        c.id as caseId,
        c.neutralCitation as citation,
        c.caseName as caseName,
        c.court as court,
        c.judgmentDate as judgmentDate,
        c.primaryTopic as topic,
        collect({
          argumentId: a.id,
          argType: a.type,
          party: a.party,
          summary: a.summary,
          outcome: a.outcome,
          doctrine: a.specificArgument,
          confidence: a.confidence
        })[0..5] as arguments
    `;

    const result = await session.run(query, { topics: searchTopics, limit: neo4j.int(limit) });

    const cases: CaseReference[] = [];
    const arguments_: ArgumentReference[] = [];

    for (const record of result.records) {
      const caseId = record.get('caseId');
      cases.push({
        caseId,
        neutralCitation: record.get('citation'),
        caseName: record.get('caseName'),
        court: record.get('court'),
        year: this.extractYear(record.get('judgmentDate')),
        summary: `Topic: ${record.get('topic')}`,
      });

      const args = record.get('arguments') as any[];
      for (const arg of args) {
        if (arg.argumentId) {
          arguments_.push({
            argumentId: arg.argumentId,
            caseId,
            type: arg.argType,
            party: arg.party,
            summary: arg.summary,
            outcome: arg.outcome,
            doctrine: arg.doctrine,
            confidence: arg.confidence || 0.5,
          });
        }
      }
    }

    // Get topic statistics
    const statsQuery = `
      MATCH (c:Case)
      WHERE any(topic IN $topics WHERE
        toLower(coalesce(c.primaryTopic, '')) CONTAINS toLower(topic)
      )
      OPTIONAL MATCH (a:Argument)-[:IN_CASE]->(c)
      WITH c.primaryTopic as topic, c, a
      RETURN
        topic,
        count(DISTINCT c) as totalCases,
        count(a) as totalArguments,
        sum(CASE WHEN a.outcome = 'accepted' THEN 1 ELSE 0 END) as accepted,
        collect(DISTINCT c.court)[0..5] as courts
    `;

    const statsResult = await session.run(statsQuery, { topics: searchTopics });
    let statistics: QueryStatistics | undefined;

    if (statsResult.records.length > 0) {
      const statsRecord = statsResult.records[0];
      const totalArgs = statsRecord.get('totalArguments') || 0;
      const accepted = statsRecord.get('accepted') || 0;
      statistics = {
        totalCases: statsRecord.get('totalCases'),
        totalArguments: totalArgs,
        successRate: totalArgs > 0 ? accepted / totalArgs : 0,
        courtBreakdown: {},
      };
    }

    return {
      cases,
      arguments: arguments_,
      statistics,
      totalMatches: cases.length,
      searchTermsUsed: searchTopics,
    };
  }

  /**
   * Get statistics for all topics
   */
  async getTopicStatistics(session: Session): Promise<RetrievalResult> {
    const query = `
      MATCH (c:Case)
      WHERE c.primaryTopic IS NOT NULL
      WITH c.primaryTopic as topic, count(*) as caseCount
      ORDER BY caseCount DESC
      RETURN topic, caseCount
    `;

    const result = await session.run(query);

    // Build a formatted response with topic statistics
    const topicStats: Array<{ topic: string; count: number }> = [];
    let totalCategorized = 0;

    for (const record of result.records) {
      const topic = record.get('topic');
      const count = record.get('caseCount').toNumber ? record.get('caseCount').toNumber() : record.get('caseCount');
      topicStats.push({ topic, count });
      totalCategorized += count;
    }

    // Get total case count
    const totalResult = await session.run('MATCH (c:Case) RETURN count(c) as total');
    const totalCases = totalResult.records[0]?.get('total').toNumber ?
      totalResult.records[0].get('total').toNumber() : totalResult.records[0]?.get('total');

    return {
      cases: [],
      arguments: [],
      statistics: {
        totalCases: totalCategorized,
        totalArguments: topicStats.length,
        courtBreakdown: Object.fromEntries(topicStats.map(t => [t.topic, t.count])),
      },
      totalMatches: topicStats.length,
      searchTermsUsed: ['topics', 'categories'],
    };
  }

  /**
   * Match topics from keywords
   */
  private matchTopicsFromKeywords(keywords: string[]): string[] {
    const topicMap: Record<string, string[]> = {
      'Criminal Law': ['criminal', 'crime', 'murder', 'theft', 'assault', 'robbery', 'fraud', 'sentence', 'prison'],
      'Family Law': ['family', 'child', 'children', 'custody', 'divorce', 'marriage', 'adoption', 'parental'],
      'Immigration & Asylum': ['immigration', 'asylum', 'refugee', 'deportation', 'visa', 'border'],
      'Employment Law': ['employment', 'employee', 'employer', 'dismissal', 'redundancy', 'workplace'],
      'Contract Law': ['contract', 'breach', 'agreement', 'performance', 'terms'],
      'Tort & Negligence': ['negligence', 'tort', 'injury', 'damages', 'liability', 'duty of care'],
      'Administrative & Public Law': ['judicial review', 'public law', 'administrative', 'government', 'council'],
      'Property & Land Law': ['property', 'land', 'lease', 'landlord', 'tenant', 'mortgage', 'estate'],
      'Commercial Law': ['commercial', 'company', 'corporate', 'insolvency', 'bankruptcy', 'business'],
      'Intellectual Property': ['patent', 'trademark', 'copyright', 'intellectual property', 'design'],
      'Tax Law': ['tax', 'taxation', 'hmrc', 'vat', 'revenue'],
      'Personal Injury': ['personal injury', 'accident', 'compensation', 'injury claim'],
      'Constitutional Law': ['constitutional', 'parliament', 'sovereignty'],
      'Environmental Law': ['environmental', 'pollution', 'planning', 'conservation'],
      'Healthcare & Medical': ['medical', 'nhs', 'hospital', 'healthcare', 'patient', 'clinical'],
    };

    const matchedTopics: string[] = [];
    const lowerKeywords = keywords.map(k => k.toLowerCase());

    for (const [topic, patterns] of Object.entries(topicMap)) {
      for (const pattern of patterns) {
        if (lowerKeywords.some(k => k.includes(pattern) || pattern.includes(k))) {
          if (!matchedTopics.includes(topic)) {
            matchedTopics.push(topic);
          }
          break;
        }
      }
    }

    return matchedTopics;
  }

  /**
   * Get detailed statistics for a specific doctrine
   */
  async getDoctrineStatistics(
    session: Session,
    doctrine: string,
    queryPlan: QueryPlan
  ): Promise<RetrievalResult> {
    // First get overall statistics
    const filters = this.buildFilters(queryPlan.filters, 'c');
    const statsQuery = `
      MATCH (a:Argument)-[:IN_CASE]->(c:Case)
      WHERE toLower(a.summary) CONTAINS toLower($doctrine)
         OR toLower(coalesce(a.specificArgument, '')) CONTAINS toLower($doctrine)
         OR toLower(coalesce(a.keyQuote, '')) CONTAINS toLower($doctrine)
      ${filters ? 'AND ' + filters.replace('AND ', '') : ''}
      RETURN
        count(DISTINCT c) as totalCases,
        count(a) as totalArguments,
        sum(CASE WHEN a.outcome = 'accepted' THEN 1 ELSE 0 END) as accepted,
        sum(CASE WHEN a.outcome = 'rejected' THEN 1 ELSE 0 END) as rejected,
        sum(CASE WHEN a.outcome = 'partially_accepted' THEN 1 ELSE 0 END) as partial
    `;

    const result = await session.run(statsQuery, { doctrine });

    let totalCases = 0;
    let totalArgs = 0;
    let totalAccepted = 0;
    const courtBreakdown: Record<string, number> = {};

    if (result.records.length > 0) {
      const record = result.records[0];
      totalCases = this.toNumber(record.get('totalCases'));
      totalArgs = this.toNumber(record.get('totalArguments'));
      totalAccepted = this.toNumber(record.get('accepted'));
    }

    // Also get sample arguments
    const sampleQuery = `
      MATCH (a:Argument)-[:IN_CASE]->(c:Case)
      WHERE toLower(a.summary) CONTAINS toLower($doctrine)
         OR toLower(coalesce(a.specificArgument, '')) CONTAINS toLower($doctrine)
      ${this.buildFilters(queryPlan.filters, 'c')}
      RETURN
        a.id as argumentId,
        a.type as argType,
        a.party as party,
        a.summary as summary,
        a.outcome as outcome,
        a.specificArgument as doctrine,
        a.confidence as confidence,
        a.paragraphRef as paragraphRef,
        c.id as caseId,
        c.neutralCitation as citation,
        c.caseName as caseName,
        c.court as court,
        c.judgmentDate as judgmentDate
      ORDER BY c.judgmentDate DESC
      LIMIT 10
    `;

    const sampleResult = await session.run(sampleQuery, { doctrine });
    const resultData = this.processArgumentResults(sampleResult, [doctrine]);

    return {
      ...resultData,
      statistics: {
        totalCases,
        totalArguments: totalArgs,
        successRate: totalArgs > 0 ? totalAccepted / totalArgs : 0,
        courtBreakdown,
      },
    };
  }

  /**
   * Get argument details by ID
   */
  async getArgumentDetails(argumentId: string): Promise<ArgumentReference | null> {
    const session = this.driver.session();
    try {
      const query = `
        MATCH (a:Argument {id: $argumentId})-[:IN_CASE]->(c:Case)
        RETURN
          a.id as argumentId,
          a.type as argType,
          a.party as party,
          a.text as text,
          a.summary as summary,
          a.outcome as outcome,
          a.specificArgument as doctrine,
            a.confidence as confidence,
          a.paragraphRef as paragraphRef,
          c.id as caseId,
          c.neutralCitation as citation,
          c.caseName as caseName,
          c.court as court
      `;

      const result = await session.run(query, { argumentId });

      if (result.records.length === 0) {
        return null;
      }

      const record = result.records[0];
      return {
        argumentId: record.get('argumentId'),
        caseId: record.get('caseId'),
        type: record.get('argType'),
        party: record.get('party'),
        summary: record.get('summary'),
        outcome: record.get('outcome'),
        doctrine: record.get('doctrine'),
        confidence: record.get('confidence') || 0.5,
        paragraphRef: record.get('paragraphRef'),
      };
    } finally {
      await session.close();
    }
  }

  /**
   * Find similar arguments to a given argument
   */
  async getSimilarArguments(argumentId: string, limit: number = 5): Promise<ArgumentReference[]> {
    const session = this.driver.session();
    try {
      // First get the source argument
      const sourceQuery = `
        MATCH (a:Argument {id: $argumentId})
        RETURN a.doctrine as doctrine, a.type as type, a.summary as summary
      `;
      const sourceResult = await session.run(sourceQuery, { argumentId });

      if (sourceResult.records.length === 0) {
        return [];
      }

      const source = sourceResult.records[0];
      const doctrine = source.get('doctrine');
      const type = source.get('type');

      // Find similar arguments
      const query = `
        MATCH (a:Argument)-[:IN_CASE]->(c:Case)
        WHERE a.id <> $argumentId
          AND (a.doctrine = $doctrine OR a.type = $type)
        RETURN
          a.id as argumentId,
          a.type as argType,
          a.party as party,
          a.summary as summary,
          a.outcome as outcome,
          a.specificArgument as doctrine,
          a.confidence as confidence,
          c.id as caseId,
          c.neutralCitation as citation
        ORDER BY
          CASE WHEN a.doctrine = $doctrine THEN 1 ELSE 2 END,
          a.confidence DESC
        LIMIT $limit
      `;

      const result = await session.run(query, { argumentId, doctrine, type, limit: neo4j.int(limit) });

      return result.records.map((record) => ({
        argumentId: record.get('argumentId'),
        caseId: record.get('caseId'),
        type: record.get('argType'),
        party: record.get('party'),
        summary: record.get('summary'),
        outcome: record.get('outcome'),
        doctrine: record.get('doctrine'),
        confidence: record.get('confidence') || 0.5,
      }));
    } finally {
      await session.close();
    }
  }

  // =============================================================================
  // HELPER METHODS
  // =============================================================================

  // Map court abbreviations to full database names
  private readonly courtNameMap: Record<string, string[]> = {
    'UKSC': ['Supreme Court'],
    'EWCA': ['Court of Appeal (Civil)', 'Court of Appeal (Criminal)'],
    'EWCA Civ': ['Court of Appeal (Civil)'],
    'EWCA Crim': ['Court of Appeal (Criminal)'],
    'EWHC': ['High Court (King\'s Bench)', 'High Court (Administrative)', 'High Court (Chancery)', 'High Court (Family)'],
    'EWHC Admin': ['High Court (Administrative)'],
    'EWHC Ch': ['High Court (Chancery)'],
    'EWHC Fam': ['High Court (Family)'],
    'EWHC QB': ['High Court (King\'s Bench)'],
    'EWHC KB': ['High Court (King\'s Bench)'],
  };

  private mapCourtName(court: string): string[] {
    // Check if it's an abbreviation
    const upperCourt = court.toUpperCase();
    for (const [abbr, fullNames] of Object.entries(this.courtNameMap)) {
      if (upperCourt === abbr.toUpperCase() || court === abbr) {
        return fullNames;
      }
    }
    // Return as-is if not found (might be a full name already)
    return [court];
  }

  private buildFilters(filters: QueryPlan['filters'], caseAlias: string): string {
    const conditions: string[] = [];

    if (filters.court) {
      const courtNames = this.mapCourtName(filters.court);
      if (courtNames.length === 1) {
        conditions.push(`${caseAlias}.court = '${courtNames[0]}'`);
      } else {
        conditions.push(`${caseAlias}.court IN [${courtNames.map(c => `'${c}'`).join(', ')}]`);
      }
    }

    if (filters.yearFrom) {
      conditions.push(`year(${caseAlias}.judgmentDate) >= ${filters.yearFrom}`);
    }

    if (filters.yearTo) {
      conditions.push(`year(${caseAlias}.judgmentDate) <= ${filters.yearTo}`);
    }

    // Note: legalAreas field doesn't exist in current schema, so we skip this filter
    // if (filters.legalArea) {
    //   conditions.push(`'${filters.legalArea}' IN ${caseAlias}.legalAreas`);
    // }

    return conditions.length > 0 ? 'AND ' + conditions.join(' AND ') : '';
  }

  private processArgumentResults(
    result: any,
    searchTerms: string[]
  ): RetrievalResult {
    const cases: CaseReference[] = [];
    const arguments_: ArgumentReference[] = [];
    const seenCases = new Set<string>();

    for (const record of result.records) {
      const caseId = record.get('caseId');
      if (!seenCases.has(caseId)) {
        seenCases.add(caseId);
        cases.push({
          caseId,
          neutralCitation: record.get('citation'),
          caseName: record.get('caseName'),
          court: record.get('court'),
          year: this.extractYear(record.get('judgmentDate')),
        });
      }

      arguments_.push({
        argumentId: record.get('argumentId'),
        caseId,
        type: record.get('argType'),
        party: record.get('party'),
        summary: record.get('summary'),
        outcome: record.get('outcome'),
        doctrine: record.get('doctrine'),
        confidence: record.get('confidence') || 0.5,
        paragraphRef: record.get('paragraphRef'),
      });
    }

    return {
      cases,
      arguments: arguments_,
      totalMatches: arguments_.length,
      searchTermsUsed: searchTerms,
    };
  }

  private extractYear(dateValue: any): number {
    if (!dateValue) return 0;
    if (typeof dateValue === 'string') {
      const match = dateValue.match(/(\d{4})/);
      return match ? parseInt(match[1], 10) : 0;
    }
    if (dateValue.year) {
      return typeof dateValue.year === 'number'
        ? dateValue.year
        : dateValue.year.toNumber();
    }
    return 0;
  }

  private toNumber(value: any): number {
    if (!value) return 0;
    if (typeof value === 'number') return value;
    if (value.toNumber) return value.toNumber();
    if (value.low !== undefined) return value.low;
    return parseInt(String(value), 10) || 0;
  }

  private emptyResult(searchTerms: string[]): RetrievalResult {
    return {
      cases: [],
      arguments: [],
      totalMatches: 0,
      searchTermsUsed: searchTerms,
    };
  }
}

export default Neo4jRetriever;
