#!/usr/bin/env ts-node

/**
 * Test XML Batch Import - Process 1000 random UK cases
 * Tests streaming XML-to-Neo4j pipeline for cost/performance analysis
 */

import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { parseString } from 'xml2js';
import neo4j, { Driver, Session } from 'neo4j-driver';
import { Logger } from '../utils/logger';

dotenv.config();

interface CaseData {
  id: string;
  neutralCitation: string;
  caseName: string;
  court: string;
  judgmentDate: Date;
  judges: string[];
  parties: {
    appellant?: string;
    respondent?: string;
  };
  summary?: string;
  legalAreas: string[];
}

interface ImportStats {
  totalFiles: number;
  processed: number;
  successful: number;
  failed: number;
  startTime: Date;
  endTime?: Date;
  avgProcessingTime: number;
  errors: Array<{file: string, error: string}>;
}

class XMLBatchImporter {
  private driver: Driver;
  private logger: Logger;
  private stats: ImportStats;

  constructor() {
    this.logger = new Logger('XMLBatchImporter');
    
    const uri = process.env.NEO4J_URI || 'bolt://localhost:7687';
    const username = process.env.NEO4J_USERNAME || 'neo4j';
    const password = process.env.NEO4J_PASSWORD || 'password';
    
    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      disableLosslessIntegers: true,
    });

    this.stats = {
      totalFiles: 0,
      processed: 0,
      successful: 0,
      failed: 0,
      startTime: new Date(),
      avgProcessingTime: 0,
      errors: []
    };
  }

  /**
   * Find 1000 random XML files from the rulings directory
   */
  async findRandomXMLFiles(count: number = 1000): Promise<string[]> {
    this.logger.info(`🔍 Finding ${count} random XML files...`);
    
    const allFiles: string[] = [];
    const rulingsDir = path.join(process.cwd(), 'rulings', 'smart-parallel-download');
    
    // Get all subdirectories
    const subdirs = fs.readdirSync(rulingsDir, { withFileTypes: true })
      .filter(dirent => dirent.isDirectory())
      .map(dirent => dirent.name)
      .filter(name => name.startsWith('pages-'));

    this.logger.info(`   Found ${subdirs.length} page directories`);

    // Collect XML files from each directory
    for (const subdir of subdirs) {
      const subdirPath = path.join(rulingsDir, subdir);
      try {
        const files = fs.readdirSync(subdirPath)
          .filter(file => file.endsWith('.xml'))
          .map(file => path.join(subdirPath, file));
        
        allFiles.push(...files);
        
        if (allFiles.length >= count * 2) break; // Get more than needed for random selection
      } catch (error) {
        this.logger.warn(`   Could not read directory ${subdir}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    // Random selection
    const shuffled = allFiles.sort(() => 0.5 - Math.random());
    const selected = shuffled.slice(0, count);
    
    this.logger.info(`   Selected ${selected.length} random XML files`);
    return selected;
  }

  /**
   * Parse XML file and extract case data
   */
  async parseXMLCase(filePath: string): Promise<CaseData | null> {
    try {
      const xmlContent = fs.readFileSync(filePath, 'utf-8');
      
      return new Promise<CaseData | null>((resolve, reject) => {
        parseString(xmlContent, { trim: true, explicitArray: false }, (err, result) => {
          if (err) {
            reject(err);
            return;
          }

          try {
            const doc = result?.html?.head || result?.judgment || result;
            const metadata = doc?.meta || {};
            const content = result?.html?.body || result?.content || '';

            // Extract basic metadata
            const neutralCitation = this.extractMetaValue(metadata, 'DC.identifier') || 
                                  path.basename(filePath, '.xml');
            
            const caseName = this.extractMetaValue(metadata, 'DC.title') || 
                           this.extractMetaValue(metadata, 'title') || 
                           'Unknown Case';

            const court = this.extractCourt(neutralCitation, filePath);
            const judgmentDate = this.extractDate(metadata) || new Date();
            const judges = this.extractJudges(content);
            const parties = this.extractParties(content);
            const summary = this.extractSummary(content);
            const legalAreas = this.extractLegalAreas(content);

            resolve({
              id: `case_${neutralCitation.replace(/[^a-zA-Z0-9]/g, '_')}`,
              neutralCitation,
              caseName,
              court,
              judgmentDate,
              judges,
              parties,
              summary,
              legalAreas
            });

          } catch (parseError) {
            reject(parseError);
          }
        });
      });

    } catch (error) {
      this.logger.warn(`Failed to parse ${path.basename(filePath)}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return null;
    }
  }

  /**
   * Import a batch of cases to Neo4j
   */
  async importBatch(cases: CaseData[]): Promise<void> {
    const session = this.driver.session();
    
    try {
      await session.executeWrite(async (tx) => {
        // Create cases
        for (const case_ of cases) {
          await tx.run(`
            MERGE (c:Case {neutralCitation: $neutralCitation})
            SET c.id = $id,
                c.caseName = $caseName,
                c.court = $court,
                c.judgmentDate = $judgmentDate,
                c.summary = $summary,
                c.legalAreas = $legalAreas,
                c.importedAt = datetime()
          `, {
            id: case_.id,
            neutralCitation: case_.neutralCitation,
            caseName: case_.caseName,
            court: case_.court,
            judgmentDate: neo4j.types.Date.fromStandardDate(case_.judgmentDate),
            summary: case_.summary || '',
            legalAreas: case_.legalAreas
          });

          // Create judges and relationships
          for (const judgeName of case_.judges) {
            await tx.run(`
              MERGE (j:Judge {name: $judgeName})
              WITH j
              MATCH (c:Case {neutralCitation: $neutralCitation})
              MERGE (j)-[:DECIDED {date: $judgmentDate}]->(c)
            `, {
              judgeName,
              neutralCitation: case_.neutralCitation,
              judgmentDate: neo4j.types.Date.fromStandardDate(case_.judgmentDate)
            });
          }

          // Create court if not exists
          await tx.run(`
            MERGE (court:Court {code: $court})
            SET court.name = $court
            WITH court
            MATCH (c:Case {neutralCitation: $neutralCitation})
            MERGE (c)-[:HEARD_IN]->(court)
          `, {
            court: case_.court,
            neutralCitation: case_.neutralCitation
          });
        }
      });

      this.logger.info(`   ✅ Imported batch of ${cases.length} cases`);

    } finally {
      await session.close();
    }
  }

  /**
   * Main test import process
   */
  async runTest(fileCount: number = 1000, batchSize: number = 50): Promise<void> {
    this.logger.info('🚀 Starting XML Batch Import Test');
    this.logger.info(`   Target: ${fileCount} files, Batch size: ${batchSize}`);

    try {
      // Find random XML files
      const xmlFiles = await this.findRandomXMLFiles(fileCount);
      this.stats.totalFiles = xmlFiles.length;

      if (xmlFiles.length === 0) {
        this.logger.error('❌ No XML files found!');
        return;
      }

      // Process in batches
      const batches: string[][] = [];
      for (let i = 0; i < xmlFiles.length; i += batchSize) {
        batches.push(xmlFiles.slice(i, i + batchSize));
      }

      this.logger.info(`   Processing ${batches.length} batches...`);

      for (let i = 0; i < batches.length; i++) {
        const batchStartTime = Date.now();
        this.logger.info(`📦 Processing batch ${i + 1}/${batches.length}...`);

        const batch = batches[i];
        const cases: CaseData[] = [];

        // Parse XML files in current batch
        for (const xmlFile of batch) {
          try {
            const caseData = await this.parseXMLCase(xmlFile);
            if (caseData) {
              cases.push(caseData);
              this.stats.successful++;
            } else {
              this.stats.failed++;
            }
            this.stats.processed++;
          } catch (error) {
            this.stats.failed++;
            this.stats.errors.push({
              file: path.basename(xmlFile),
              error: error instanceof Error ? error.message : 'Unknown error'
            });
            this.logger.warn(`   Failed: ${path.basename(xmlFile)}`);
          }
        }

        // Import batch to Neo4j
        if (cases.length > 0) {
          await this.importBatch(cases);
        }

        const batchTime = Date.now() - batchStartTime;
        this.stats.avgProcessingTime = ((this.stats.avgProcessingTime * i) + batchTime) / (i + 1);
        
        this.logger.info(`   Batch ${i + 1} completed: ${cases.length} cases in ${batchTime}ms`);
        
        // Progress update
        const progress = ((i + 1) / batches.length * 100).toFixed(1);
        this.logger.info(`   Progress: ${progress}% (${this.stats.processed}/${this.stats.totalFiles})`);
      }

      this.stats.endTime = new Date();
      await this.generateReport();

    } catch (error) {
      this.logger.error(`❌ Test failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      throw error;
    }
  }

  /**
   * Generate performance report
   */
  async generateReport(): Promise<void> {
    this.logger.info('');
    this.logger.info('📊 IMPORT TEST RESULTS');
    this.logger.info('========================');
    
    const duration = this.stats.endTime!.getTime() - this.stats.startTime.getTime();
    const casesPerSecond = (this.stats.successful / (duration / 1000)).toFixed(2);
    const successRate = ((this.stats.successful / this.stats.processed) * 100).toFixed(1);

    this.logger.info(`Total Files: ${this.stats.totalFiles}`);
    this.logger.info(`Processed: ${this.stats.processed}`);
    this.logger.info(`Successful: ${this.stats.successful}`);
    this.logger.info(`Failed: ${this.stats.failed}`);
    this.logger.info(`Success Rate: ${successRate}%`);
    this.logger.info(`Duration: ${(duration / 1000).toFixed(1)}s`);
    this.logger.info(`Speed: ${casesPerSecond} cases/second`);
    this.logger.info(`Avg Batch Time: ${this.stats.avgProcessingTime.toFixed(0)}ms`);

    if (this.stats.errors.length > 0 && this.stats.errors.length <= 10) {
      this.logger.info('');
      this.logger.info('Recent Errors:');
      this.stats.errors.slice(0, 10).forEach(error => {
        this.logger.warn(`   ${error.file}: ${error.error}`);
      });
    }

    // Estimate full import time
    const estimated368KTime = (368534 / parseFloat(casesPerSecond)) / 3600; // hours
    this.logger.info('');
    this.logger.info(`📈 PROJECTIONS FOR 368K CASES:`);
    this.logger.info(`   Estimated time: ${estimated368KTime.toFixed(1)} hours`);
    this.logger.info(`   Neo4j connections: ~${Math.ceil(estimated368KTime * 2)} hrs of usage`);
  }

  // Helper methods for XML parsing
  private extractMetaValue(metadata: any, key: string): string | null {
    if (!metadata) return null;
    
    const meta = Array.isArray(metadata) ? metadata : [metadata];
    for (const item of meta) {
      if (item?.$ && item.$.name === key) {
        return item.$.content || null;
      }
    }
    return null;
  }

  private extractCourt(neutralCitation: string, filePath: string): string {
    // Extract court from citation or file path
    const courtMatch = neutralCitation.match(/\[(UKSC|UKPC|EWCA|EWHC|EWFC|UKUT|UKFTT)/);
    if (courtMatch) return courtMatch[1];
    
    const pathMatch = filePath.match(/(uksc|ukpc|ewca|ewhc|ewfc|ukut|ukftt)/i);
    return pathMatch ? pathMatch[1].toUpperCase() : 'UNKNOWN';
  }

  private extractDate(metadata: any): Date | null {
    const dateStr = this.extractMetaValue(metadata, 'DC.date') || 
                   this.extractMetaValue(metadata, 'date');
    
    if (dateStr) {
      const date = new Date(dateStr);
      return isNaN(date.getTime()) ? null : date;
    }
    return null;
  }

  private extractJudges(content: any): string[] {
    // Simple extraction - look for common judge patterns
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    const judgeMatches = text.match(/(?:Lord|Lady|Mr|Mrs|Ms|Justice|J\.)\s+[A-Z][a-z]+/g) || [];
    return [...new Set(judgeMatches.slice(0, 5))]; // Max 5 unique judges
  }

  private extractParties(content: any): {appellant?: string, respondent?: string} {
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    const appellant = text.match(/Appellant[:\s]+([^,\n]+)/i)?.[1]?.trim();
    const respondent = text.match(/Respondent[:\s]+([^,\n]+)/i)?.[1]?.trim();
    
    return { appellant, respondent };
  }

  private extractSummary(content: any): string | undefined {
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    const summary = text.substring(0, 500).replace(/\s+/g, ' ').trim();
    return summary || undefined;
  }

  private extractLegalAreas(content: any): string[] {
    // Simple legal area extraction
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    const areas = [];
    
    if (text.match(/criminal|crime|sentence|conviction/i)) areas.push('Criminal');
    if (text.match(/civil|contract|tort|negligence/i)) areas.push('Civil');
    if (text.match(/family|divorce|custody|children/i)) areas.push('Family');
    if (text.match(/administrative|judicial review|public/i)) areas.push('Administrative');
    if (text.match(/commercial|business|company/i)) areas.push('Commercial');
    
    return areas.length > 0 ? areas : ['General'];
  }

  async close(): Promise<void> {
    await this.driver.close();
  }
}

async function main() {
  const logger = new Logger('XMLBatchTest');
  
  try {
    logger.info('🧪 LexNovus UK - XML Batch Import Test');
    logger.info('====================================');
    
    const importer = new XMLBatchImporter();
    
    // Test with 1000 random cases, batch size 50
    await importer.runTest(1000, 50);
    
    await importer.close();
    
    logger.info('');
    logger.info('🎉 Test completed successfully!');
    
  } catch (error) {
    logger.error(`❌ Test failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(console.error);
}

export { XMLBatchImporter };