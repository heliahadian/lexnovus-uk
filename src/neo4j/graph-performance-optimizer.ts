import neo4j, { Driver, Session, QueryResult } from 'neo4j-driver';
import { Logger } from '../utils/logger';

/**
 * Graph Performance Optimizer for LexNovus UK Neo4j Database
 * Implements advanced indexing strategies and query optimization
 * Designed for high-performance legal research with 12,000+ cases
 */
export class GraphPerformanceOptimizer {
  private driver: Driver;
  private logger: Logger;

  constructor(driver: Driver) {
    this.driver = driver;
    this.logger = new Logger('GraphPerformanceOptimizer');
  }

  /**
   * Initialize comprehensive indexing strategy for optimal performance
   */
  async initializeOptimizedIndexes(): Promise<IndexingResult> {
    this.logger.info('Initializing comprehensive indexing strategy...');
    
    const session = this.driver.session();
    const result: IndexingResult = {
      createdIndexes: [],
      createdConstraints: [],
      vectorIndexes: [],
      compositeIndexes: [],
      errors: []
    };

    try {
      // 1. Core Entity Constraints
      await this.createCoreConstraints(session, result);
      
      // 2. Performance-Critical Single Property Indexes
      await this.createSinglePropertyIndexes(session, result);
      
      // 3. Composite Indexes for Complex Queries
      await this.createCompositeIndexes(session, result);
      
      // 4. Vector Indexes for Semantic Search
      await this.createVectorIndexes(session, result);
      
      // 5. Full-Text Search Indexes
      await this.createFullTextIndexes(session, result);
      
      // 6. Relationship-Specific Indexes
      await this.createRelationshipIndexes(session, result);
      
      // 7. Configure Query Planner Settings
      await this.optimizeQueryPlanner(session);
      
      this.logger.info(`✅ Indexing complete: ${result.createdIndexes.length} indexes, ${result.createdConstraints.length} constraints`);
      
      return result;
      
    } catch (error) {
      this.logger.error(`Indexing failed: ${error}`);
      throw error;
    } finally {
      await session.close();
    }
  }

  /**
   * Create core entity constraints for data integrity
   */
  private async createCoreConstraints(session: Session, result: IndexingResult): Promise<void> {
    const constraints = [
      // Unique constraints for core entities
      'CREATE CONSTRAINT case_citation_unique IF NOT EXISTS FOR (c:Case) REQUIRE c.neutralCitation IS UNIQUE',
      'CREATE CONSTRAINT judge_name_unique IF NOT EXISTS FOR (j:Judge) REQUIRE j.name IS UNIQUE',
      'CREATE CONSTRAINT court_code_unique IF NOT EXISTS FOR (court:Court) REQUIRE court.code IS UNIQUE',
      'CREATE CONSTRAINT party_id_unique IF NOT EXISTS FOR (p:Party) REQUIRE p.id IS UNIQUE',
      'CREATE CONSTRAINT statute_citation_unique IF NOT EXISTS FOR (s:Statute) REQUIRE s.citation IS UNIQUE',
      'CREATE CONSTRAINT argument_id_unique IF NOT EXISTS FOR (a:Argument) REQUIRE a.id IS UNIQUE',
      'CREATE CONSTRAINT principle_name_unique IF NOT EXISTS FOR (lp:LegalPrinciple) REQUIRE lp.name IS UNIQUE',
      
      // Node existence constraints
      'CREATE CONSTRAINT case_date_exists IF NOT EXISTS FOR (c:Case) REQUIRE c.judgmentDate IS NOT NULL',
      'CREATE CONSTRAINT court_level_exists IF NOT EXISTS FOR (court:Court) REQUIRE court.level IS NOT NULL',
      
      // Property type constraints
      'CREATE CONSTRAINT court_level_range IF NOT EXISTS FOR (court:Court) REQUIRE court.level >= 1 AND court.level <= 5',
      'CREATE CONSTRAINT argument_strength_range IF NOT EXISTS FOR (a:Argument) REQUIRE a.strengthScore >= 0.0 AND a.strengthScore <= 1.0'
    ];

    for (const constraint of constraints) {
      try {
        await session.run(constraint);
        result.createdConstraints.push(constraint.split(' IF NOT EXISTS')[0]);
        this.logger.debug(`Created constraint: ${constraint.split(' ')[2]}`);
      } catch (error) {
        if (!error instanceof Error ? error.message : String(error)?.includes('already exists')) {
          result.errors.push(`Constraint creation failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /**
   * Create single property indexes for frequently accessed fields
   */
  private async createSinglePropertyIndexes(session: Session, result: IndexingResult): Promise<void> {
    const singleIndexes = [
      // Case indexes - critical for legal research
      'CREATE INDEX case_judgment_date_idx IF NOT EXISTS FOR (c:Case) ON (c.judgmentDate)',
      'CREATE INDEX case_court_idx IF NOT EXISTS FOR (c:Case) ON (c.court)',
      'CREATE INDEX case_legal_areas_idx IF NOT EXISTS FOR (c:Case) ON (c.legalAreas)',
      'CREATE INDEX case_processed_idx IF NOT EXISTS FOR (c:Case) ON (c.processed)',
      'CREATE INDEX case_in_neo4j_idx IF NOT EXISTS FOR (c:Case) ON (c.inNeo4j)',
      
      // Judge indexes - for judicial analysis
      'CREATE INDEX judge_courts_idx IF NOT EXISTS FOR (j:Judge) ON (j.courts)',
      'CREATE INDEX judge_specialties_idx IF NOT EXISTS FOR (j:Judge) ON (j.specialties)',
      'CREATE INDEX judge_active_idx IF NOT EXISTS FOR (j:Judge) ON (j.active)',
      'CREATE INDEX judge_appointed_date_idx IF NOT EXISTS FOR (j:Judge) ON (j.appointedDate)',
      
      // Court hierarchy indexes
      'CREATE INDEX court_level_idx IF NOT EXISTS FOR (court:Court) ON (court.level)',
      'CREATE INDEX court_jurisdiction_idx IF NOT EXISTS FOR (court:Court) ON (court.jurisdiction)',
      'CREATE INDEX court_active_idx IF NOT EXISTS FOR (court:Court) ON (court.active)',
      
      // Argument analysis indexes
      'CREATE INDEX argument_type_idx IF NOT EXISTS FOR (a:Argument) ON (a.type)',
      'CREATE INDEX argument_successful_idx IF NOT EXISTS FOR (a:Argument) ON (a.successful)',
      'CREATE INDEX argument_strength_idx IF NOT EXISTS FOR (a:Argument) ON (a.strengthScore)',
      'CREATE INDEX argument_legal_principles_idx IF NOT EXISTS FOR (a:Argument) ON (a.legalPrinciples)',
      
      // Legal entity indexes
      'CREATE INDEX statute_year_idx IF NOT EXISTS FOR (s:Statute) ON (s.year)',
      'CREATE INDEX statute_area_idx IF NOT EXISTS FOR (s:Statute) ON (s.legalArea)',
      'CREATE INDEX party_type_idx IF NOT EXISTS FOR (p:Party) ON (p.type)',
      'CREATE INDEX principle_area_idx IF NOT EXISTS FOR (lp:LegalPrinciple) ON (lp.legalArea)',
      'CREATE INDEX principle_authority_idx IF NOT EXISTS FOR (lp:LegalPrinciple) ON (lp.authorityLevel)'
    ];

    for (const index of singleIndexes) {
      try {
        await session.run(index);
        result.createdIndexes.push(index.split(' IF NOT EXISTS')[0]);
        this.logger.debug(`Created index: ${index.split(' ')[2]}`);
      } catch (error) {
        if (!error instanceof Error ? error.message : String(error)?.includes('already exists')) {
          result.errors.push(`Single index creation failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /**
   * Create composite indexes for complex query patterns
   */
  private async createCompositeIndexes(session: Session, result: IndexingResult): Promise<void> {
    const compositeIndexes = [
      // Critical for judge behavior analysis
      'CREATE INDEX case_court_date_composite_idx IF NOT EXISTS FOR (c:Case) ON (c.court, c.judgmentDate)',
      'CREATE INDEX case_court_area_date_idx IF NOT EXISTS FOR (c:Case) ON (c.court, c.legalAreas, c.judgmentDate)',
      
      // For temporal legal analysis
      'CREATE INDEX case_date_court_composite_idx IF NOT EXISTS FOR (c:Case) ON (c.judgmentDate, c.court)',
      'CREATE INDEX case_area_date_composite_idx IF NOT EXISTS FOR (c:Case) ON (c.legalAreas, c.judgmentDate)',
      
      // Judge performance queries
      'CREATE INDEX judge_court_specialty_idx IF NOT EXISTS FOR (j:Judge) ON (j.courts, j.specialties)',
      'CREATE INDEX judge_active_appointed_idx IF NOT EXISTS FOR (j:Judge) ON (j.active, j.appointedDate)',
      
      // Argument effectiveness analysis
      'CREATE INDEX argument_type_success_idx IF NOT EXISTS FOR (a:Argument) ON (a.type, a.successful)',
      'CREATE INDEX argument_strength_type_idx IF NOT EXISTS FOR (a:Argument) ON (a.strengthScore, a.type)',
      
      // Court hierarchy and jurisdiction
      'CREATE INDEX court_level_jurisdiction_idx IF NOT EXISTS FOR (court:Court) ON (court.level, court.jurisdiction)',
      
      // Statute relevance analysis
      'CREATE INDEX statute_year_area_idx IF NOT EXISTS FOR (s:Statute) ON (s.year, s.legalArea)',
      
      // Party involvement patterns
      'CREATE INDEX party_type_name_idx IF NOT EXISTS FOR (p:Party) ON (p.type, p.name)'
    ];

    for (const index of compositeIndexes) {
      try {
        await session.run(index);
        result.compositeIndexes.push(index.split(' IF NOT EXISTS')[0]);
        this.logger.debug(`Created composite index: ${index.split(' ')[2]}`);
      } catch (error) {
        if (!error instanceof Error ? error.message : String(error)?.includes('already exists')) {
          result.errors.push(`Composite index creation failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /**
   * Create vector indexes for semantic search capabilities
   */
  private async createVectorIndexes(session: Session, result: IndexingResult): Promise<void> {
    const vectorIndexes = [
      // Case semantic similarity (OpenAI embeddings - 1536 dimensions)
      {
        name: 'case_embedding_idx',
        query: `CREATE VECTOR INDEX case_embedding_idx IF NOT EXISTS
                 FOR (c:Case) ON (c.embedding)
                 OPTIONS {indexConfig: {
                   \`vector.dimensions\`: 1536,
                   \`vector.similarity_function\`: 'cosine'
                 }}`
      },
      
      // Argument semantic analysis
      {
        name: 'argument_embedding_idx', 
        query: `CREATE VECTOR INDEX argument_embedding_idx IF NOT EXISTS
                 FOR (a:Argument) ON (a.embedding)
                 OPTIONS {indexConfig: {
                   \`vector.dimensions\`: 1536,
                   \`vector.similarity_function\`: 'cosine'
                 }}`
      },
      
      // Legal principle semantic clustering
      {
        name: 'principle_embedding_idx',
        query: `CREATE VECTOR INDEX principle_embedding_idx IF NOT EXISTS
                 FOR (lp:LegalPrinciple) ON (lp.embedding)
                 OPTIONS {indexConfig: {
                   \`vector.dimensions\`: 1536,
                   \`vector.similarity_function\`: 'cosine'
                 }}`
      }
    ];

    for (const vectorIndex of vectorIndexes) {
      try {
        await session.run(vectorIndex.query);
        result.vectorIndexes.push(vectorIndex.name);
        this.logger.debug(`Created vector index: ${vectorIndex.name}`);
      } catch (error) {
        if (!error instanceof Error ? error.message : String(error)?.includes('already exists')) {
          result.errors.push(`Vector index creation failed for ${vectorIndex.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /**
   * Create full-text search indexes for legal research
   */
  private async createFullTextIndexes(session: Session, result: IndexingResult): Promise<void> {
    const fullTextIndexes = [
      // Comprehensive case text search
      {
        name: 'case_fulltext_idx',
        query: `CREATE FULLTEXT INDEX case_fulltext_idx IF NOT EXISTS
                 FOR (c:Case) ON EACH [c.caseName, c.summary, c.fullText, c.keywords]`
      },
      
      // Judge name and background search
      {
        name: 'judge_fulltext_idx',
        query: `CREATE FULLTEXT INDEX judge_fulltext_idx IF NOT EXISTS
                 FOR (j:Judge) ON EACH [j.name, j.title, j.specialties]`
      },
      
      // Legal argument content search
      {
        name: 'argument_fulltext_idx',
        query: `CREATE FULLTEXT INDEX argument_fulltext_idx IF NOT EXISTS
                 FOR (a:Argument) ON EACH [a.text, a.legalPrinciples, a.reasoning]`
      },
      
      // Statute and legislation search
      {
        name: 'statute_fulltext_idx',
        query: `CREATE FULLTEXT INDEX statute_fulltext_idx IF NOT EXISTS
                 FOR (s:Statute) ON EACH [s.name, s.citation, s.title]`
      },
      
      // Legal principle search
      {
        name: 'principle_fulltext_idx',
        query: `CREATE FULLTEXT INDEX principle_fulltext_idx IF NOT EXISTS
                 FOR (lp:LegalPrinciple) ON EACH [lp.name, lp.description, lp.keywords]`
      }
    ];

    for (const ftIndex of fullTextIndexes) {
      try {
        await session.run(ftIndex.query);
        result.createdIndexes.push(ftIndex.name);
        this.logger.debug(`Created full-text index: ${ftIndex.name}`);
      } catch (error) {
        if (!error instanceof Error ? error.message : String(error)?.includes('already exists')) {
          result.errors.push(`Full-text index creation failed for ${ftIndex.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /**
   * Create relationship-specific indexes for network analysis
   */
  private async createRelationshipIndexes(session: Session, result: IndexingResult): Promise<void> {
    const relationshipIndexes = [
      // Precedent network analysis - critical for legal research
      'CREATE INDEX precedent_strength_idx IF NOT EXISTS FOR ()-[r:CITES_PRECEDENT]-() ON (r.strength)',
      'CREATE INDEX precedent_type_idx IF NOT EXISTS FOR ()-[r:CITES_PRECEDENT]-() ON (r.type)',
      'CREATE INDEX precedent_context_idx IF NOT EXISTS FOR ()-[r:CITES_PRECEDENT]-() ON (r.context)',
      'CREATE INDEX precedent_frequency_idx IF NOT EXISTS FOR ()-[r:CITES_PRECEDENT]-() ON (r.frequency)',
      
      // Judge decision analysis
      'CREATE INDEX judge_decision_date_idx IF NOT EXISTS FOR ()-[r:DECIDED]-() ON (r.date)',
      'CREATE INDEX judge_decision_role_idx IF NOT EXISTS FOR ()-[r:DECIDED]-() ON (r.role)',
      'CREATE INDEX judge_decision_outcome_idx IF NOT EXISTS FOR ()-[r:DECIDED]-() ON (r.outcome)',
      
      // Appeal relationship tracking
      'CREATE INDEX appeal_outcome_idx IF NOT EXISTS FOR ()-[r:APPEALS_FROM]-() ON (r.outcome)',
      'CREATE INDEX appeal_grounds_idx IF NOT EXISTS FOR ()-[r:APPEALS_FROM]-() ON (r.grounds)',
      'CREATE INDEX appeal_date_idx IF NOT EXISTS FOR ()-[r:APPEALS_FROM]-() ON (r.appealDate)',
      
      // Argument relationships
      'CREATE INDEX argument_supports_strength_idx IF NOT EXISTS FOR ()-[r:SUPPORTS]-() ON (r.strength)',
      'CREATE INDEX argument_opposes_context_idx IF NOT EXISTS FOR ()-[r:OPPOSES]-() ON (r.context)',
      
      // Party involvement tracking
      'CREATE INDEX party_role_idx IF NOT EXISTS FOR ()-[r:INVOLVES_PARTY]-() ON (r.role)',
      'CREATE INDEX party_involvement_date_idx IF NOT EXISTS FOR ()-[r:INVOLVES_PARTY]-() ON (r.date)',
      
      // Statute citation tracking
      'CREATE INDEX statute_citation_frequency_idx IF NOT EXISTS FOR ()-[r:CITES_STATUTE]-() ON (r.frequency)',
      'CREATE INDEX statute_citation_context_idx IF NOT EXISTS FOR ()-[r:CITES_STATUTE]-() ON (r.context)'
    ];

    for (const index of relationshipIndexes) {
      try {
        await session.run(index);
        result.createdIndexes.push(index.split(' IF NOT EXISTS')[0]);
        this.logger.debug(`Created relationship index: ${index.split(' ')[2]}`);
      } catch (error) {
        if (!error instanceof Error ? error.message : String(error)?.includes('already exists')) {
          result.errors.push(`Relationship index creation failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /**
   * Optimize query planner settings for legal research workloads
   */
  private async optimizeQueryPlanner(session: Session): Promise<void> {
    const optimizationQueries = [
      // Enable query plan caching
      'CALL dbms.setConfigValue("dbms.query_cache_size", "256m")',
      
      // Optimize for complex traversals
      'CALL dbms.setConfigValue("dbms.cypher.planner", "cost")',
      
      // Set appropriate timeouts for complex legal queries
      'CALL dbms.setConfigValue("dbms.transaction.timeout", "180s")',
      
      // Configure memory for large result sets
      'CALL dbms.setConfigValue("dbms.memory.pagecache.size", "2g")',
      
      // Enable query logging for performance monitoring
      'CALL dbms.setConfigValue("dbms.logs.query.enabled", "true")',
      'CALL dbms.setConfigValue("dbms.logs.query.threshold", "1s")'
    ];

    for (const query of optimizationQueries) {
      try {
        await session.run(query);
        this.logger.debug(`Applied optimization: ${query.split('"')[1]}`);
      } catch (error) {
        // Some settings may require restart or specific privileges
        this.logger.warn(`Optimization setting skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /**
   * Analyze query performance and suggest optimizations
   */
  async analyzeQueryPerformance(cypherQuery: string): Promise<PerformanceAnalysis> {
    const session = this.driver.session();
    
    try {
      // Get query execution plan
      const planResult = await session.run(`EXPLAIN ${cypherQuery}`);
      
      // Execute query with profiling
      const profileResult = await session.run(`PROFILE ${cypherQuery}`);
      
      const analysis: PerformanceAnalysis = {
        query: cypherQuery,
        executionPlan: this.extractExecutionPlan(planResult),
        profileData: this.extractProfileData(profileResult),
        recommendations: []
      };

      // Analyze and generate recommendations
      analysis.recommendations = this.generatePerformanceRecommendations(analysis);
      
      return analysis;
      
    } catch (error) {
      this.logger.error(`Query analysis failed: ${error}`);
      throw error;
    } finally {
      await session.close();
    }
  }

  /**
   * Monitor index usage and effectiveness
   */
  async getIndexStatistics(): Promise<IndexStatistics[]> {
    const session = this.driver.session();
    
    try {
      const result = await session.run(`
        CALL db.indexes() 
        YIELD name, type, entityType, labelsOrTypes, properties, state, populationPercent
        RETURN name, type, entityType, labelsOrTypes, properties, state, populationPercent
        ORDER BY name
      `);
      
      return result.records.map(record => ({
        name: record.get('name'),
        type: record.get('type'),
        entityType: record.get('entityType'),
        labelsOrTypes: record.get('labelsOrTypes'),
        properties: record.get('properties'),
        state: record.get('state'),
        populationPercent: record.get('populationPercent')
      }));
      
    } finally {
      await session.close();
    }
  }

  /**
   * Get database performance metrics
   */
  async getDatabaseMetrics(): Promise<DatabaseMetrics> {
    const session = this.driver.session();
    
    try {
      const nodeCountResult = await session.run('MATCH (n) RETURN count(n) as nodeCount');
      const relCountResult = await session.run('MATCH ()-[r]->() RETURN count(r) as relCount');
      const memoryResult = await session.run('CALL dbms.queryJmx("java.lang:type=Memory") YIELD attributes RETURN attributes.HeapMemoryUsage as heap');
      
      return {
        nodeCount: nodeCountResult.records[0].get('nodeCount').toNumber(),
        relationshipCount: relCountResult.records[0].get('relCount').toNumber(),
        heapMemoryUsage: memoryResult.records[0].get('heap'),
        timestamp: new Date()
      };
      
    } finally {
      await session.close();
    }
  }

  // Helper methods
  private extractExecutionPlan(result: QueryResult): any {
    // Extract and parse execution plan from EXPLAIN result
    return result.summary?.plan || {};
  }

  private extractProfileData(result: QueryResult): any {
    // Extract profiling data from PROFILE result
    return result.summary?.profile || {};
  }

  private generatePerformanceRecommendations(analysis: PerformanceAnalysis): string[] {
    const recommendations: string[] = [];
    
    // Analyze execution plan for common performance issues
    if (analysis.executionPlan?.operatorType === 'NodeByLabelScan') {
      recommendations.push('Consider adding an index on the scanned property to improve performance');
    }
    
    if (analysis.executionPlan?.arguments?.EstimatedRows > 100000) {
      recommendations.push('Query may return large result set - consider adding LIMIT clause');
    }
    
    // Add more sophisticated analysis based on profile data
    if (analysis.profileData?.dbHits > 10000) {
      recommendations.push('High database hits detected - review query optimization');
    }
    
    return recommendations;
  }
}

// === INTERFACES ===

export interface IndexingResult {
  createdIndexes: string[];
  createdConstraints: string[];
  vectorIndexes: string[];
  compositeIndexes: string[];
  errors: string[];
}

export interface PerformanceAnalysis {
  query: string;
  executionPlan: any;
  profileData: any;
  recommendations: string[];
}

export interface IndexStatistics {
  name: string;
  type: string;
  entityType: string;
  labelsOrTypes: string[];
  properties: string[];
  state: string;
  populationPercent: number;
}

export interface DatabaseMetrics {
  nodeCount: number;
  relationshipCount: number;
  heapMemoryUsage: any;
  timestamp: Date;
}