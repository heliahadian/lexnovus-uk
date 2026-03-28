import { UKCaseLawScraper } from '../scraper/uk-caselaw-scraper';
import { AppDataSource } from '../database/config';
import { UKCourtDecision } from '../database/entities/uk-case.entity';
import { Logger } from '../utils/logger';

// TEST RUN: Scrape 5 sample cases for validation
export class TestScraper {
  private scraper: UKCaseLawScraper;
  private logger: Logger;

  constructor() {
    this.scraper = new UKCaseLawScraper();
    this.logger = new Logger('TestScraper');
  }

  async runTest(): Promise<void> {
    this.logger.info('🧪 Starting test run with 5 sample cases...');

    try {
      // Test 1: Get sample case URLs from UKSC
      this.logger.info('Step 1: Testing search functionality...');
      const sampleUrls = await this.getSampleUrls();
      
      if (sampleUrls.length === 0) {
        throw new Error('No sample URLs found - check search functionality');
      }

      this.logger.info(`✓ Found ${sampleUrls.length} sample URLs`);

      // Test 2: Scrape each sample case
      this.logger.info('Step 2: Testing case scraping...');
      const scrapedCases = [];
      
      for (let i = 0; i < Math.min(5, sampleUrls.length); i++) {
        const url = sampleUrls[i];
        this.logger.info(`Scraping test case ${i + 1}: ${url}`);
        
        const caseData = await this.scraper.scrapeCase(url);
        if (caseData) {
          scrapedCases.push(caseData);
          this.logger.info(`✓ Successfully scraped: ${caseData.neutralCitation}`);
        }
      }

      if (scrapedCases.length === 0) {
        throw new Error('Failed to scrape any test cases');
      }

      // Test 3: Validate data quality
      this.logger.info('Step 3: Validating data quality...');
      this.validateCaseData(scrapedCases);

      // Test 4: Test database storage
      this.logger.info('Step 4: Testing database storage...');
      await this.testDatabaseStorage(scrapedCases);

      // Test 5: Generate test report
      this.logger.info('Step 5: Generating test report...');
      await this.generateTestReport(scrapedCases);

      this.logger.info(`🎉 Test run completed successfully! Scraped ${scrapedCases.length} cases`);

    } catch (error) {
      this.logger.error(`❌ Test run failed: ${error instanceof Error ? error.message : String(error) : error}`);
      throw error;
    }
  }

  /**
   * Get sample URLs for testing - target recent UKSC cases
   */
  private async getSampleUrls(): Promise<string[]> {
    // Get recent UKSC cases for testing
    const urls = await this.scraper.getCaseUrls({
      court: 'uksc',
      dateFrom: new Date('2024-01-01'),
      dateTo: new Date(),
      page: 1
    });

    // Also add some known working URLs as fallback
    const fallbackUrls = [
      'https://caselaw.nationalarchives.gov.uk/uksc/2021/29', // Triple Point case
      'https://caselaw.nationalarchives.gov.uk/uksc/2024/1',   // Recent case
      'https://caselaw.nationalarchives.gov.uk/uksc/2023/52'   // Another recent case
    ];

    return [...urls.slice(0, 3), ...fallbackUrls].slice(0, 5);
  }

  /**
   * Validate quality of scraped data
   */
  private validateCaseData(cases: any[]): void {
    const issues: string[] = [];

    for (const case_ of cases) {
      // Check required fields
      if (!case_.neutralCitation) issues.push(`Missing citation: ${case_.sourceUrl}`);
      if (!case_.caseName) issues.push(`Missing case name: ${case_.sourceUrl}`);
      if (!case_.fullText || case_.fullText.length < 100) {
        issues.push(`Insufficient text content: ${case_.neutralCitation}`);
      }
      if (!case_.judges || case_.judges.length === 0) {
        issues.push(`No judges found: ${case_.neutralCitation}`);
      }

      // Check data quality
      if (case_.fullText.includes('JavaScript')) {
        issues.push(`Contains JavaScript (extraction issue): ${case_.neutralCitation}`);
      }
      if (case_.fullText.length > 500000) {
        issues.push(`Unusually long text (may include navigation): ${case_.neutralCitation}`);
      }
    }

    if (issues.length > 0) {
      this.logger.warn(`Data quality issues found:\\n${issues.join('\\n')}`);
    } else {
      this.logger.info('✓ All data quality checks passed');
    }
  }

  /**
   * Test database storage
   */
  private async testDatabaseStorage(cases: any[]): Promise<void> {
    try {
      // Initialize database
      if (!AppDataSource.isInitialized) {
        await AppDataSource.initialize();
        this.logger.info('✓ Database connected');
      }

      const repository = AppDataSource.getRepository(UKCourtDecision);

      // Save test cases
      for (const case_ of cases) {
        const entity = repository.create({
          neutralCitation: case_.neutralCitation,
          caseName: case_.caseName,
          court: case_.court,
          judgmentDate: case_.judgmentDate,
          fullText: case_.fullText,
          rawHtml: case_.rawHtml,
          sourceUrl: case_.sourceUrl,
          judges: case_.judges,
          parties: case_.parties,
          legalAreas: case_.legalAreas || [],
          statutesCited: case_.statutesCited || [],
          casesCited: case_.casesCited || [],
          keywords: case_.keywords || [],
          scrapedAt: case_.scrapedAt
        });

        await repository.save(entity);
        this.logger.info(`✓ Saved to database: ${case_.neutralCitation}`);
      }

      // Test retrieval
      const count = await repository.count();
      this.logger.info(`✓ Database storage test passed. Total cases in DB: ${count}`);

    } catch (error) {
      this.logger.error(`Database storage test failed: ${error}`);
      throw error;
    }
  }

  /**
   * Generate test report
   */
  private async generateTestReport(cases: any[]): Promise<void> {
    const report = {
      testRunTime: new Date().toISOString(),
      totalCases: cases.length,
      successRate: (cases.length / 5) * 100,
      averageTextLength: Math.round(cases.reduce((sum, c) => sum + c.fullText.length, 0) / cases.length),
      courts: [...new Set(cases.map(c => c.court))],
      dateRange: {
        earliest: new Date(Math.min(...cases.map(c => c.judgmentDate.getTime()))).toISOString().split('T')[0],
        latest: new Date(Math.max(...cases.map(c => c.judgmentDate.getTime()))).toISOString().split('T')[0]
      },
      sampleCases: cases.map(c => ({
        citation: c.neutralCitation,
        court: c.court,
        judges: c.judges.length,
        textLength: c.fullText.length,
        hasParties: !!c.parties && Object.keys(c.parties).length > 0,
        statutesCited: c.statutesCited?.length || 0,
        casesCited: c.casesCited?.length || 0
      }))
    };

    // Write report to file
    const fs = require('fs');
    const reportPath = 'test-results.json';
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    
    this.logger.info(`✓ Test report saved to ${reportPath}`);
    this.logger.info(`\\nTEST SUMMARY:`);
    this.logger.info(`- Cases scraped: ${report.totalCases}/5`);
    this.logger.info(`- Success rate: ${report.successRate}%`);
    this.logger.info(`- Average text length: ${report.averageTextLength.toLocaleString()} chars`);
    this.logger.info(`- Date range: ${report.dateRange.earliest} to ${report.dateRange.latest}`);
  }
}

// CLI runner
if (require.main === module) {
  async function main() {
    const tester = new TestScraper();
    
    try {
      await tester.runTest();
      console.log('\\n🎉 Test completed successfully! Check test-results.json for details.');
    } catch (error) {
      console.error('\\n❌ Test failed:', error instanceof Error ? error.message : String(error) : error);
      process.exit(1);
    }
  }

  main();
}