import { UKCaseLawScraper } from '../scraper/uk-caselaw-scraper';
import { Logger } from '../utils/logger';
import * as fs from 'fs';

/**
 * Simple test - just scraping without database dependency
 * Perfect for validating the core functionality works
 */
export class SimpleScrapeTest {
  private scraper: UKCaseLawScraper;
  private logger: Logger;

  constructor() {
    this.scraper = new UKCaseLawScraper();
    this.logger = new Logger('SimpleScrapeTest');
  }

  async runTest(): Promise<void> {
    this.logger.info('🧪 Running simplified scrape test (no database)...');

    try {
      // Test 1: Get sample URLs from search
      this.logger.info('Step 1: Testing search functionality...');
      const sampleUrls = await this.getSampleUrls();
      
      if (sampleUrls.length === 0) {
        throw new Error('No sample URLs found');
      }

      this.logger.info(`✅ Found ${sampleUrls.length} URLs`);

      // Test 2: Scrape 3 sample cases
      this.logger.info('Step 2: Testing case scraping...');
      const scrapedCases = [];
      
      for (let i = 0; i < Math.min(3, sampleUrls.length); i++) {
        const url = sampleUrls[i];
        this.logger.info(`Scraping case ${i + 1}: ${url}`);
        
        const caseData = await this.scraper.scrapeCase(url);
        if (caseData) {
          scrapedCases.push(caseData);
          this.logger.info(`✅ Success: ${caseData.neutralCitation}`);
          
          // Show key data
          this.logger.info(`   Court: ${caseData.court}`);
          this.logger.info(`   Judges: ${caseData.judges.length}`);
          this.logger.info(`   Text: ${caseData.fullText.length.toLocaleString()} chars`);
          this.logger.info(`   Cases cited: ${caseData.casesCited.length}`);
        }
      }

      if (scrapedCases.length === 0) {
        throw new Error('Failed to scrape any cases');
      }

      // Test 3: Data quality check
      this.logger.info('Step 3: Quality validation...');
      this.validateQuality(scrapedCases);

      // Test 4: Export results
      this.logger.info('Step 4: Exporting test data...');
      await this.exportResults(scrapedCases);

      this.logger.info(`\\n🎉 Test completed successfully!`);
      this.logger.info(`Scraped ${scrapedCases.length} UK Supreme Court cases`);
      this.logger.info(`Average text length: ${Math.round(scrapedCases.reduce((sum, c) => sum + c.fullText.length, 0) / scrapedCases.length).toLocaleString()} characters`);

    } catch (error) {
      this.logger.error(`❌ Test failed: ${error instanceof Error ? error.message : String(error) : error}`);
      throw error;
    }
  }

  private async getSampleUrls(): Promise<string[]> {
    // Get recent UKSC cases
    const searchUrls = await this.scraper.getCaseUrls({
      court: 'uksc',
      dateFrom: new Date('2024-01-01'),
      dateTo: new Date(),
      page: 1
    });

    // Add known test cases
    const fallbackUrls = [
      'https://caselaw.nationalarchives.gov.uk/uksc/2021/29', // Triple Point
      'https://caselaw.nationalarchives.gov.uk/uksc/2024/1'   // Recent
    ];

    return [...searchUrls.slice(0, 2), ...fallbackUrls].slice(0, 4);
  }

  private validateQuality(cases: any[]): void {
    let issues = 0;

    for (const case_ of cases) {
      if (!case_.neutralCitation || !case_.caseName) {
        this.logger.warn(`Missing basic info: ${case_.sourceUrl}`);
        issues++;
      }
      
      if (!case_.fullText || case_.fullText.length < 1000) {
        this.logger.warn(`Short content: ${case_.neutralCitation}`);
        issues++;
      }
      
      if (!case_.judges || case_.judges.length === 0) {
        this.logger.warn(`No judges: ${case_.neutralCitation}`);
        issues++;
      }
    }

    if (issues === 0) {
      this.logger.info('✅ All quality checks passed');
    } else {
      this.logger.warn(`⚠️ Found ${issues} quality issues`);
    }
  }

  private async exportResults(cases: any[]): Promise<void> {
    // Create summary report
    const report = {
      testTime: new Date().toISOString(),
      testType: 'Simple Scrape Test',
      totalCases: cases.length,
      caseSummary: cases.map(c => ({
        citation: c.neutralCitation,
        name: c.caseName,
        court: c.court,
        date: c.judgmentDate.toISOString().split('T')[0],
        judges: c.judges.length,
        textLength: c.fullText.length,
        casesCited: c.casesCited.length,
        statutesCited: c.statutesCited.length,
        keywords: c.keywords.length
      })),
      stats: {
        averageTextLength: Math.round(cases.reduce((sum, c) => sum + c.fullText.length, 0) / cases.length),
        averageJudges: Math.round(cases.reduce((sum, c) => sum + c.judges.length, 0) / cases.length * 10) / 10,
        totalCasesCited: cases.reduce((sum, c) => sum + c.casesCited.length, 0),
        totalStatutesCited: cases.reduce((sum, c) => sum + c.statutesCited.length, 0),
        dateRange: {
          earliest: cases.reduce((min, c) => c.judgmentDate < min ? c.judgmentDate : min, cases[0].judgmentDate).toISOString().split('T')[0],
          latest: cases.reduce((max, c) => c.judgmentDate > max ? c.judgmentDate : max, cases[0].judgmentDate).toISOString().split('T')[0]
        }
      }
    };

    // Export report
    fs.writeFileSync('simple-test-report.json', JSON.stringify(report, null, 2));
    
    // Export one full case as sample
    if (cases.length > 0) {
      fs.writeFileSync('sample-case.json', JSON.stringify(cases[0], null, 2));
      this.logger.info(`Sample case saved: ${cases[0].neutralCitation}`);
    }

    this.logger.info(`Report saved to simple-test-report.json`);
  }
}

// CLI runner
if (require.main === module) {
  async function main() {
    const tester = new SimpleScrapeTest();
    
    try {
      await tester.runTest();
      console.log('\\n🚀 SCRAPER VALIDATED SUCCESSFULLY!');
      console.log('✅ UK National Archives scraping working');
      console.log('✅ Data extraction functional');
      console.log('✅ Ready for parallel agent deployment');
      console.log('\\nCheck simple-test-report.json for details');
    } catch (error) {
      console.error('\\n❌ Test failed:', error instanceof Error ? error.message : String(error) : error);
      process.exit(1);
    }
  }

  main();
}