import { UKCaseLawScraper } from '../scraper/uk-caselaw-scraper';
import { Logger } from '../utils/logger';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Targeted case collection to validate our system works correctly
 * Collects real UK cases and stores them in organized /rulings directory
 */
export class TestCaseCollector {
  private scraper: UKCaseLawScraper;
  private logger: Logger;
  private rulingsDir: string;

  constructor() {
    this.scraper = new UKCaseLawScraper();
    this.logger = new Logger('TestCaseCollector');
    this.rulingsDir = '/Users/helia/Documents/projects/lexnovus-uk/rulings';
  }

  async collectTestCases(): Promise<void> {
    this.logger.info('🏛️ Starting targeted UK case collection for validation...');
    
    const testPlan = [
      {
        court: 'uksc',
        displayName: 'Supreme Court',
        targetCases: 10,
        directory: 'uksc',
        recentOnly: true
      },
      {
        court: 'ewca-civ',
        displayName: 'Court of Appeal (Civil)',
        targetCases: 8,
        directory: 'ewca-civ',
        recentOnly: true
      },
      {
        court: 'ewca-crim',
        displayName: 'Court of Appeal (Criminal)', 
        targetCases: 5,
        directory: 'ewca-crim',
        recentOnly: true
      },
      {
        court: 'ewhc',
        displayName: 'High Court',
        targetCases: 12,
        directory: 'ewhc-kb',
        recentOnly: false // Get variety
      }
    ];

    let totalCollected = 0;
    const collectionReport: any = {
      startTime: new Date().toISOString(),
      courts: {},
      totalTargeted: 35,
      summary: {}
    };

    for (const plan of testPlan) {
      this.logger.info(`\\n📋 Collecting from ${plan.displayName}...`);
      
      try {
        const cases = await this.collectFromCourt(plan);
        totalCollected += cases.length;
        
        collectionReport.courts[plan.court] = {
          targeted: plan.targetCases,
          collected: cases.length,
          success_rate: ((cases.length / plan.targetCases) * 100).toFixed(1) + '%',
          cases: cases.map(c => ({
            citation: c.neutralCitation,
            name: c.caseName,
            date: c.judgmentDate.toISOString().split('T')[0],
            text_length: c.fullText.length,
            judges: c.judges.length,
            cases_cited: c.casesCited.length
          }))
        };

        this.logger.info(`✅ Collected ${cases.length}/${plan.targetCases} cases from ${plan.displayName}`);
        
      } catch (error) {
        this.logger.error(`❌ Failed to collect from ${plan.displayName}: ${error}`);
        collectionReport.courts[plan.court] = {
          error: error instanceof Error ? error.message : String(error) : 'Unknown error',
          collected: 0
        };
      }
    }

    // Generate collection report
    collectionReport.endTime = new Date().toISOString();
    collectionReport.totalCollected = totalCollected;
    collectionReport.overallSuccessRate = ((totalCollected / 35) * 100).toFixed(1) + '%';
    collectionReport.summary = {
      cases_per_court: Object.entries(collectionReport.courts).map(([court, data]: [string, any]) => 
        `${court}: ${data.collected || 0}`
      ).join(', '),
      average_text_length: this.calculateAverageTextLength(),
      total_judges_found: this.countUniqueJudges(),
      validation_status: totalCollected >= 20 ? 'PASS' : 'NEEDS_MORE_DATA'
    };

    // Save collection report
    const reportPath = path.join(this.rulingsDir, 'collection-report.json');
    fs.writeFileSync(reportPath, JSON.stringify(collectionReport, null, 2));

    this.logger.info(`\\n🎯 COLLECTION COMPLETE:`);
    this.logger.info(`📊 Total Cases: ${totalCollected}/35`);
    this.logger.info(`📈 Success Rate: ${collectionReport.overallSuccessRate}`);
    this.logger.info(`📋 Report saved to: ${reportPath}`);
    
    if (totalCollected >= 20) {
      this.logger.info(`\\n✅ VALIDATION READY: Sufficient cases collected for system testing`);
    } else {
      this.logger.warn(`\\n⚠️ Need more cases for proper validation (got ${totalCollected}, need 20+)`);
    }
  }

  private async collectFromCourt(plan: any): Promise<any[]> {
    const cases = [];
    
    // Get case URLs for this court
    const searchOptions: any = {
      court: plan.court,
      page: 1
    };

    // For recent cases, limit to last 2 years
    if (plan.recentOnly) {
      searchOptions.dateFrom = new Date('2022-01-01');
      searchOptions.dateTo = new Date();
    }

    try {
      // Get URLs from search
      const urls = await this.scraper.getCaseUrls(searchOptions);
      
      if (urls.length === 0) {
        this.logger.warn(`No URLs found for ${plan.displayName}`);
        return [];
      }

      this.logger.info(`Found ${urls.length} potential cases for ${plan.displayName}`);

      // Scrape up to target number of cases
      const maxCases = Math.min(plan.targetCases, urls.length);
      
      for (let i = 0; i < maxCases; i++) {
        const url = urls[i];
        this.logger.info(`  Scraping ${i + 1}/${maxCases}: ${url}`);
        
        try {
          const caseData = await this.scraper.scrapeCase(url);
          
          if (caseData && this.validateCaseData(caseData)) {
            // Save to appropriate directory
            await this.saveCaseToDirectory(caseData, plan.directory);
            cases.push(caseData);
            
            this.logger.info(`    ✅ ${caseData.neutralCitation} - ${caseData.fullText.length} chars`);
          } else {
            this.logger.warn(`    ⚠️ Invalid case data from ${url}`);
          }
          
        } catch (error) {
          this.logger.warn(`    ❌ Failed to scrape ${url}: ${error}`);
        }
      }
      
    } catch (error) {
      this.logger.error(`Search failed for ${plan.displayName}: ${error}`);
      return [];
    }

    return cases;
  }

  private validateCaseData(caseData: any): boolean {
    // Basic validation to ensure case data is usable
    return !!(
      caseData.neutralCitation &&
      caseData.caseName &&
      caseData.fullText &&
      caseData.fullText.length > 1000 && // Minimum content length
      caseData.judges &&
      caseData.court
    );
  }

  private async saveCaseToDirectory(caseData: any, courtDir: string): Promise<void> {
    // Create safe filename
    const safeFileName = caseData.neutralCitation
      .replace(/[\\[\\]]/g, '')  // Remove brackets
      .replace(/\\s+/g, '_')     // Replace spaces with underscores
      .replace(/[^a-zA-Z0-9_-]/g, ''); // Remove special chars

    const fileName = `${safeFileName}.json`;
    const rawPath = path.join(this.rulingsDir, courtDir, 'raw', fileName);

    // Ensure directory exists
    const rawDir = path.dirname(rawPath);
    if (!fs.existsSync(rawDir)) {
      fs.mkdirSync(rawDir, { recursive: true });
    }

    // Save raw case data
    const caseToSave = {
      ...caseData,
      scrapedAt: new Date().toISOString(),
      sourceDirectory: courtDir,
      validation: {
        hasContent: caseData.fullText.length > 1000,
        hasJudges: caseData.judges.length > 0,
        hasCitations: caseData.casesCited.length > 0,
        hasMetadata: !!(caseData.neutralCitation && caseData.caseName)
      }
    };

    fs.writeFileSync(rawPath, JSON.stringify(caseToSave, null, 2));
  }

  private calculateAverageTextLength(): number {
    // Calculate average from all saved cases
    let totalLength = 0;
    let caseCount = 0;

    const courts = ['uksc', 'ewca-civ', 'ewca-crim', 'ewhc-kb'];
    
    for (const court of courts) {
      const rawDir = path.join(this.rulingsDir, court, 'raw');
      if (fs.existsSync(rawDir)) {
        const files = fs.readdirSync(rawDir).filter(f => f.endsWith('.json'));
        
        for (const file of files) {
          try {
            const caseData = JSON.parse(fs.readFileSync(path.join(rawDir, file), 'utf8'));
            totalLength += caseData.fullText?.length || 0;
            caseCount++;
          } catch (error) {
            // Skip invalid files
          }
        }
      }
    }

    return caseCount > 0 ? Math.round(totalLength / caseCount) : 0;
  }

  private countUniqueJudges(): number {
    const allJudges = new Set<string>();
    const courts = ['uksc', 'ewca-civ', 'ewca-crim', 'ewhc-kb'];
    
    for (const court of courts) {
      const rawDir = path.join(this.rulingsDir, court, 'raw');
      if (fs.existsSync(rawDir)) {
        const files = fs.readdirSync(rawDir).filter(f => f.endsWith('.json'));
        
        for (const file of files) {
          try {
            const caseData = JSON.parse(fs.readFileSync(path.join(rawDir, file), 'utf8'));
            if (caseData.judges && Array.isArray(caseData.judges)) {
              caseData.judges.forEach((judge: string) => allJudges.add(judge));
            }
          } catch (error) {
            // Skip invalid files
          }
        }
      }
    }

    return allJudges.size;
  }

  async generateValidationReport(): Promise<void> {
    this.logger.info('\\n📋 Generating detailed validation report...');
    
    const report = {
      timestamp: new Date().toISOString(),
      directory_structure: this.analyzeDirctoryStructure(),
      data_quality: await this.analyzeDataQuality(),
      neo4j_readiness: this.assessNeo4jReadiness(),
      recommendations: [] as string[]
    };

    // Add recommendations based on findings
    if (report.data_quality.average_text_length < 50000) {
      report.recommendations.push('Consider collecting longer judgments for better AI analysis');
    }
    
    if (report.data_quality.unique_judges < 20) {
      report.recommendations.push('Collect more cases to increase judge diversity');
    }

    if (report.data_quality.cases_with_citations_pct < 80) {
      report.recommendations.push('Focus on cases with more legal citations for precedent analysis');
    }

    const reportPath = path.join(this.rulingsDir, 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    
    this.logger.info(`✅ Validation report saved to: ${reportPath}`);
  }

  private analyzeDirctoryStructure(): any {
    const structure: any = {};
    const courts = ['uksc', 'ewca-civ', 'ewca-crim', 'ewhc-kb', 'ewhc-ch', 'ewhc-fam'];
    
    for (const court of courts) {
      const rawDir = path.join(this.rulingsDir, court, 'raw');
      const processedDir = path.join(this.rulingsDir, court, 'processed');
      
      structure[court] = {
        raw_files: fs.existsSync(rawDir) ? fs.readdirSync(rawDir).filter(f => f.endsWith('.json')).length : 0,
        processed_files: fs.existsSync(processedDir) ? fs.readdirSync(processedDir).filter(f => f.endsWith('.json')).length : 0,
        directories_exist: {
          raw: fs.existsSync(rawDir),
          processed: fs.existsSync(processedDir)
        }
      };
    }
    
    return structure;
  }

  private async analyzeDataQuality(): Promise<any> {
    const analysis = {
      total_cases: 0,
      average_text_length: 0,
      unique_judges: 0,
      total_citations: 0,
      cases_with_citations: 0,
      cases_with_citations_pct: 0,
      courts_represented: 0,
      date_range: { earliest: null as string | null, latest: null as string | null },
      validation_scores: [] as any[]
    };

    const allJudges = new Set<string>();
    const allDates: Date[] = [];
    let totalTextLength = 0;
    let totalCitations = 0;

    const courts = ['uksc', 'ewca-civ', 'ewca-crim', 'ewhc-kb', 'ewhc-ch', 'ewhc-fam'];
    let courtsWithCases = 0;
    
    for (const court of courts) {
      const rawDir = path.join(this.rulingsDir, court, 'raw');
      if (fs.existsSync(rawDir)) {
        const files = fs.readdirSync(rawDir).filter(f => f.endsWith('.json'));
        
        if (files.length > 0) {
          courtsWithCases++;
          
          for (const file of files) {
            try {
              const caseData = JSON.parse(fs.readFileSync(path.join(rawDir, file), 'utf8'));
              
              analysis.total_cases++;
              totalTextLength += caseData.fullText?.length || 0;
              
              if (caseData.judges && Array.isArray(caseData.judges)) {
                caseData.judges.forEach((judge: string) => allJudges.add(judge));
              }
              
              if (caseData.casesCited && Array.isArray(caseData.casesCited)) {
                totalCitations += caseData.casesCited.length;
                if (caseData.casesCited.length > 0) {
                  analysis.cases_with_citations++;
                }
              }
              
              if (caseData.judgmentDate) {
                allDates.push(new Date(caseData.judgmentDate));
              }
              
              if (caseData.validation) {
                analysis.validation_scores.push(caseData.validation);
              }
              
            } catch (error) {
              // Skip invalid files
            }
          }
        }
      }
    }

    analysis.average_text_length = analysis.total_cases > 0 ? Math.round(totalTextLength / analysis.total_cases) : 0;
    analysis.unique_judges = allJudges.size;
    analysis.total_citations = totalCitations;
    analysis.cases_with_citations_pct = analysis.total_cases > 0 ? 
      Math.round((analysis.cases_with_citations / analysis.total_cases) * 100) : 0;
    analysis.courts_represented = courtsWithCases;

    if (allDates.length > 0) {
      allDates.sort((a, b) => a.getTime() - b.getTime());
      analysis.date_range.earliest = allDates[0].toISOString().split('T')[0];
      analysis.date_range.latest = allDates[allDates.length - 1].toISOString().split('T')[0];
    }

    return analysis;
  }

  private assessNeo4jReadiness(): any {
    return {
      has_cases: this.analyzeDirctoryStructure(),
      relationship_potential: {
        judge_case_relationships: 'Ready - judge names extracted',
        precedent_relationships: 'Ready - case citations extracted',  
        court_hierarchy: 'Ready - court types identified',
        argument_relationships: 'Pending - requires AI processing'
      },
      next_steps: [
        'Run AI extraction on collected cases',
        'Generate Neo4j import scripts',
        'Create graph schema and constraints',
        'Import cases and build relationships'
      ]
    };
  }
}

// CLI runner
if (require.main === module) {
  async function main() {
    const collector = new TestCaseCollector();
    
    try {
      // Collect test cases
      await collector.collectTestCases();
      
      // Generate validation report
      await collector.generateValidationReport();
      
      console.log('\\n🎉 Case collection and validation complete!');
      console.log('📁 Check /rulings directory for collected cases');
      console.log('📋 Review collection-report.json and validation-report.json');
      
    } catch (error) {
      console.error('\\n❌ Collection failed:', error instanceof Error ? error.message : String(error) : error);
      process.exit(1);
    }
  }

  main();
}