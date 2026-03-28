#!/usr/bin/env ts-node

/**
 * Query Test Data - Analyze what's actually in Neo4j
 * Verify data quality, relationships, and queryability
 */

import * as dotenv from 'dotenv';
import neo4j, { Driver, Session } from 'neo4j-driver';
import { Logger } from '../utils/logger';

dotenv.config();

class Neo4jDataAnalyzer {
  private driver: Driver;
  private logger: Logger;

  constructor() {
    this.logger = new Logger('Neo4jDataAnalyzer');
    
    const uri = process.env.NEO4J_URI || 'bolt://localhost:7687';
    const username = process.env.NEO4J_USERNAME || 'neo4j';
    const password = process.env.NEO4J_PASSWORD || 'password';
    
    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      disableLosslessIntegers: true,
    });
  }

  async analyzeData(): Promise<void> {
    this.logger.info('🔍 Analyzing Neo4j Data Quality and Structure');
    this.logger.info('=============================================');

    const session = this.driver.session();
    
    try {
      // Basic counts
      await this.getBasicCounts(session);
      
      // Sample data quality
      await this.analyzeCaseQuality(session);
      
      // Relationship analysis
      await this.analyzeRelationships(session);
      
      // Legal categorization
      await this.analyzeLegalAreas(session);
      
      // Court distribution
      await this.analyzeCourtDistribution(session);
      
      // Judge analysis
      await this.analyzeJudges(session);
      
      // Sample useful queries
      await this.demonstrateQueries(session);
      
    } finally {
      await session.close();
    }
  }

  private async getBasicCounts(session: Session): Promise<void> {
    this.logger.info('📊 Basic Data Counts:');
    
    const queries = [
      { name: 'Cases', query: 'MATCH (c:Case) RETURN count(c) as count' },
      { name: 'Judges', query: 'MATCH (j:Judge) RETURN count(j) as count' },
      { name: 'Courts', query: 'MATCH (court:Court) RETURN count(court) as count' },
      { name: 'DECIDED relationships', query: 'MATCH ()-[r:DECIDED]->() RETURN count(r) as count' },
      { name: 'HEARD_IN relationships', query: 'MATCH ()-[r:HEARD_IN]->() RETURN count(r) as count' },
    ];

    for (const q of queries) {
      try {
        const result = await session.run(q.query);
        const count = Number(result.records[0].get('count'));
        this.logger.info(`   ${q.name}: ${count.toLocaleString()}`);
      } catch (error) {
        this.logger.warn(`   ${q.name}: Error - ${error instanceof Error ? error.message : 'Unknown'}`);
      }
    }
  }

  private async analyzeCaseQuality(session: Session): Promise<void> {
    this.logger.info('');
    this.logger.info('🔍 Case Data Quality:');
    
    // Sample cases
    const sampleResult = await session.run(`
      MATCH (c:Case)
      RETURN c.neutralCitation, c.caseName, c.court, c.judgmentDate, c.legalAreas, c.summary
      ORDER BY rand()
      LIMIT 5
    `);

    this.logger.info('   Sample Cases:');
    sampleResult.records.forEach((record, i) => {
      const citation = record.get('c.neutralCitation');
      const name = record.get('c.caseName');
      const court = record.get('c.court');
      const date = record.get('c.judgmentDate');
      const areas = record.get('c.legalAreas');
      const summary = record.get('c.summary');
      
      this.logger.info(`   ${i + 1}. ${citation}`);
      this.logger.info(`      Name: ${name?.substring(0, 60)}...`);
      this.logger.info(`      Court: ${court}`);
      this.logger.info(`      Date: ${date}`);
      this.logger.info(`      Areas: ${Array.isArray(areas) ? areas.join(', ') : areas}`);
      this.logger.info(`      Summary: ${summary ? summary.substring(0, 100) + '...' : 'None'}`);
      this.logger.info('');
    });

    // Data completeness
    const completenessResult = await session.run(`
      MATCH (c:Case)
      RETURN 
        count(*) as total,
        count(c.caseName) as withName,
        count(c.court) as withCourt,
        count(c.judgmentDate) as withDate,
        count(c.legalAreas) as withAreas,
        count(c.summary) as withSummary
    `);

    const record = completenessResult.records[0];
    const total = Number(record.get('total'));
    this.logger.info('   Data Completeness:');
    this.logger.info(`   Case Names: ${Number(record.get('withName'))}/${total} (${((Number(record.get('withName')) / total) * 100).toFixed(1)}%)`);
    this.logger.info(`   Court Info: ${Number(record.get('withCourt'))}/${total} (${((Number(record.get('withCourt')) / total) * 100).toFixed(1)}%)`);
    this.logger.info(`   Dates: ${Number(record.get('withDate'))}/${total} (${((Number(record.get('withDate')) / total) * 100).toFixed(1)}%)`);
    this.logger.info(`   Legal Areas: ${Number(record.get('withAreas'))}/${total} (${((Number(record.get('withAreas')) / total) * 100).toFixed(1)}%)`);
    this.logger.info(`   Summaries: ${Number(record.get('withSummary'))}/${total} (${((Number(record.get('withSummary')) / total) * 100).toFixed(1)}%)`);
  }

  private async analyzeRelationships(session: Session): Promise<void> {
    this.logger.info('');
    this.logger.info('🔗 Relationship Analysis:');
    
    // Judge-Case relationships
    const judgeRelResult = await session.run(`
      MATCH (j:Judge)-[r:DECIDED]->(c:Case)
      RETURN j.name, count(c) as casesDecided
      ORDER BY casesDecided DESC
      LIMIT 10
    `);

    this.logger.info('   Top Judges by Cases Decided:');
    judgeRelResult.records.forEach((record, i) => {
      const judge = record.get('j.name');
      const cases = Number(record.get('casesDecided'));
      this.logger.info(`   ${i + 1}. ${judge}: ${cases} cases`);
    });

    // Cases per court
    const courtRelResult = await session.run(`
      MATCH (c:Case)-[r:HEARD_IN]->(court:Court)
      RETURN court.code, count(c) as casesHeard
      ORDER BY casesHeard DESC
      LIMIT 10
    `);

    this.logger.info('');
    this.logger.info('   Cases by Court:');
    courtRelResult.records.forEach((record, i) => {
      const court = record.get('court.code');
      const cases = Number(record.get('casesHeard'));
      this.logger.info(`   ${i + 1}. ${court}: ${cases} cases`);
    });
  }

  private async analyzeLegalAreas(session: Session): Promise<void> {
    this.logger.info('');
    this.logger.info('⚖️ Legal Area Categorization:');
    
    const legalAreasResult = await session.run(`
      MATCH (c:Case)
      WHERE c.legalAreas IS NOT NULL
      UNWIND c.legalAreas as area
      RETURN area, count(*) as caseCount
      ORDER BY caseCount DESC
      LIMIT 10
    `);

    this.logger.info('   Legal Areas Distribution:');
    legalAreasResult.records.forEach((record, i) => {
      const area = record.get('area');
      const count = Number(record.get('caseCount'));
      this.logger.info(`   ${i + 1}. ${area}: ${count} cases`);
    });

    // Check if we have detailed categorization
    const detailsResult = await session.run(`
      MATCH (c:Case)
      WHERE size(c.legalAreas) > 1
      RETURN count(*) as multiAreaCases,
             avg(size(c.legalAreas)) as avgAreas
    `);

    if (detailsResult.records.length > 0) {
      const multiArea = Number(detailsResult.records[0].get('multiAreaCases'));
      const avgAreas = Number(detailsResult.records[0].get('avgAreas'));
      this.logger.info(`');
      this.logger.info(`   Cases with multiple legal areas: ${multiArea}`);
      this.logger.info(`   Average legal areas per case: ${avgAreas.toFixed(2)}`);
    }
  }

  private async analyzeCourtDistribution(session: Session): Promise<void> {
    this.logger.info('');
    this.logger.info('🏛️ Court Analysis:');
    
    // Court hierarchy analysis
    const courtHierarchyResult = await session.run(`
      MATCH (c:Case)
      WITH c.court as courtCode, count(*) as caseCount
      ORDER BY caseCount DESC
      RETURN courtCode, caseCount
      LIMIT 15
    `);

    this.logger.info('   Court Distribution:');
    courtHierarchyResult.records.forEach((record, i) => {
      const court = record.get('courtCode');
      const count = Number(record.get('caseCount'));
      this.logger.info(`   ${i + 1}. ${court}: ${count} cases`);
    });
  }

  private async analyzeJudges(session: Session): Promise<void> {
    this.logger.info('');
    this.logger.info('👨‍⚖️ Judge Analysis:');
    
    // Judge activity analysis
    const judgeStatsResult = await session.run(`
      MATCH (j:Judge)
      OPTIONAL MATCH (j)-[r:DECIDED]->(c:Case)
      WITH j, count(c) as casesDecided
      RETURN 
        count(j) as totalJudges,
        avg(casesDecided) as avgCasesPerJudge,
        max(casesDecided) as maxCasesPerJudge,
        min(casesDecided) as minCasesPerJudge
    `);

    const statsRecord = judgeStatsResult.records[0];
    const totalJudges = Number(statsRecord.get('totalJudges'));
    const avgCases = Number(statsRecord.get('avgCasesPerJudge'));
    const maxCases = Number(statsRecord.get('maxCasesPerJudge'));
    const minCases = Number(statsRecord.get('minCasesPerJudge'));

    this.logger.info(`   Total Judges: ${totalJudges}`);
    this.logger.info(`   Avg Cases per Judge: ${avgCases.toFixed(2)}`);
    this.logger.info(`   Most Active Judge: ${maxCases} cases`);
    this.logger.info(`   Least Active Judge: ${minCases} cases`);
  }

  private async demonstrateQueries(session: Session): Promise<void> {
    this.logger.info('');
    this.logger.info('🚀 Sample Useful Queries:');
    
    // Query 1: Recent criminal cases
    this.logger.info('   1. Recent Criminal Cases:');
    try {
      const criminalResult = await session.run(`
        MATCH (c:Case)
        WHERE any(area IN c.legalAreas WHERE area CONTAINS 'Criminal')
          AND c.judgmentDate >= date('2020-01-01')
        RETURN c.neutralCitation, c.caseName, c.judgmentDate, c.court
        ORDER BY c.judgmentDate DESC
        LIMIT 5
      `);

      criminalResult.records.forEach((record, i) => {
        const citation = record.get('c.neutralCitation');
        const name = record.get('c.caseName');
        const date = record.get('c.judgmentDate');
        const court = record.get('c.court');
        this.logger.info(`      ${i + 1}. [${citation}] ${name} (${court}, ${date})`);
      });
    } catch (error) {
      this.logger.warn(`      Error: ${error instanceof Error ? error.message : 'Unknown'}`);
    }

    // Query 2: Judge collaboration patterns
    this.logger.info('');
    this.logger.info('   2. Judge Collaboration (cases with multiple judges):');
    try {
      const collabResult = await session.run(`
        MATCH (c:Case)<-[:DECIDED]-(j:Judge)
        WITH c, collect(j.name) as judges
        WHERE size(judges) > 1
        RETURN c.neutralCitation, c.court, judges
        LIMIT 5
      `);

      collabResult.records.forEach((record, i) => {
        const citation = record.get('c.neutralCitation');
        const court = record.get('c.court');
        const judges = record.get('judges');
        this.logger.info(`      ${i + 1}. [${citation}] (${court})`);
        this.logger.info(`         Judges: ${judges.join(', ')}`);
      });
    } catch (error) {
      this.logger.warn(`      Error: ${error instanceof Error ? error.message : 'Unknown'}`);
    }

    // Query 3: Court activity by year
    this.logger.info('');
    this.logger.info('   3. Court Activity by Year:');
    try {
      const yearlyResult = await session.run(`
        MATCH (c:Case)
        WHERE c.judgmentDate IS NOT NULL
        WITH c.court as court, c.judgmentDate.year as year, count(*) as cases
        ORDER BY year DESC, cases DESC
        LIMIT 10
      `);

      yearlyResult.records.forEach((record, i) => {
        const court = record.get('court');
        const year = Number(record.get('year'));
        const cases = Number(record.get('cases'));
        this.logger.info(`      ${i + 1}. ${court} (${year}): ${cases} cases`);
      });
    } catch (error) {
      this.logger.warn(`      Error: ${error instanceof Error ? error.message : 'Unknown'}`);
    }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }
}

async function main() {
  const logger = new Logger('DataAnalysis');
  
  try {
    logger.info('🔍 LexNovus UK - Neo4j Data Analysis');
    logger.info('=====================================');
    
    const analyzer = new Neo4jDataAnalyzer();
    await analyzer.analyzeData();
    await analyzer.close();
    
    logger.info('');
    logger.info('🎉 Data analysis completed!');
    
  } catch (error) {
    logger.error(`❌ Analysis failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(console.error);
}

export { Neo4jDataAnalyzer };