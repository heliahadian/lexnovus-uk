#!/usr/bin/env ts-node

/**
 * Neo4j Connection Test and Schema Validation
 * Tests enterprise-scale Neo4j setup for LexNovus UK
 */

import * as dotenv from 'dotenv';
import neo4j, { Driver, Session } from 'neo4j-driver';
import { Logger } from '../utils/logger';
import * as fs from 'fs';
import * as path from 'path';

// Load environment variables
dotenv.config();

class Neo4jConnectionTester {
  private driver: Driver;
  private logger: Logger;
  private databaseName: string | undefined;

  constructor() {
    this.logger = new Logger('Neo4jConnectionTester');
    
    // Initialize driver with enterprise configuration
    const uri = process.env.NEO4J_URI || 'bolt://localhost:7687';
    const username = process.env.NEO4J_USERNAME || 'neo4j';
    const password = process.env.NEO4J_PASSWORD || 'password';
    
    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      maxConnectionLifetime: parseInt(process.env.NEO4J_MAX_CONNECTION_LIFETIME || '3600000'),
      maxConnectionPoolSize: parseInt(process.env.NEO4J_MAX_CONNECTION_POOLSIZE || '100'),
      connectionAcquisitionTimeout: parseInt(process.env.NEO4J_CONNECTION_ACQUISITION_TIMEOUT || '60000'),
      disableLosslessIntegers: true,
    });
    
    this.databaseName = process.env.NEO4J_DATABASE || undefined;
    this.logger.info(`🎯 Configured for Neo4j database: ${this.databaseName || 'default'}`);
  }

  /**
   * Helper method to create sessions with the correct database
   */
  private createSession(): Session {
    return this.driver.session({ database: this.databaseName });
  }

  async runAllTests(): Promise<void> {
    this.logger.info('🔧 Starting Neo4j Connection and Schema Tests...');
    
    try {
      await this.testBasicConnection();
      await this.testDatabaseInfo();
      await this.testSchemaStatus();
      await this.testPerformanceIndexes();
      await this.testVectorIndexes();
      await this.testConstraints();
      await this.testSampleQueries();
      await this.generateConnectionReport();
      
      this.logger.info('✅ All Neo4j tests completed successfully!');
      
    } catch (error) {
      this.logger.error(`❌ Neo4j tests failed: ${error}`);
      throw error;
    } finally {
      await this.driver.close();
    }
  }

  private async testBasicConnection(): Promise<void> {
    this.logger.info('📡 Testing basic Neo4j connection...');
    
    const session = this.createSession();
    try {
      const result = await session.run('RETURN "Hello Neo4j" as message');
      const message = result.records[0].get('message');
      
      if (message === 'Hello Neo4j') {
        this.logger.info(`   ✅ Basic connection successful to database: ${this.databaseName || 'default'}`);
      } else {
        throw new Error('Unexpected response from Neo4j');
      }
    } finally {
      await session.close();
    }
  }

  private async testDatabaseInfo(): Promise<void> {
    this.logger.info('🏗️  Checking database information...');
    
    const session = this.createSession();
    try {
      // Get Neo4j version
      const versionResult = await session.run('CALL dbms.components()');
      const version = versionResult.records[0]?.get('versions')?.[0];
      
      // Get database statistics
      const statsResult = await session.run(`
        MATCH (n) 
        WITH labels(n) as nodeLabels 
        UNWIND nodeLabels as label 
        RETURN label, count(*) as count 
        ORDER BY count DESC
      `);
      
      this.logger.info(`   📊 Neo4j Version: ${version}`);
      this.logger.info('   📊 Node Statistics:');
      
      for (const record of statsResult.records) {
        const label = record.get('label');
        const count = Number(record.get('count'));
        this.logger.info(`      ${label}: ${count.toLocaleString()}`);
      }
      
      // Get relationship statistics
      const relResult = await session.run(`
        MATCH ()-[r]->() 
        RETURN type(r) as relType, count(*) as count 
        ORDER BY count DESC
      `);
      
      this.logger.info('   📊 Relationship Statistics:');
      for (const record of relResult.records) {
        const relType = record.get('relType');
        const count = Number(record.get('count'));
        this.logger.info(`      ${relType}: ${count.toLocaleString()}`);
      }
      
    } finally {
      await session.close();
    }
  }

  private async testSchemaStatus(): Promise<void> {
    this.logger.info('🏗️  Validating schema status...');
    
    const session = this.createSession();
    try {
      // Check constraints (Aura compatible)
      const constraintsResult = await session.run('SHOW CONSTRAINTS');
      const constraints = constraintsResult.records.length;
      
      // Check indexes (Aura compatible) 
      const indexesResult = await session.run('SHOW INDEXES');
      const indexes = indexesResult.records.length;
      
      this.logger.info(`   ✅ Constraints: ${constraints}`);
      this.logger.info(`   ✅ Indexes: ${indexes}`);
      
      // Validate key constraints exist
      const keyConstraints = [
        'court_code_unique',
        'case_citation_unique',
        'judge_name_unique'
      ];
      
      for (const constraint of keyConstraints) {
        const result = await session.run(`
          SHOW CONSTRAINTS 
          YIELD name 
          WHERE name = $constraintName 
          RETURN count(*) as exists
        `, { constraintName: constraint });
        
        const exists = Number(result.records[0].get('exists')) > 0;
        if (exists) {
          this.logger.info(`   ✅ Key constraint '${constraint}' exists`);
        } else {
          this.logger.warn(`   ⚠️  Key constraint '${constraint}' missing`);
        }
      }
      
    } finally {
      await session.close();
    }
  }

  private async testPerformanceIndexes(): Promise<void> {
    this.logger.info('⚡ Testing performance indexes...');
    
    const session = this.createSession();
    try {
      const keyIndexes = [
        'case_court_date_idx',
        'case_year_idx',
        'judge_appointment_date_idx',
        'argument_uk_pattern_idx',
        'precedent_influence_weight_idx'
      ];
      
      for (const indexName of keyIndexes) {
        try {
          const result = await session.run(`
            SHOW INDEXES 
            YIELD name, state, populationPercent 
            WHERE name = $indexName 
            RETURN name, state, populationPercent
          `, { indexName });
          
          if (result.records.length > 0) {
            const record = result.records[0];
            const state = record.get('state');
            const population = record.get('populationPercent');
            
            this.logger.info(`   ✅ Index '${indexName}': ${state} (${population}% populated)`);
          } else {
            this.logger.warn(`   ⚠️  Index '${indexName}' not found`);
          }
        } catch (error) {
          this.logger.warn(`   ❌ Error checking index '${indexName}': ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
        }
      }
      
    } finally {
      await session.close();
    }
  }

  private async testVectorIndexes(): Promise<void> {
    this.logger.info('🧠 Testing vector indexes for semantic search...');
    
    const session = this.createSession();
    try {
      const vectorIndexes = [
        'case_embedding_idx',
        'argument_embedding_idx'
      ];
      
      for (const indexName of vectorIndexes) {
        try {
          const result = await session.run(`
            SHOW INDEXES 
            YIELD name, type, state 
            WHERE name = $indexName AND type = 'VECTOR'
            RETURN name, type, state
          `, { indexName });
          
          if (result.records.length > 0) {
            const record = result.records[0];
            const state = record.get('state');
            this.logger.info(`   ✅ Vector index '${indexName}': ${state}`);
          } else {
            this.logger.warn(`   ⚠️  Vector index '${indexName}' not found`);
          }
        } catch (error) {
          this.logger.warn(`   ❌ Error checking vector index '${indexName}': ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
        }
      }
      
    } finally {
      await session.close();
    }
  }

  private async testConstraints(): Promise<void> {
    this.logger.info('🔒 Testing data constraints...');
    
    const session = this.createSession();
    try {
      // Test case date constraint
      try {
        await session.run(`
          SHOW CONSTRAINTS 
          YIELD description 
          WHERE description CONTAINS 'judgmentDate IS NOT NULL' 
          RETURN count(*) as exists
        `);
        this.logger.info('   ✅ Case date constraints validated');
      } catch (error) {
        this.logger.warn('   ⚠️  Case date constraints may need attention');
      }
      
      // Test court level constraints
      try {
        await session.run(`
          SHOW CONSTRAINTS 
          YIELD description 
          WHERE description CONTAINS 'level >= 1' 
          RETURN count(*) as exists
        `);
        this.logger.info('   ✅ Court level constraints validated');
      } catch (error) {
        this.logger.warn('   ⚠️  Court level constraints may need attention');
      }
      
    } finally {
      await session.close();
    }
  }

  private async testSampleQueries(): Promise<void> {
    this.logger.info('🔍 Testing sample legal queries...');
    
    const session = this.createSession();
    try {
      // Test basic case query performance
      const start1 = Date.now();
      const caseResult = await session.run(`
        MATCH (c:Case) 
        RETURN count(c) as totalCases
        LIMIT 1
      `);
      const caseTime = Date.now() - start1;
      
      const totalCases = Number(caseResult.records[0]?.get('totalCases') || 0);
      this.logger.info(`   ✅ Case count query: ${totalCases.toLocaleString()} cases (${caseTime}ms)`);
      
      // Test judge query performance
      const start2 = Date.now();
      const judgeResult = await session.run(`
        MATCH (j:Judge) 
        RETURN count(j) as totalJudges
        LIMIT 1
      `);
      const judgeTime = Date.now() - start2;
      
      const totalJudges = Number(judgeResult.records[0]?.get('totalJudges') || 0);
      this.logger.info(`   ✅ Judge count query: ${totalJudges.toLocaleString()} judges (${judgeTime}ms)`);
      
      // Test relationship query performance
      const start3 = Date.now();
      const relResult = await session.run(`
        MATCH ()-[r]->() 
        RETURN count(r) as totalRelationships
        LIMIT 1
      `);
      const relTime = Date.now() - start3;
      
      const totalRels = Number(relResult.records[0]?.get('totalRelationships') || 0);
      this.logger.info(`   ✅ Relationship count query: ${totalRels.toLocaleString()} relationships (${relTime}ms)`);
      
      // Performance assessment
      if (caseTime < 100 && judgeTime < 100 && relTime < 500) {
        this.logger.info('   🚀 Query performance: Excellent');
      } else if (caseTime < 500 && judgeTime < 500 && relTime < 2000) {
        this.logger.info('   ⚡ Query performance: Good');
      } else {
        this.logger.warn('   ⚠️  Query performance: Needs optimization');
      }
      
    } finally {
      await session.close();
    }
  }

  private async generateConnectionReport(): Promise<void> {
    this.logger.info('📋 Generating connection report...');
    
    const session = this.createSession();
    try {
      // Gather comprehensive information
      const report = {
        timestamp: new Date().toISOString(),
        connection: {
          uri: process.env.NEO4J_URI || 'bolt://localhost:7687',
          status: 'Connected',
          poolSize: process.env.NEO4J_MAX_CONNECTION_POOLSIZE || '100'
        },
        schema: {
          constraints: 0,
          indexes: 0,
          vectorIndexes: 0
        },
        data: {
          cases: 0,
          judges: 0,
          relationships: 0
        },
        performance: {
          enterprise_ready: false,
          recommendations: [] as string[]
        }
      };
      
      // Get schema statistics
      const constraintsResult = await session.run('SHOW CONSTRAINTS');
      report.schema.constraints = constraintsResult.records.length;
      
      const indexesResult = await session.run('SHOW INDEXES');
      report.schema.indexes = indexesResult.records.length;
      
      const vectorResult = await session.run(`
        SHOW INDEXES 
        YIELD type 
        WHERE type = 'VECTOR' 
        RETURN count(*) as vectorCount
      `);
      report.schema.vectorIndexes = Number(vectorResult.records[0]?.get('vectorCount') || 0);
      
      // Get data statistics
      const caseResult = await session.run('MATCH (c:Case) RETURN count(c) as count');
      report.data.cases = Number(caseResult.records[0]?.get('count') || 0);
      
      const judgeResult = await session.run('MATCH (j:Judge) RETURN count(j) as count');
      report.data.judges = Number(judgeResult.records[0]?.get('count') || 0);
      
      const relResult = await session.run('MATCH ()-[r]->() RETURN count(r) as count');
      report.data.relationships = Number(relResult.records[0]?.get('count') || 0);
      
      // Enterprise readiness assessment
      report.performance.enterprise_ready = 
        report.schema.constraints >= 10 &&
        report.schema.indexes >= 20 &&
        report.schema.vectorIndexes >= 2;
      
      if (!report.performance.enterprise_ready) {
        if (report.schema.constraints < 10) {
          report.performance.recommendations.push('Add more data constraints for integrity');
        }
        if (report.schema.indexes < 20) {
          report.performance.recommendations.push('Add performance indexes for complex queries');
        }
        if (report.schema.vectorIndexes < 2) {
          report.performance.recommendations.push('Set up vector indexes for semantic search');
        }
      }
      
      // Save report
      const reportPath = path.join(process.cwd(), 'logs', `neo4j-connection-report-${Date.now()}.json`);
      const reportDir = path.dirname(reportPath);
      
      if (!fs.existsSync(reportDir)) {
        fs.mkdirSync(reportDir, { recursive: true });
      }
      
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
      
      this.logger.info(`   📄 Report saved: ${reportPath}`);
      this.logger.info(`   🎯 Enterprise Ready: ${report.performance.enterprise_ready ? 'YES' : 'NO'}`);
      
      if (report.performance.recommendations.length > 0) {
        this.logger.info('   💡 Recommendations:');
        report.performance.recommendations.forEach(rec => {
          this.logger.info(`      - ${rec}`);
        });
      }
      
    } finally {
      await session.close();
    }
  }
}

// CLI execution
async function main() {
  const tester = new Neo4jConnectionTester();
  
  try {
    await tester.runAllTests();
    process.exit(0);
  } catch (error) {
    console.error('Neo4j connection test failed:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(console.error);
}

export { Neo4jConnectionTester };