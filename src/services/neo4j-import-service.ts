import neo4j, { Driver, Session, Transaction, Integer } from 'neo4j-driver';
import { Logger } from '../utils/logger';
import { UKCourtDecision, UKJudge } from '../database/entities/uk-case.entity';
import { AppDataSource } from '../database/config';

/**
 * Production-ready Neo4j Import Service for LexNovus UK
 * Handles batch import of 12,000+ UK court cases with full relationship mapping
 * Optimized for high throughput and data integrity
 */
export class Neo4jImportService {
  private driver: Driver;
  private logger: Logger;
  private readonly batchSize: number;
  private readonly maxRetries: number;
  private readonly connectionTimeout: number;

  constructor(
    uri: string = process.env.NEO4J_URI || 'bolt://localhost:7687',
    username: string = process.env.NEO4J_USERNAME || 'neo4j',
    password: string = process.env.NEO4J_PASSWORD || 'password',
    options: ImportServiceOptions = {}
  ) {
    this.logger = new Logger('Neo4jImportService');
    
    // Enterprise-scale configuration from environment
    this.batchSize = parseInt(process.env.NEO4J_IMPORT_BATCH_SIZE || '500');
    this.maxRetries = parseInt(process.env.NEO4J_IMPORT_RETRY_ATTEMPTS || '3');
    this.connectionTimeout = parseInt(process.env.NEO4J_CONNECTION_TIMEOUT || '30000');

    // Initialize Neo4j driver with enterprise-scale optimizations
    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      maxConnectionLifetime: parseInt(process.env.NEO4J_MAX_CONNECTION_LIFETIME || '3600000'),
      maxConnectionPoolSize: parseInt(process.env.NEO4J_MAX_CONNECTION_POOLSIZE || '100'),
      connectionAcquisitionTimeout: parseInt(process.env.NEO4J_CONNECTION_ACQUISITION_TIMEOUT || '60000'),
      disableLosslessIntegers: true,
      logging: {
        level: process.env.NEO4J_ENABLE_QUERY_LOGGING === 'true' ? 'debug' : 'info',
        logger: (level, message) => this.logger.info(`[Neo4j Driver] ${message}`)
      }
    });
    
    this.logger.info(`Initialized with enterprise config - Batch size: ${this.batchSize}, Pool size: ${process.env.NEO4J_MAX_CONNECTION_POOLSIZE || '100'}`);
  }

  /**
   * Initialize schema and verify connection
   */
  async initialize(): Promise<void> {
    this.logger.info('Initializing Neo4j import service...');
    
    const databaseName = process.env.NEO4J_DATABASE || undefined;
    const session = this.driver.session({ database: databaseName });
    
    try {
      // Test connectivity
      await session.run('RETURN 1 as test');
      
      this.logger.info(`✅ Connected to Neo4j database: ${databaseName || 'default'}`);
      
      // Apply schema definitions
      await this.applySchema(session);
      
      this.logger.info('✅ Neo4j import service initialized successfully');
    } catch (error) {
      this.logger.error(`Failed to initialize Neo4j service: ${error}`);
      throw error;
    } finally {
      await session.close();
    }
  }

  /**
   * Import all cases from PostgreSQL to Neo4j with full relationship mapping
   */
  async importAllCases(): Promise<ImportResult> {
    this.logger.info('Starting full case import from PostgreSQL to Neo4j...');
    
    const startTime = Date.now();
    const result: ImportResult = {
      totalCases: 0,
      importedCases: 0,
      totalRelationships: 0,
      importedRelationships: 0,
      errors: [],
      duration: 0,
      batchesProcessed: 0
    };

    try {
      // Get all unprocessed cases from PostgreSQL
      const caseRepo = AppDataSource.getRepository(UKCourtDecision);
      const judgeRepo = AppDataSource.getRepository(UKJudge);
      
      const totalCases = await caseRepo.count({ where: { inNeo4j: false } });
      result.totalCases = totalCases;
      
      this.logger.info(`Found ${totalCases} cases to import`);

      // Import in batches for memory efficiency
      const totalBatches = Math.ceil(totalCases / this.batchSize);
      
      for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
        const offset = batchIndex * this.batchSize;
        
        this.logger.info(`Processing batch ${batchIndex + 1}/${totalBatches} (offset: ${offset})`);
        
        // Get batch of cases
        const cases = await caseRepo.find({
          where: { inNeo4j: false },
          take: this.batchSize,
          skip: offset,
          order: { judgmentDate: 'DESC' }
        });

        if (cases.length === 0) break;

        // Import batch with transaction management
        const batchResult = await this.importCaseBatch(cases);
        
        // Update statistics
        result.importedCases += batchResult.importedCases;
        result.importedRelationships += batchResult.importedRelationships;
        result.errors.push(...batchResult.errors);
        result.batchesProcessed++;

        // Mark cases as imported in PostgreSQL
        await this.markCasesAsImported(cases.map(c => c.id));

        // Progress reporting
        const progress = Math.round((result.importedCases / totalCases) * 100);
        this.logger.info(`Progress: ${result.importedCases}/${totalCases} cases (${progress}%)`);
      }

      // Import judges and build relationships
      await this.importJudgesAndRelationships();

      result.duration = Date.now() - startTime;
      this.logger.info(`✅ Import completed: ${result.importedCases} cases, ${result.importedRelationships} relationships in ${result.duration}ms`);
      
      return result;

    } catch (error) {
      result.errors.push({ message: `Import failed: ${error}`, timestamp: new Date() });
      this.logger.error(`Import failed: ${error}`);
      throw error;
    }
  }

  /**
   * Import a batch of cases with full transaction management
   */
  private async importCaseBatch(cases: UKCourtDecision[]): Promise<BatchImportResult> {
    const session = this.driver.session();
    let transaction: Transaction | null = null;
    
    const result: BatchImportResult = {
      importedCases: 0,
      importedRelationships: 0,
      errors: []
    };

    try {
      transaction = session.beginTransaction();

      // 1. Import Courts (if not exists)
      await this.importCourts(transaction, cases);

      // 2. Import Cases
      for (const caseData of cases) {
        try {
          await this.importSingleCase(transaction, caseData);
          result.importedCases++;
        } catch (error) {
          result.errors.push({
            message: `Failed to import case ${caseData.neutralCitation}: ${error}`,
            timestamp: new Date()
          });
          this.logger.warn(`Failed to import case ${caseData.neutralCitation}: ${error}`);
        }
      }

      // 3. Import Case Relationships (precedents, citations)
      const relationshipCount = await this.importCaseRelationships(transaction, cases);
      result.importedRelationships += relationshipCount;

      // 4. Import Legal Principles and Statutes
      await this.importLegalEntities(transaction, cases);

      // Commit transaction
      await transaction.commit();
      this.logger.info(`✅ Batch imported: ${result.importedCases} cases, ${result.importedRelationships} relationships`);

    } catch (error) {
      if (transaction) {
        await transaction.rollback();
      }
      throw error;
    } finally {
      await session.close();
    }

    return result;
  }

  /**
   * Import individual case with all properties and metadata
   */
  private async importSingleCase(tx: Transaction, caseData: UKCourtDecision): Promise<void> {
    const cypher = `
      MERGE (c:Case {neutralCitation: $neutralCitation})
      ON CREATE SET
        c.id = $id,
        c.caseName = $caseName,
        c.caseNumber = $caseNumber,
        c.judgmentDate = date($judgmentDate),
        c.court = $court,
        c.legalAreas = $legalAreas,
        c.summary = $summary,
        c.fullText = $fullText,
        c.sourceUrl = $sourceUrl,
        c.keywords = $keywords,
        c.outcome = $outcome,
        c.embedding = $embedding,
        c.scrapedAt = datetime($scrapedAt),
        c.processed = $processed,
        c.createdAt = datetime()
      ON MATCH SET
        c.lastUpdated = datetime()
      
      // Connect to Court
      WITH c
      MATCH (court:Court {code: $courtCode})
      MERGE (c)-[:HEARD_IN]->(court)
    `;

    const params = {
      id: caseData.id,
      neutralCitation: caseData.neutralCitation,
      caseName: caseData.caseName,
      caseNumber: caseData.caseNumber || null,
      judgmentDate: caseData.judgmentDate.toISOString().split('T')[0],
      court: caseData.court,
      courtCode: this.extractCourtCode(caseData.court),
      legalAreas: caseData.legalAreas || [],
      summary: caseData.summary || null,
      fullText: caseData.fullText.substring(0, 10000), // Limit for performance
      sourceUrl: caseData.sourceUrl,
      keywords: caseData.keywords || [],
      outcome: caseData.outcome,
      embedding: caseData.embedding || null,
      scrapedAt: caseData.scrapedAt.toISOString(),
      processed: caseData.processed
    };

    await tx.run(cypher, params);

    // Import parties
    if (caseData.parties) {
      await this.importCaseParties(tx, caseData);
    }
  }

  /**
   * Import courts with hierarchy information
   */
  private async importCourts(tx: Transaction, cases: UKCourtDecision[]): Promise<void> {
    const uniqueCourts = [...new Set(cases.map(c => c.court))];
    
    for (const courtName of uniqueCourts) {
      const courtCode = this.extractCourtCode(courtName);
      const courtInfo = this.getCourtMetadata(courtCode);
      
      const cypher = `
        MERGE (c:Court {code: $code})
        ON CREATE SET
          c.name = $name,
          c.fullName = $fullName,
          c.level = $level,
          c.jurisdiction = $jurisdiction,
          c.active = true,
          c.createdAt = datetime()
      `;
      
      await tx.run(cypher, {
        code: courtCode,
        name: courtName,
        fullName: courtInfo.fullName,
        level: courtInfo.level,
        jurisdiction: courtInfo.jurisdiction
      });
    }
  }

  /**
   * Import case relationships - precedents and citations
   */
  private async importCaseRelationships(tx: Transaction, cases: UKCourtDecision[]): Promise<number> {
    let relationshipCount = 0;
    
    for (const caseData of cases) {
      if (caseData.casesCited && caseData.casesCited.length > 0) {
        
        for (const citedCitation of caseData.casesCited) {
          try {
            // Create precedent relationship
            const precedentCypher = `
              MATCH (citing:Case {neutralCitation: $citingCitation})
              MATCH (cited:Case {neutralCitation: $citedCitation})
              MERGE (citing)-[r:CITES_PRECEDENT]->(cited)
              ON CREATE SET
                r.context = $context,
                r.strength = $strength,
                r.type = $type,
                r.createdAt = datetime()
            `;
            
            await tx.run(precedentCypher, {
              citingCitation: caseData.neutralCitation,
              citedCitation: citedCitation,
              context: this.extractCitationContext(caseData.fullText, citedCitation),
              strength: this.calculateCitationStrength(caseData.fullText, citedCitation),
              type: 'precedent'
            });
            
            relationshipCount++;
          } catch (error) {
            // Case might not exist in graph yet - skip for now
            this.logger.debug(`Skipping citation ${citedCitation} - case not found`);
          }
        }
      }
    }
    
    return relationshipCount;
  }

  /**
   * Import case parties and their relationships
   */
  private async importCaseParties(tx: Transaction, caseData: UKCourtDecision): Promise<void> {
    const parties = caseData.parties;
    if (!parties) return;

    for (const [role, name] of Object.entries(parties)) {
      if (name) {
        const partyId = `${caseData.neutralCitation}_${role}`;
        
        const cypher = `
          MERGE (p:Party {id: $partyId})
          ON CREATE SET
            p.name = $name,
            p.type = $role,
            p.createdAt = datetime()
          
          WITH p
          MATCH (c:Case {neutralCitation: $citation})
          MERGE (c)-[r:INVOLVES_PARTY]->(p)
          ON CREATE SET
            r.role = $role,
            r.createdAt = datetime()
        `;
        
        await tx.run(cypher, {
          partyId,
          name,
          role,
          citation: caseData.neutralCitation
        });
      }
    }
  }

  /**
   * Import legal principles and statutes
   */
  private async importLegalEntities(tx: Transaction, cases: UKCourtDecision[]): Promise<void> {
    for (const caseData of cases) {
      // Import statutes cited
      if (caseData.statutesCited) {
        for (const statute of caseData.statutesCited) {
          const statuteId = this.normalizeStatuteName(statute);
          
          const statuteCypher = `
            MERGE (s:Statute {citation: $citation})
            ON CREATE SET
              s.name = $name,
              s.year = $year,
              s.legalArea = $legalArea,
              s.createdAt = datetime()
            
            WITH s
            MATCH (c:Case {neutralCitation: $caseCitation})
            MERGE (c)-[r:CITES_STATUTE]->(s)
            ON CREATE SET r.createdAt = datetime()
          `;
          
          const year = this.extractStatuteYear(statute);
          const legalArea = caseData.legalAreas?.[0] || 'general';
          
          await tx.run(statuteCypher, {
            citation: statuteId,
            name: statute,
            year,
            legalArea,
            caseCitation: caseData.neutralCitation
          });
        }
      }
    }
  }

  /**
   * Import judges and their decision relationships
   */
  private async importJudgesAndRelationships(): Promise<void> {
    this.logger.info('Importing judges and decision relationships...');
    
    const session = this.driver.session();
    try {
      const transaction = session.beginTransaction();
      
      // Get all judges from PostgreSQL
      const judgeRepo = AppDataSource.getRepository(UKJudge);
      const judges = await judgeRepo.find();
      
      for (const judge of judges) {
        // Import judge node
        const judgeCypher = `
          MERGE (j:Judge {name: $name})
          ON CREATE SET
            j.id = $id,
            j.title = $title,
            j.courts = $courts,
            j.appointedDate = date($appointedDate),
            j.retiredDate = date($retiredDate),
            j.specialties = $specialties,
            j.active = $active,
            j.statistics = $statistics,
            j.createdAt = datetime()
          ON MATCH SET
            j.updatedAt = datetime()
        `;
        
        await transaction.run(judgeCypher, {
          id: judge.id,
          name: judge.name,
          title: judge.title,
          courts: judge.courts || [],
          appointedDate: judge.appointedDate?.toISOString().split('T')[0] || null,
          retiredDate: judge.retiredDate?.toISOString().split('T')[0] || null,
          specialties: judge.specialties || [],
          active: !judge.retiredDate,
          statistics: judge.statistics || {}
        });
        
        // Connect judges to cases they decided
        const decisionCypher = `
          MATCH (j:Judge {name: $judgeName})
          MATCH (c:Case) 
          WHERE $judgeName IN c.judges
          MERGE (j)-[r:DECIDED]->(c)
          ON CREATE SET
            r.date = c.judgmentDate,
            r.role = 'judge',
            r.createdAt = datetime()
        `;
        
        await transaction.run(decisionCypher, {
          judgeName: judge.name
        });
      }
      
      await transaction.commit();
      this.logger.info(`✅ Imported ${judges.length} judges with decision relationships`);
      
    } catch (error) {
      this.logger.error(`Failed to import judges: ${error}`);
      throw error;
    } finally {
      await session.close();
    }
  }

  /**
   * Mark cases as imported in PostgreSQL
   */
  private async markCasesAsImported(caseIds: string[]): Promise<void> {
    const caseRepo = AppDataSource.getRepository(UKCourtDecision);
    await caseRepo.update(caseIds, { inNeo4j: true });
  }

  /**
   * Apply schema definitions from file
   */
  private async applySchema(session: Session): Promise<void> {
    this.logger.info('Applying Neo4j schema definitions...');
    
    // Read and execute schema file
    const fs = require('fs');
    const path = require('path');
    const schemaPath = path.join(__dirname, '../neo4j/schema-definitions.cypher');
    
    if (fs.existsSync(schemaPath)) {
      const schemaContent = fs.readFileSync(schemaPath, 'utf8');
      const statements = schemaContent
        .split(';')
        .filter(stmt => stmt.trim() && !stmt.trim().startsWith('//'))
        .map(stmt => stmt.trim());
      
      for (const statement of statements) {
        if (statement) {
          try {
            await session.run(statement);
          } catch (error) {
            // Skip if constraint/index already exists
            if (!error instanceof Error ? error.message : String(error)?.includes('already exists')) {
              this.logger.warn(`Schema statement failed: ${error}`);
            }
          }
        }
      }
    }
  }

  // === UTILITY METHODS ===

  private extractCourtCode(courtName: string): string {
    const mapping: Record<string, string> = {
      'Supreme Court': 'UKSC',
      'Court of Appeal (Civil)': 'EWCA_CIV',
      'Court of Appeal (Criminal)': 'EWCA_CRIM',
      'High Court (King\'s Bench)': 'EWHC_KB',
      'High Court (Chancery)': 'EWHC_CH',
      'High Court (Family)': 'EWHC_FAM'
    };
    
    return mapping[courtName] || 'UNKNOWN';
  }

  private getCourtMetadata(code: string): CourtMetadata {
    const courts: Record<string, CourtMetadata> = {
      'UKSC': { fullName: 'Supreme Court of the United Kingdom', level: 1, jurisdiction: 'Final Appeal' },
      'EWCA_CIV': { fullName: 'Court of Appeal (Civil Division)', level: 2, jurisdiction: 'Civil Appeals' },
      'EWCA_CRIM': { fullName: 'Court of Appeal (Criminal Division)', level: 2, jurisdiction: 'Criminal Appeals' },
      'EWHC_KB': { fullName: 'High Court (King\'s Bench Division)', level: 3, jurisdiction: 'Civil/Administrative' },
      'EWHC_CH': { fullName: 'High Court (Chancery Division)', level: 3, jurisdiction: 'Commercial/Equity' },
      'EWHC_FAM': { fullName: 'High Court (Family Division)', level: 3, jurisdiction: 'Family Law' }
    };
    
    return courts[code] || { fullName: 'Unknown Court', level: 4, jurisdiction: 'General' };
  }

  private extractCitationContext(fullText: string, citation: string): string {
    const index = fullText.indexOf(citation);
    if (index === -1) return '';
    
    const start = Math.max(0, index - 100);
    const end = Math.min(fullText.length, index + citation.length + 100);
    return fullText.substring(start, end);
  }

  private calculateCitationStrength(fullText: string, citation: string): number {
    const occurrences = (fullText.match(new RegExp(citation, 'gi')) || []).length;
    const context = this.extractCitationContext(fullText, citation);
    
    let strength = Math.min(occurrences * 0.2, 1.0);
    
    // Boost for authoritative language
    if (context.includes('held that') || context.includes('established')) {
      strength = Math.min(strength + 0.3, 1.0);
    }
    
    return strength;
  }

  private normalizeStatuteName(statute: string): string {
    return statute.trim().replace(/\s+/g, '_').toUpperCase();
  }

  private extractStatuteYear(statute: string): number | null {
    const yearMatch = statute.match(/(\d{4})/);
    return yearMatch ? parseInt(yearMatch[1]) : null;
  }

  /**
   * Get import statistics
   */
  async getImportStatistics(): Promise<ImportStatistics> {
    const session = this.driver.session();
    try {
      const result = await session.run(`
        MATCH (c:Case) 
        OPTIONAL MATCH (c)-[r]-()
        RETURN 
          count(DISTINCT c) as totalCases,
          count(r) as totalRelationships,
          size([c IN collect(DISTINCT c) WHERE c.judgmentDate >= date() - duration('P1Y')]) as recentCases
      `);
      
      const record = result.records[0];
      return {
        totalCases: record.get('totalCases').toNumber(),
        totalRelationships: record.get('totalRelationships').toNumber(),
        recentCases: record.get('recentCases').toNumber()
      };
    } finally {
      await session.close();
    }
  }

  /**
   * Clean shutdown
   */
  async close(): Promise<void> {
    await this.driver.close();
    this.logger.info('Neo4j import service closed');
  }
}

// === INTERFACES ===

export interface ImportServiceOptions {
  batchSize?: number;
  maxRetries?: number;
  connectionTimeout?: number;
}

export interface ImportResult {
  totalCases: number;
  importedCases: number;
  totalRelationships: number;
  importedRelationships: number;
  errors: ImportError[];
  duration: number;
  batchesProcessed: number;
}

export interface BatchImportResult {
  importedCases: number;
  importedRelationships: number;
  errors: ImportError[];
}

export interface ImportError {
  message: string;
  timestamp: Date;
}

export interface CourtMetadata {
  fullName: string;
  level: number;
  jurisdiction: string;
}

export interface ImportStatistics {
  totalCases: number;
  totalRelationships: number;
  recentCases: number;
}

// Export service instance
export const neo4jImportService = new Neo4jImportService();