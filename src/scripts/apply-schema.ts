#!/usr/bin/env ts-node

/**
 * Apply Enterprise Neo4j Schema for LexNovus UK
 * Applies constraints and indexes optimized for 500K+ cases
 */

import * as dotenv from 'dotenv';
import neo4j, { Driver, Session } from 'neo4j-driver';
import { Logger } from '../utils/logger';
import * as fs from 'fs';
import * as path from 'path';

dotenv.config();

class SchemaApplicator {
  private driver: Driver;
  private logger: Logger;
  private databaseName: string | undefined;

  constructor() {
    this.logger = new Logger('SchemaApplicator');
    
    const uri = process.env.NEO4J_URI || 'bolt://localhost:7687';
    const username = process.env.NEO4J_USERNAME || 'neo4j';
    const password = process.env.NEO4J_PASSWORD || 'password';
    
    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      disableLosslessIntegers: true,
    });
    
    this.databaseName = process.env.NEO4J_DATABASE || undefined;
  }

  private createSession(): Session {
    return this.driver.session({ database: this.databaseName });
  }

  async applySchema(): Promise<void> {
    this.logger.info('🏗️  Applying LexNovus UK Enterprise Schema...');
    
    const schemaPath = path.join(__dirname, '../neo4j/schema-definitions.cypher');
    const schemaContent = fs.readFileSync(schemaPath, 'utf8');
    
    // Extract only valid Cypher commands (remove comments and unsupported calls)
    const commands = schemaContent
      .split('\n')
      .filter(line => line.trim() && !line.trim().startsWith('//') && !line.trim().startsWith('/*'))
      .filter(line => !line.includes('CALL db.createProperty'))
      .filter(line => !line.includes('CALL db.schema.visualization'))
      .filter(line => !line.includes('CALL db.indexes'))
      .filter(line => !line.includes('CALL db.constraints'))
      .join('\n')
      .split(';')
      .filter(cmd => cmd.trim())
      .map(cmd => cmd.trim() + ';');

    const session = this.createSession();
    let successCount = 0;
    let errorCount = 0;

    try {
      for (const command of commands) {
        try {
          this.logger.info(`   Executing: ${command.substring(0, 50)}...`);
          await session.run(command);
          successCount++;
        } catch (error) {
          if (error instanceof Error && (error instanceof Error ? error.message : String(error)).includes('already exists')) {
            this.logger.info('   ✅ Already exists, skipping');
            successCount++;
          } else {
            this.logger.error(`   ❌ Failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
            errorCount++;
          }
        }
      }
      
      this.logger.info('');
      this.logger.info(`✅ Schema application complete!`);
      this.logger.info(`   ✅ Successful: ${successCount}`);
      if (errorCount > 0) {
        this.logger.warn(`   ⚠️  Errors: ${errorCount}`);
      }
      
    } finally {
      await session.close();
    }
  }

  async validateSchema(): Promise<void> {
    this.logger.info('🔍 Validating applied schema...');
    
    const session = this.createSession();
    try {
      const constraintsResult = await session.run('SHOW CONSTRAINTS');
      const indexesResult = await session.run('SHOW INDEXES');
      
      this.logger.info(`   ✅ Constraints applied: ${constraintsResult.records.length}`);
      this.logger.info(`   ✅ Indexes applied: ${indexesResult.records.length}`);
      
    } finally {
      await session.close();
    }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }
}

async function main() {
  const logger = new Logger('LexNovus-Schema');
  
  try {
    logger.info('🚀 LexNovus UK - Neo4j Enterprise Schema Setup');
    logger.info('==============================================');
    
    const applicator = new SchemaApplicator();
    
    await applicator.applySchema();
    await applicator.validateSchema();
    
    logger.info('');
    logger.info('🎉 Schema ready for enterprise case import!');
    logger.info('Next step: npm run enterprise-import');
    
    await applicator.close();
    
  } catch (error) {
    logger.error(`❌ Schema setup failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(console.error);
}

export { SchemaApplicator };