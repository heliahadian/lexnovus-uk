import { Driver, Session, Transaction } from 'neo4j-driver';
import { UKCourtDecision, UKJudge, UKCourtInfo } from '../entities/uk-case.entity';
import { UKCase, UKCourt, CaseParties, CaseOutcome } from '../../scraper/types';
import { BatchCaseRepository } from '../repositories/batch-case-repository';
import { Logger } from '../../utils/logger';
import { DataSource } from 'typeorm';

export interface Neo4jNode {
  id: string;
  labels: string[];
  properties: { [key: string]: any };
}

export interface Neo4jRelationship {
  id: string;
  type: string;
  startNodeId: string;
  endNodeId: string;
  properties: { [key: string]: any };
}

export interface Neo4jBatchData {
  nodes: Neo4jNode[];
  relationships: Neo4jRelationship[];
  constraints: string[];
  indexes: string[];
}

export interface Neo4jImportResult {
  success: boolean;
  nodesCreated: number;
  relationshipsCreated: number;
  constraintsCreated: number;
  indexesCreated: number;
  processingTime: number;
  errors: string[];
  casesImported: string[];
}

export interface Neo4jImportOptions {
  batchSize?: number;
  createConstraints?: boolean;
  createIndexes?: boolean;
  skipDuplicates?: boolean;
  enableLegalAnalysis?: boolean;
  includeCitations?: boolean;
  includeParties?: boolean;
}

export class Neo4jPreparationService {
  private dataSource: DataSource;
  private batchRepository: BatchCaseRepository;
  private neo4jDriver: Driver | null = null;
  private logger = new Logger('Neo4jPreparationService');

  constructor(dataSource: DataSource, neo4jDriver?: Driver) {
    this.dataSource = dataSource;
    this.batchRepository = new BatchCaseRepository(dataSource);
    this.neo4jDriver = neo4jDriver || null;
  }

  /**
   * Main method to prepare and import cases to Neo4j
   * Optimized for 12,000 court cases with efficient graph structure
   */
  async prepareBatchForNeo4j(
    limit: number = 1000,
    offset: number = 0,
    options: Neo4jImportOptions = {}
  ): Promise<Neo4jImportResult> {
    const startTime = Date.now();
    const defaultOptions: Neo4jImportOptions = {
      batchSize: 100,
      createConstraints: true,
      createIndexes: true,
      skipDuplicates: true,
      enableLegalAnalysis: true,
      includeCitations: true,
      includeParties: true,
      ...options
    };

    this.logger.info(`Preparing Neo4j import for ${limit} cases (offset: ${offset})`);

    try {
      // Get cases ready for Neo4j import
      const cases = await this.batchRepository.getCasesForNeo4jImport(limit, offset);
      
      if (cases.length === 0) {
        return {
          success: true,
          nodesCreated: 0,
          relationshipsCreated: 0,
          constraintsCreated: 0,
          indexesCreated: 0,
          processingTime: Date.now() - startTime,
          errors: [],
          casesImported: []
        };
      }

      // Transform cases to Neo4j graph structure
      const batchData = await this.transformCasesToGraphData(cases, defaultOptions);

      // Import to Neo4j if driver is available
      let importResult: Neo4jImportResult;
      if (this.neo4jDriver) {
        importResult = await this.importToNeo4j(batchData, defaultOptions);
      } else {
        // Return prepared data without importing
        importResult = {
          success: true,
          nodesCreated: batchData.nodes.length,
          relationshipsCreated: batchData.relationships.length,
          constraintsCreated: batchData.constraints.length,
          indexesCreated: batchData.indexes.length,
          processingTime: Date.now() - startTime,
          errors: [],
          casesImported: cases.map(c => c.neutralCitation)
        };
      }

      // Update cases as imported to Neo4j if successful
      if (importResult.success && this.neo4jDriver) {
        await this.markCasesAsImported(cases.map(c => c.id));
      }

      this.logger.info(`Neo4j preparation completed: ${importResult.nodesCreated} nodes, ${importResult.relationshipsCreated} relationships`);
      
      return importResult;

    } catch (error) {
      this.logger.error('Neo4j preparation failed:', error);
      return {
        success: false,
        nodesCreated: 0,
        relationshipsCreated: 0,
        constraintsCreated: 0,
        indexesCreated: 0,
        processingTime: Date.now() - startTime,
        errors: [error instanceof Error ? error.message : String(error)],
        casesImported: []
      };
    }
  }

  /**
   * Transform PostgreSQL case data to Neo4j graph structure
   * Creates optimized graph model for legal relationship analysis
   */
  async transformCasesToGraphData(
    cases: UKCourtDecision[],
    options: Neo4jImportOptions
  ): Promise<Neo4jBatchData> {
    const nodes: Neo4jNode[] = [];
    const relationships: Neo4jRelationship[] = [];
    const constraints: string[] = [];
    const indexes: string[] = [];

    // Generate constraints and indexes first
    if (options.createConstraints) {
      constraints.push(...this.generateConstraints());
    }
    
    if (options.createIndexes) {
      indexes.push(...this.generateIndexes());
    }

    // Process each case
    for (const caseData of cases) {
      const graphData = this.transformSingleCase(caseData, options);
      nodes.push(...graphData.nodes);
      relationships.push(...graphData.relationships);
    }

    // Remove duplicate nodes and relationships
    const uniqueNodes = this.deduplicateNodes(nodes);
    const uniqueRelationships = this.deduplicateRelationships(relationships);

    this.logger.debug(`Transformed ${cases.length} cases to ${uniqueNodes.length} nodes and ${uniqueRelationships.length} relationships`);

    return {
      nodes: uniqueNodes,
      relationships: uniqueRelationships,
      constraints,
      indexes
    };
  }

  /**
   * Transform a single case to graph nodes and relationships
   */
  private transformSingleCase(
    caseData: UKCourtDecision,
    options: Neo4jImportOptions
  ): { nodes: Neo4jNode[]; relationships: Neo4jRelationship[] } {
    const nodes: Neo4jNode[] = [];
    const relationships: Neo4jRelationship[] = [];

    // Create main Case node
    const caseNode: Neo4jNode = {
      id: `case_${caseData.id}`,
      labels: ['Case', 'UKCase'],
      properties: {
        id: caseData.id,
        neutralCitation: caseData.neutralCitation,
        caseName: caseData.caseName,
        caseNumber: caseData.caseNumber,
        judgmentDate: caseData.judgmentDate.toISOString(),
        court: caseData.court,
        legalAreas: caseData.legalAreas,
        summary: caseData.summary,
        sourceUrl: caseData.sourceUrl,
        keywords: caseData.keywords,
        scrapedAt: caseData.scrapedAt.toISOString(),
        processed: caseData.processed,
        textLength: caseData.fullText?.length || 0,
        year: caseData.judgmentDate.getFullYear(),
        embedding: caseData.embedding // For semantic search
      }
    };
    nodes.push(caseNode);

    // Create Court node and relationship
    const courtNode = this.createCourtNode(caseData.court);
    nodes.push(courtNode);
    relationships.push({
      id: `${caseNode.id}_heard_in_${courtNode.id}`,
      type: 'HEARD_IN',
      startNodeId: caseNode.id,
      endNodeId: courtNode.id,
      properties: { date: caseData.judgmentDate.toISOString() }
    });

    // Create Judge nodes and relationships
    if (caseData.judges && caseData.judges.length > 0) {
      for (const judgeName of caseData.judges) {
        const judgeNode = this.createJudgeNode(judgeName);
        nodes.push(judgeNode);
        relationships.push({
          id: `${judgeNode.id}_decided_${caseNode.id}`,
          type: 'DECIDED',
          startNodeId: judgeNode.id,
          endNodeId: caseNode.id,
          properties: { date: caseData.judgmentDate.toISOString() }
        });
      }
    }

    // Create Party nodes and relationships
    if (options.includeParties && caseData.parties) {
      const partyNodes = this.createPartyNodes(caseData.parties, caseData.id);
      nodes.push(...partyNodes.nodes);
      relationships.push(...partyNodes.relationships);
    }

    // Create Legal Area nodes and relationships
    if (caseData.legalAreas && caseData.legalAreas.length > 0) {
      for (const legalArea of caseData.legalAreas) {
        const areaNode = this.createLegalAreaNode(legalArea);
        nodes.push(areaNode);
        relationships.push({
          id: `${caseNode.id}_involves_${areaNode.id}`,
          type: 'INVOLVES',
          startNodeId: caseNode.id,
          endNodeId: areaNode.id,
          properties: {}
        });
      }
    }

    // Create Statute citation nodes and relationships
    if (options.includeCitations && caseData.statutesCited && caseData.statutesCited.length > 0) {
      for (const statute of caseData.statutesCited) {
        const statuteNode = this.createStatuteNode(statute);
        nodes.push(statuteNode);
        relationships.push({
          id: `${caseNode.id}_cites_statute_${statuteNode.id}`,
          type: 'CITES_STATUTE',
          startNodeId: caseNode.id,
          endNodeId: statuteNode.id,
          properties: {}
        });
      }
    }

    // Create precedent relationships for case citations
    if (options.includeCitations && caseData.casesCited && caseData.casesCited.length > 0) {
      for (const citedCase of caseData.casesCited) {
        const precedentNode = this.createPrecedentNode(citedCase);
        nodes.push(precedentNode);
        relationships.push({
          id: `${caseNode.id}_cites_${precedentNode.id}`,
          type: 'CITES_CASE',
          startNodeId: caseNode.id,
          endNodeId: precedentNode.id,
          properties: { citationType: 'precedent' }
        });
      }
    }

    // Create Outcome node if available
    if (caseData.outcome) {
      const outcomeNode = this.createOutcomeNode(caseData.outcome, caseData.id);
      nodes.push(outcomeNode);
      relationships.push({
        id: `${caseNode.id}_has_outcome_${outcomeNode.id}`,
        type: 'HAS_OUTCOME',
        startNodeId: caseNode.id,
        endNodeId: outcomeNode.id,
        properties: {}
      });
    }

    return { nodes, relationships };
  }

  // Node creation methods
  private createCourtNode(court: string): Neo4jNode {
    const courtId = this.sanitizeId(court);
    return {
      id: `court_${courtId}`,
      labels: ['Court'],
      properties: {
        name: court,
        level: this.getCourtLevel(court),
        jurisdiction: this.getCourtJurisdiction(court)
      }
    };
  }

  private createJudgeNode(judgeName: string): Neo4jNode {
    const judgeId = this.sanitizeId(judgeName);
    return {
      id: `judge_${judgeId}`,
      labels: ['Judge'],
      properties: {
        name: judgeName,
        title: this.extractJudgeTitle(judgeName)
      }
    };
  }

  private createPartyNodes(parties: any, caseId: string): { nodes: Neo4jNode[]; relationships: Neo4jRelationship[] } {
    const nodes: Neo4jNode[] = [];
    const relationships: Neo4jRelationship[] = [];

    for (const [role, name] of Object.entries(parties)) {
      if (name && typeof name === 'string') {
        const partyId = this.sanitizeId(name);
        const partyNode: Neo4jNode = {
          id: `party_${partyId}`,
          labels: ['Party'],
          properties: {
            name: name,
            type: this.classifyPartyType(name)
          }
        };
        nodes.push(partyNode);

        relationships.push({
          id: `party_${partyId}_${role}_case_${caseId}`,
          type: 'PARTICIPATES_AS',
          startNodeId: partyNode.id,
          endNodeId: `case_${caseId}`,
          properties: { role: role }
        });
      }
    }

    return { nodes, relationships };
  }

  private createLegalAreaNode(legalArea: string): Neo4jNode {
    const areaId = this.sanitizeId(legalArea);
    return {
      id: `area_${areaId}`,
      labels: ['LegalArea'],
      properties: {
        name: legalArea,
        category: this.categorizeLegalArea(legalArea)
      }
    };
  }

  private createStatuteNode(statute: string): Neo4jNode {
    const statuteId = this.sanitizeId(statute);
    return {
      id: `statute_${statuteId}`,
      labels: ['Statute'],
      properties: {
        name: statute,
        year: this.extractStatuteYear(statute),
        type: this.classifyStatuteType(statute)
      }
    };
  }

  private createPrecedentNode(citation: string): Neo4jNode {
    const citeId = this.sanitizeId(citation);
    return {
      id: `precedent_${citeId}`,
      labels: ['Precedent'],
      properties: {
        citation: citation,
        year: this.extractCitationYear(citation),
        court: this.extractCourtFromCitation(citation)
      }
    };
  }

  private createOutcomeNode(outcome: any, caseId: string): Neo4jNode {
    return {
      id: `outcome_${caseId}`,
      labels: ['Outcome'],
      properties: {
        decision: outcome.decision,
        appealAllowed: outcome.appealAllowed || null,
        damages: outcome.damages || null,
        costs: outcome.costs || null,
        orders: outcome.orders || []
      }
    };
  }

  // Neo4j constraint and index generation
  private generateConstraints(): string[] {
    return [
      'CREATE CONSTRAINT case_citation_unique IF NOT EXISTS FOR (c:Case) REQUIRE c.neutralCitation IS UNIQUE',
      'CREATE CONSTRAINT court_name_unique IF NOT EXISTS FOR (ct:Court) REQUIRE ct.name IS UNIQUE',
      'CREATE CONSTRAINT judge_name_unique IF NOT EXISTS FOR (j:Judge) REQUIRE j.name IS UNIQUE',
      'CREATE CONSTRAINT party_name_unique IF NOT EXISTS FOR (p:Party) REQUIRE p.name IS UNIQUE',
      'CREATE CONSTRAINT statute_name_unique IF NOT EXISTS FOR (s:Statute) REQUIRE s.name IS UNIQUE',
      'CREATE CONSTRAINT area_name_unique IF NOT EXISTS FOR (a:LegalArea) REQUIRE a.name IS UNIQUE'
    ];
  }

  private generateIndexes(): string[] {
    return [
      'CREATE INDEX case_date_index IF NOT EXISTS FOR (c:Case) ON (c.judgmentDate)',
      'CREATE INDEX case_court_index IF NOT EXISTS FOR (c:Case) ON (c.court)',
      'CREATE INDEX case_year_index IF NOT EXISTS FOR (c:Case) ON (c.year)',
      'CREATE INDEX case_keywords_index IF NOT EXISTS FOR (c:Case) ON (c.keywords)',
      'CREATE INDEX judge_title_index IF NOT EXISTS FOR (j:Judge) ON (j.title)',
      'CREATE INDEX statute_year_index IF NOT EXISTS FOR (s:Statute) ON (s.year)',
      'CREATE INDEX legal_area_category_index IF NOT EXISTS FOR (a:LegalArea) ON (a.category)',
      'CREATE FULLTEXT INDEX case_fulltext IF NOT EXISTS FOR (c:Case) ON EACH [c.caseName, c.summary]',
      'CREATE VECTOR INDEX case_embeddings IF NOT EXISTS FOR (c:Case) ON (c.embedding) OPTIONS {indexConfig: {`vector.dimensions`: 1536, `vector.similarity_function`: `cosine`}}'
    ];
  }

  // Import to Neo4j
  private async importToNeo4j(batchData: Neo4jBatchData, options: Neo4jImportOptions): Promise<Neo4jImportResult> {
    if (!this.neo4jDriver) {
      throw new Error('Neo4j driver not available');
    }

    const session = this.neo4jDriver.session();
    let nodesCreated = 0;
    let relationshipsCreated = 0;
    let constraintsCreated = 0;
    let indexesCreated = 0;
    const errors: string[] = [];

    try {
      // Create constraints first
      if (options.createConstraints) {
        for (const constraint of batchData.constraints) {
          try {
            await session.run(constraint);
            constraintsCreated++;
          } catch (error) {
            if (!error instanceof Error ? error.message : String(error).includes('already exists')) {
              errors.push(`Constraint error: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
      }

      // Create indexes
      if (options.createIndexes) {
        for (const index of batchData.indexes) {
          try {
            await session.run(index);
            indexesCreated++;
          } catch (error) {
            if (!error instanceof Error ? error.message : String(error).includes('already exists')) {
              errors.push(`Index error: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
      }

      // Import nodes in batches
      const nodeBatches = this.chunkArray(batchData.nodes, options.batchSize || 100);
      for (const batch of nodeBatches) {
        const result = await this.importNodeBatch(session, batch, options.skipDuplicates);
        nodesCreated += result;
      }

      // Import relationships in batches
      const relationshipBatches = this.chunkArray(batchData.relationships, options.batchSize || 100);
      for (const batch of relationshipBatches) {
        const result = await this.importRelationshipBatch(session, batch, options.skipDuplicates);
        relationshipsCreated += result;
      }

      return {
        success: errors.length === 0,
        nodesCreated,
        relationshipsCreated,
        constraintsCreated,
        indexesCreated,
        processingTime: 0, // Will be set by caller
        errors,
        casesImported: batchData.nodes
          .filter(n => n.labels.includes('Case'))
          .map(n => n.properties.neutralCitation)
      };

    } finally {
      await session.close();
    }
  }

  private async importNodeBatch(session: Session, nodes: Neo4jNode[], skipDuplicates: boolean = true): Promise<number> {
    const mergeClause = skipDuplicates ? 'MERGE' : 'CREATE';
    
    const query = `
      UNWIND $nodes AS node
      CALL apoc.create.node(node.labels, node.properties) YIELD node AS createdNode
      RETURN count(createdNode) AS nodesCreated
    `;

    try {
      const result = await session.run(query, { nodes });
      return result.records[0]?.get('nodesCreated').toInt() || 0;
    } catch (error) {
      // Fallback to simpler approach if APOC not available
      let created = 0;
      for (const node of nodes) {
        try {
          const labels = node.labels.join(':');
          const props = Object.entries(node.properties)
            .map(([key, value]) => `${key}: $${key}`)
            .join(', ');
          
          const nodeQuery = `${mergeClause} (n:${labels} {${props}})`;
          await session.run(nodeQuery, node.properties);
          created++;
        } catch (error) {
          this.logger.warn(`Failed to create node ${node.id}:`, error instanceof Error ? error.message : String(error));
        }
      }
      return created;
    }
  }

  private async importRelationshipBatch(session: Session, relationships: Neo4jRelationship[], skipDuplicates: boolean = true): Promise<number> {
    let created = 0;
    
    for (const rel of relationships) {
      try {
        const mergeClause = skipDuplicates ? 'MERGE' : 'CREATE';
        const props = Object.keys(rel.properties).length > 0 
          ? `{${Object.entries(rel.properties).map(([k, v]) => `${k}: $${k}`).join(', ')}}`
          : '';
        
        const query = `
          MATCH (start {id: $startId}), (end {id: $endId})
          ${mergeClause} (start)-[r:${rel.type} ${props}]->(end)
          RETURN r
        `;
        
        await session.run(query, {
          startId: rel.startNodeId,
          endId: rel.endNodeId,
          ...rel.properties
        });
        created++;
      } catch (error) {
        this.logger.warn(`Failed to create relationship ${rel.id}:`, error instanceof Error ? error.message : String(error));
      }
    }
    
    return created;
  }

  // Mark cases as imported to Neo4j
  private async markCasesAsImported(caseIds: string[]): Promise<void> {
    await this.batchRepository.batchUpdateProcessingStatus(
      { processed: true, inNeo4j: false },
      { inNeo4j: true },
      1000
    );
  }

  // Utility methods
  private deduplicateNodes(nodes: Neo4jNode[]): Neo4jNode[] {
    const seen = new Set<string>();
    return nodes.filter(node => {
      if (seen.has(node.id)) {
        return false;
      }
      seen.add(node.id);
      return true;
    });
  }

  private deduplicateRelationships(relationships: Neo4jRelationship[]): Neo4jRelationship[] {
    const seen = new Set<string>();
    return relationships.filter(rel => {
      const key = `${rel.startNodeId}_${rel.type}_${rel.endNodeId}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  private chunkArray<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }

  private sanitizeId(input: string): string {
    return input
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
  }

  // Legal domain helper methods
  private getCourtLevel(court: string): number {
    if (court.includes('Supreme')) return 1;
    if (court.includes('Appeal')) return 2;
    if (court.includes('High')) return 3;
    if (court.includes('Crown')) return 4;
    if (court.includes('Magistrates')) return 5;
    return 9; // Unknown
  }

  private getCourtJurisdiction(court: string): string {
    if (court.includes('Criminal') || court.includes('Crown')) return 'Criminal';
    if (court.includes('Family')) return 'Family';
    if (court.includes('Chancery')) return 'Commercial';
    if (court.includes('Administrative')) return 'Administrative';
    return 'Civil';
  }

  private extractJudgeTitle(name: string): string {
    const titles = ['Lord', 'Lady', 'Justice', 'Judge', 'Chief', 'President', 'Master', 'Recorder'];
    const found = titles.find(title => name.includes(title));
    return found || 'Judge';
  }

  private classifyPartyType(name: string): string {
    if (name.includes('Ltd') || name.includes('Corporation') || name.includes('plc')) return 'Corporate';
    if (name.includes('Secretary of State') || name.includes('Crown') || name.includes('Minister')) return 'Government';
    if (name.includes('Council') || name.includes('Authority')) return 'Public Body';
    return 'Individual';
  }

  private categorizeLegalArea(area: string): string {
    const categories = {
      'Public': ['constitutional', 'administrative', 'criminal', 'human rights', 'immigration'],
      'Private': ['contract', 'tort', 'property', 'trusts', 'wills'],
      'Commercial': ['commercial', 'company', 'insolvency', 'intellectual property'],
      'Family': ['family', 'matrimonial'],
      'Procedural': ['civil procedure', 'evidence', 'costs']
    };

    for (const [category, areas] of Object.entries(categories)) {
      if (areas.some(a => area.toLowerCase().includes(a))) {
        return category;
      }
    }
    return 'Other';
  }

  private extractStatuteYear(statute: string): number | null {
    const yearMatch = statute.match(/(\d{4})/);
    return yearMatch ? parseInt(yearMatch[1]) : null;
  }

  private classifyStatuteType(statute: string): string {
    if (statute.toLowerCase().includes('act')) return 'Primary Legislation';
    if (statute.toLowerCase().includes('regulation') || statute.toLowerCase().includes('rule')) return 'Secondary Legislation';
    return 'Other';
  }

  private extractCitationYear(citation: string): number | null {
    const yearMatch = citation.match(/[\[\(](\d{4})[\]\)]/);
    return yearMatch ? parseInt(yearMatch[1]) : null;
  }

  private extractCourtFromCitation(citation: string): string {
    const courtMatch = citation.match(/(UKSC|EWCA|EWHC|UKUT|UKFTT)/);
    return courtMatch ? courtMatch[1] : 'Unknown';
  }
}