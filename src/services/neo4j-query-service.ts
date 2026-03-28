import neo4j, { Driver, Session, QueryResult, Integer } from 'neo4j-driver';
import { Logger } from '../utils/logger';

/**
 * Neo4j Query Service for LexNovus UK Legal Graph Database
 * High-level interface for legal research queries and judge analysis
 * Optimized for 50+ concurrent users with complex legal queries
 */
export class Neo4jQueryService {
  private driver: Driver;
  private logger: Logger;

  constructor(
    uri: string = process.env.NEO4J_URI || 'bolt://localhost:7687',
    username: string = process.env.NEO4J_USERNAME || 'neo4j',
    password: string = process.env.NEO4J_PASSWORD || 'password'
  ) {
    this.logger = new Logger('Neo4jQueryService');
    
    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      maxConnectionLifetime: 3 * 60 * 60 * 1000, // 3 hours
      maxConnectionPoolSize: 25, // Optimized for concurrent access
      connectionAcquisitionTimeout: 10000,
      disableLosslessIntegers: true
    });
  }

  /**
   * Initialize and verify connection
   */
  async initialize(): Promise<void> {
    const session = this.driver.session();
    try {
      await session.run('RETURN 1 as test');
      this.logger.info('✅ Neo4j Query Service connected');
    } catch (error) {
      this.logger.error(`Connection failed: ${error}`);
      throw error;
    } finally {
      await session.close();
    }
  }

  // =============================================================================
  // JUDGE ANALYSIS QUERIES
  // =============================================================================

  /**
   * Get comprehensive judge profile and statistics
   */
  async getJudgeProfile(judgeName: string): Promise<JudgeProfile> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (j:Judge {name: $judgeName})-[d:DECIDED]->(c:Case)
        OPTIONAL MATCH (c)-[:APPEALS_FROM]->(lowerCase:Case)
        OPTIONAL MATCH (upperCase:Case)-[:APPEALS_FROM]->(c)
        
        WITH j, c, lowerCase, upperCase,
             CASE 
               WHEN upperCase IS NULL THEN 'not_appealed'
               WHEN upperCase.outcome.decision CONTAINS 'allowed' THEN 'overturned'
               WHEN upperCase.outcome.decision CONTAINS 'dismissed' THEN 'upheld'
               ELSE 'uncertain'
             END as appealOutcome
        
        RETURN 
          j.name as name,
          j.title as title,
          j.courts as courts,
          j.specialties as specialties,
          count(c) as totalDecisions,
          count(lowerCase) as appealDecisions,
          min(c.judgmentDate) as firstDecision,
          max(c.judgmentDate) as lastDecision,
          collect(DISTINCT c.court) as courtsServed,
          collect(DISTINCT c.legalAreas[0]) as primaryLegalAreas,
          
          size([x IN collect(appealOutcome) WHERE x = 'upheld']) as decisionsUpheld,
          size([x IN collect(appealOutcome) WHERE x = 'overturned']) as decisionsOverturned,
          size([x IN collect(appealOutcome) WHERE x = 'not_appealed']) as notAppealed
      `;
      
      const result = await session.run(query, { judgeName });
      
      if (result.records.length === 0) {
        throw new Error(`Judge not found: ${judgeName}`);
      }
      
      const record = result.records[0];
      return {
        name: record.get('name'),
        title: record.get('title'),
        courts: record.get('courts'),
        specialties: record.get('specialties'),
        statistics: {
          totalDecisions: record.get('totalDecisions').toNumber(),
          appealDecisions: record.get('appealDecisions').toNumber(),
          decisionsUpheld: record.get('decisionsUpheld'),
          decisionsOverturned: record.get('decisionsOverturned'),
          notAppealed: record.get('notAppealed')
        },
        career: {
          firstDecision: record.get('firstDecision'),
          lastDecision: record.get('lastDecision'),
          courtsServed: record.get('courtsServed'),
          primaryLegalAreas: record.get('primaryLegalAreas')
        }
      };
      
    } finally {
      await session.close();
    }
  }

  /**
   * Get top judges by decision volume and influence
   */
  async getTopJudgesByActivity(timeframeYears: number = 5): Promise<JudgeRanking[]> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (j:Judge)-[d:DECIDED]->(c:Case)
        WHERE c.judgmentDate >= date() - duration({years: $timeframeYears})
        
        OPTIONAL MATCH (otherCase:Case)-[cites:CITES_PRECEDENT]->(c)
        
        WITH j, count(c) as recentDecisions, 
             sum(count(cites)) as totalCitations,
             collect(DISTINCT c.court) as courtsActive,
             min(c.judgmentDate) as earliestRecent,
             max(c.judgmentDate) as latestRecent
             
        WHERE recentDecisions >= 3
        
        RETURN 
          j.name as name,
          j.title as title,
          recentDecisions,
          totalCitations,
          size(courtsActive) as numberOfCourts,
          courtsActive,
          round(recentDecisions / toFloat($timeframeYears), 1) as avgDecisionsPerYear,
          round(totalCitations / toFloat(recentDecisions), 2) as avgCitationsPerDecision,
          earliestRecent,
          latestRecent
          
        ORDER BY recentDecisions DESC, totalCitations DESC
        LIMIT 20
      `;
      
      const result = await session.run(query, { timeframeYears });
      
      return result.records.map(record => ({
        name: record.get('name'),
        title: record.get('title'),
        recentDecisions: record.get('recentDecisions').toNumber(),
        totalCitations: record.get('totalCitations').toNumber(),
        numberOfCourts: record.get('numberOfCourts').toNumber(),
        courtsActive: record.get('courtsActive'),
        avgDecisionsPerYear: record.get('avgDecisionsPerYear'),
        avgCitationsPerDecision: record.get('avgCitationsPerDecision'),
        activityPeriod: {
          start: record.get('earliestRecent'),
          end: record.get('latestRecent')
        }
      }));
      
    } finally {
      await session.close();
    }
  }

  /**
   * Analyze judge specialization patterns
   */
  async getJudgeSpecialization(judgeName: string): Promise<Specialization[]> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (j:Judge {name: $judgeName})-[d:DECIDED]->(c:Case)
        UNWIND c.legalAreas as legalArea
        WITH j, legalArea, count(*) as caseCount
        WHERE legalArea IS NOT NULL
        
        WITH j, legalArea, caseCount,
             sum(caseCount) OVER () as totalCases
        
        RETURN 
          legalArea,
          caseCount,
          round(caseCount * 100.0 / totalCases, 2) as specializationPercentage
        ORDER BY caseCount DESC
        LIMIT 10
      `;
      
      const result = await session.run(query, { judgeName });
      
      return result.records.map(record => ({
        legalArea: record.get('legalArea'),
        caseCount: record.get('caseCount').toNumber(),
        specializationPercentage: record.get('specializationPercentage')
      }));
      
    } finally {
      await session.close();
    }
  }

  // =============================================================================
  // PRECEDENT NETWORK ANALYSIS
  // =============================================================================

  /**
   * Find most influential precedent cases
   */
  async getInfluentialPrecedents(minCitations: number = 5): Promise<InfluentialCase[]> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (precedent:Case)<-[cites:CITES_PRECEDENT]-(citing:Case)
        WITH precedent, count(cites) as citationCount,
             collect(DISTINCT citing.court) as citingCourts,
             collect(DISTINCT citing.legalAreas[0]) as legalAreas,
             min(citing.judgmentDate) as firstCitation,
             max(citing.judgmentDate) as lastCitation
             
        WHERE citationCount >= $minCitations
        
        WITH precedent, citationCount, citingCourts, legalAreas, firstCitation, lastCitation,
             duration.between(precedent.judgmentDate, lastCitation).years as precedentLifespan
        
        RETURN 
          precedent.neutralCitation as citation,
          precedent.caseName as caseName,
          precedent.judgmentDate as judgmentDate,
          precedent.court as court,
          precedent.legalAreas[0] as primaryArea,
          citationCount,
          size(citingCourts) as courtDiversity,
          citingCourts,
          precedentLifespan,
          round((citationCount * 0.4 + 
                 size(citingCourts) * 0.3 + 
                 size(legalAreas) * 0.2 + 
                 precedentLifespan * 0.1), 2) as influenceScore
                 
        ORDER BY influenceScore DESC
        LIMIT 25
      `;
      
      const result = await session.run(query, { minCitations });
      
      return result.records.map(record => ({
        citation: record.get('citation'),
        caseName: record.get('caseName'),
        judgmentDate: record.get('judgmentDate'),
        court: record.get('court'),
        primaryArea: record.get('primaryArea'),
        citationCount: record.get('citationCount').toNumber(),
        courtDiversity: record.get('courtDiversity').toNumber(),
        citingCourts: record.get('citingCourts'),
        precedentLifespan: record.get('precedentLifespan').toNumber(),
        influenceScore: record.get('influenceScore')
      }));
      
    } finally {
      await session.close();
    }
  }

  /**
   * Find related cases through citation patterns
   */
  async findRelatedCases(caseCitation: string, maxResults: number = 15): Promise<RelatedCase[]> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (start:Case {neutralCitation: $caseCitation})
        
        // Find cases that cite the same precedents
        MATCH (start)-[:CITES_PRECEDENT]->(sharedPrecedent:Case)<-[:CITES_PRECEDENT]-(related:Case)
        WHERE related <> start
        
        WITH start, related, count(sharedPrecedent) as sharedPrecedents,
             apoc.node.degree(start, 'CITES_PRECEDENT>') as startCitations
        
        WHERE sharedPrecedents > 0 AND startCitations > 0
        
        RETURN 
          related.neutralCitation as citation,
          related.caseName as caseName,
          related.judgmentDate as judgmentDate,
          related.court as court,
          related.legalAreas[0] as primaryArea,
          sharedPrecedents,
          round(sharedPrecedents / toFloat(startCitations), 3) as similarityScore,
          abs(duration.between(start.judgmentDate, related.judgmentDate).years) as yearsDifference
          
        ORDER BY similarityScore DESC, yearsDifference ASC
        LIMIT $maxResults
      `;
      
      const result = await session.run(query, { 
        caseCitation, 
        maxResults: neo4j.int(maxResults) 
      });
      
      return result.records.map(record => ({
        citation: record.get('citation'),
        caseName: record.get('caseName'),
        judgmentDate: record.get('judgmentDate'),
        court: record.get('court'),
        primaryArea: record.get('primaryArea'),
        sharedPrecedents: record.get('sharedPrecedents').toNumber(),
        similarityScore: record.get('similarityScore'),
        yearsDifference: record.get('yearsDifference').toNumber()
      }));
      
    } finally {
      await session.close();
    }
  }

  /**
   * Analyze precedent evolution in a legal area
   */
  async getPrecedentEvolution(legalArea: string): Promise<PrecedentEvolution[]> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (early:Case)-[:CITES_PRECEDENT*1..3]->(foundation:Case)
        WHERE toLower($legalArea) IN [area IN early.legalAreas | toLower(area)]
          AND toLower($legalArea) IN [area IN foundation.legalAreas | toLower(area)]
          AND early.judgmentDate > foundation.judgmentDate
          
        WITH foundation, 
             count(DISTINCT early) as evolutionCount,
             max(early.judgmentDate) as latestEvolution,
             duration.between(foundation.judgmentDate, max(early.judgmentDate)).years as doctrineLifespan
             
        WHERE evolutionCount >= 3 AND doctrineLifespan >= 1
        
        RETURN 
          foundation.neutralCitation as foundationalCase,
          foundation.caseName as caseName,
          foundation.judgmentDate as establishedDate,
          foundation.court as court,
          evolutionCount,
          latestEvolution,
          doctrineLifespan,
          round(evolutionCount / toFloat(doctrineLifespan), 2) as evolutionVelocity
          
        ORDER BY evolutionVelocity DESC, doctrineLifespan DESC
        LIMIT 20
      `;
      
      const result = await session.run(query, { legalArea });
      
      return result.records.map(record => ({
        foundationalCase: record.get('foundationalCase'),
        caseName: record.get('caseName'),
        establishedDate: record.get('establishedDate'),
        court: record.get('court'),
        evolutionCount: record.get('evolutionCount').toNumber(),
        latestEvolution: record.get('latestEvolution'),
        doctrineLifespan: record.get('doctrineLifespan').toNumber(),
        evolutionVelocity: record.get('evolutionVelocity')
      }));
      
    } finally {
      await session.close();
    }
  }

  // =============================================================================
  // SEMANTIC SEARCH
  // =============================================================================

  /**
   * Find semantically similar cases using vector embeddings
   */
  async findSimilarCases(caseCitation: string, maxResults: number = 10): Promise<SimilarCase[]> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (query:Case {neutralCitation: $caseCitation})
        WHERE query.embedding IS NOT NULL
        
        CALL db.index.vector.queryNodes('case_embedding_idx', $maxResults, query.embedding) 
        YIELD node as similar, score
        WHERE similar <> query
        
        RETURN 
          similar.neutralCitation as citation,
          similar.caseName as caseName,
          similar.judgmentDate as judgmentDate,
          similar.court as court,
          similar.legalAreas[0] as primaryArea,
          round(score, 4) as semanticSimilarity
          
        ORDER BY semanticSimilarity DESC
      `;
      
      const result = await session.run(query, { 
        caseCitation, 
        maxResults: neo4j.int(maxResults) 
      });
      
      return result.records.map(record => ({
        citation: record.get('citation'),
        caseName: record.get('caseName'),
        judgmentDate: record.get('judgmentDate'),
        court: record.get('court'),
        primaryArea: record.get('primaryArea'),
        semanticSimilarity: record.get('semanticSimilarity')
      }));
      
    } catch (error) {
      this.logger.warn(`Semantic search failed (vector index may not be ready): ${error instanceof Error ? error.message : String(error)}`);
      return [];
    } finally {
      await session.close();
    }
  }

  // =============================================================================
  // FULL-TEXT SEARCH
  // =============================================================================

  /**
   * Search cases using full-text search
   */
  async searchCases(searchQuery: string, maxResults: number = 20): Promise<CaseSearchResult[]> {
    const session = this.driver.session();
    
    try {
      const query = `
        CALL db.index.fulltext.queryNodes('case_fulltext_idx', $searchQuery) 
        YIELD node as case, score
        
        RETURN 
          case.neutralCitation as citation,
          case.caseName as caseName,
          case.judgmentDate as judgmentDate,
          case.court as court,
          case.legalAreas as legalAreas,
          case.summary as summary,
          round(score, 4) as relevanceScore
          
        ORDER BY relevanceScore DESC
        LIMIT $maxResults
      `;
      
      const result = await session.run(query, { 
        searchQuery, 
        maxResults: neo4j.int(maxResults) 
      });
      
      return result.records.map(record => ({
        citation: record.get('citation'),
        caseName: record.get('caseName'),
        judgmentDate: record.get('judgmentDate'),
        court: record.get('court'),
        legalAreas: record.get('legalAreas'),
        summary: record.get('summary'),
        relevanceScore: record.get('relevanceScore')
      }));
      
    } finally {
      await session.close();
    }
  }

  // =============================================================================
  // UTILITY METHODS
  // =============================================================================

  /**
   * Get database statistics
   */
  async getDatabaseStats(): Promise<DatabaseStats> {
    const session = this.driver.session();
    
    try {
      const query = `
        MATCH (c:Case) 
        OPTIONAL MATCH (j:Judge)
        OPTIONAL MATCH (court:Court)
        OPTIONAL MATCH ()-[r:CITES_PRECEDENT]-()
        OPTIONAL MATCH ()-[d:DECIDED]-()
        
        RETURN 
          count(DISTINCT c) as totalCases,
          count(DISTINCT j) as totalJudges,
          count(DISTINCT court) as totalCourts,
          count(DISTINCT r) as precedentRelationships,
          count(DISTINCT d) as decisionRelationships
      `;
      
      const result = await session.run(query);
      const record = result.records[0];
      
      return {
        totalCases: record.get('totalCases').toNumber(),
        totalJudges: record.get('totalJudges').toNumber(),
        totalCourts: record.get('totalCourts').toNumber(),
        precedentRelationships: record.get('precedentRelationships').toNumber(),
        decisionRelationships: record.get('decisionRelationships').toNumber()
      };
      
    } finally {
      await session.close();
    }
  }

  /**
   * Execute custom Cypher query (for advanced users)
   */
  async executeCustomQuery(cypherQuery: string, parameters: any = {}): Promise<any[]> {
    const session = this.driver.session();
    
    try {
      const result = await session.run(cypherQuery, parameters);
      return result.records.map(record => record.toObject());
    } finally {
      await session.close();
    }
  }

  /**
   * Close connection
   */
  async close(): Promise<void> {
    await this.driver.close();
    this.logger.info('Neo4j Query Service closed');
  }
}

// === INTERFACES ===

export interface JudgeProfile {
  name: string;
  title: string;
  courts: string[];
  specialties: string[];
  statistics: {
    totalDecisions: number;
    appealDecisions: number;
    decisionsUpheld: number;
    decisionsOverturned: number;
    notAppealed: number;
  };
  career: {
    firstDecision: any;
    lastDecision: any;
    courtsServed: string[];
    primaryLegalAreas: string[];
  };
}

export interface JudgeRanking {
  name: string;
  title: string;
  recentDecisions: number;
  totalCitations: number;
  numberOfCourts: number;
  courtsActive: string[];
  avgDecisionsPerYear: number;
  avgCitationsPerDecision: number;
  activityPeriod: {
    start: any;
    end: any;
  };
}

export interface Specialization {
  legalArea: string;
  caseCount: number;
  specializationPercentage: number;
}

export interface InfluentialCase {
  citation: string;
  caseName: string;
  judgmentDate: any;
  court: string;
  primaryArea: string;
  citationCount: number;
  courtDiversity: number;
  citingCourts: string[];
  precedentLifespan: number;
  influenceScore: number;
}

export interface RelatedCase {
  citation: string;
  caseName: string;
  judgmentDate: any;
  court: string;
  primaryArea: string;
  sharedPrecedents: number;
  similarityScore: number;
  yearsDifference: number;
}

export interface PrecedentEvolution {
  foundationalCase: string;
  caseName: string;
  establishedDate: any;
  court: string;
  evolutionCount: number;
  latestEvolution: any;
  doctrineLifespan: number;
  evolutionVelocity: number;
}

export interface SimilarCase {
  citation: string;
  caseName: string;
  judgmentDate: any;
  court: string;
  primaryArea: string;
  semanticSimilarity: number;
}

export interface CaseSearchResult {
  citation: string;
  caseName: string;
  judgmentDate: any;
  court: string;
  legalAreas: string[];
  summary: string;
  relevanceScore: number;
}

export interface DatabaseStats {
  totalCases: number;
  totalJudges: number;
  totalCourts: number;
  precedentRelationships: number;
  decisionRelationships: number;
}

// Export service instance
export const neo4jQueryService = new Neo4jQueryService();