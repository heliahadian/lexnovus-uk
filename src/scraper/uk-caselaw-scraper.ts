import axios from 'axios';
import * as cheerio from 'cheerio';
import Bottleneck from 'bottleneck';
import { UKCase, UKCourt, ScrapingOptions, ScrapingStats, ScrapingError } from './types';
import { Logger } from '../utils/logger';

export class UKCaseLawScraper {
  private readonly baseUrl = 'https://caselaw.nationalarchives.gov.uk';
  private readonly limiter: Bottleneck;
  private readonly logger: Logger;
  private stats: ScrapingStats;

  constructor() {
    // Rate limit: 2 requests per second to avoid being blocked
    this.limiter = new Bottleneck({
      minTime: parseInt(process.env.SCRAPE_RATE_LIMIT || '500'),
      maxConcurrent: parseInt(process.env.SCRAPE_MAX_CONCURRENT || '2')
    });

    this.logger = new Logger('UKCaseLawScraper');
    this.stats = {
      totalScraped: 0,
      successCount: 0,
      errorCount: 0,
      startTime: new Date(),
      errors: []
    };
  }

  /**
   * Get list of case URLs from search results
   */
  async getCaseUrls(options: ScrapingOptions): Promise<string[]> {
    const searchUrl = `${this.baseUrl}/judgments/search`;
    const params = new URLSearchParams();

    if (options.court) params.append('court', options.court);
    if (options.dateFrom) params.append('from', this.formatDate(options.dateFrom));
    if (options.dateTo) params.append('to', this.formatDate(options.dateTo));
    if (options.page) params.append('page', String(options.page));
    if (options.query) params.append('q', options.query);

    const url = `${searchUrl}?${params.toString()}`;
    this.logger.info(`Fetching search page: ${url}`);

    try {
      const html = await this.limiter.schedule(() => this.fetchHtml(url));
      return this.extractCaseUrls(html);
    } catch (error) {
      this.logger.error(`Failed to fetch search results: ${error}`);
      return [];
    }
  }

  /**
   * Extract case URLs from search results HTML
   */
  private extractCaseUrls(html: string): string[] {
    const $ = cheerio.load(html);
    const urls: string[] = [];

    // Look for judgment links - adjust selectors based on actual site structure
    $('a[href*="/"]').each((_, element) => {
      const href = $(element).attr('href');
      if (href && this.isJudgmentUrl(href)) {
        const fullUrl = href.startsWith('http') ? href : `${this.baseUrl}${href}`;
        if (!urls.includes(fullUrl)) {
          urls.push(fullUrl);
        }
      }
    });

    this.logger.info(`Found ${urls.length} case URLs`);
    return urls;
  }

  /**
   * Check if URL points to a judgment
   */
  private isJudgmentUrl(href: string): boolean {
    const judgmentPatterns = [
      '/uksc/',
      '/ewca/civ/',
      '/ewca/crim/',
      '/ewhc/',
      '/ukut/',
      '/ukftt/'
    ];
    return judgmentPatterns.some(pattern => href.includes(pattern));
  }

  /**
   * Scrape a single case - extract all essential data
   */
  async scrapeCase(url: string): Promise<UKCase | null> {
    this.logger.info(`Scraping case: ${url}`);

    try {
      const html = await this.limiter.schedule(() => this.fetchHtml(url));
      const case_ = this.extractCaseData(html, url);
      
      this.stats.successCount++;
      this.logger.info(`✓ Scraped: ${case_.neutralCitation}`);
      
      return case_;
    } catch (error) {
      this.handleScrapingError(url, error);
      return null;
    }
  }

  /**
   * Extract case data from HTML
   */
  private extractCaseData(html: string, url: string): UKCase {
    const $ = cheerio.load(html);

    // Remove navigation, scripts, ads - keep only judgment content
    $('nav, header, footer, script, style, .sidebar, .navigation, .breadcrumb').remove();
    
    const fullText = this.extractFullText($);
    const neutralCitation = this.extractNeutralCitation($, url);
    const caseName = this.extractCaseName($);
    const court = this.extractCourt(url);
    const judgmentDate = this.extractJudgmentDate($);
    const judges = this.extractJudges($);
    const parties = this.extractParties($);
    const statutesCited = this.extractStatutesCited(fullText);
    const casesCited = this.extractCasesCited(fullText);
    const keywords = this.extractKeywords(fullText);

    return {
      neutralCitation,
      caseName,
      court,
      judgmentDate,
      fullText,
      rawHtml: html,
      sourceUrl: url,
      judges,
      parties,
      legalAreas: [], // Will be populated by AI extraction
      statutesCited,
      casesCited,
      keywords,
      scrapedAt: new Date()
    };
  }

  /**
   * Extract full text of judgment
   */
  private extractFullText($: cheerio.CheerioAPI): string {
    // Try common selectors for judgment content
    const contentSelectors = [
      '.judgment-body',
      '.judgment-text',
      'main',
      '.content',
      'article'
    ];

    for (const selector of contentSelectors) {
      const content = $(selector).text();
      if (content && content.length > 1000) {
        return content.replace(/\\s+/g, ' ').trim();
      }
    }

    // Fallback: get all text from body
    return $('body').text().replace(/\s+/g, ' ').trim();
  }

  /**
   * Extract neutral citation [YYYY] COURT NUM
   */
  private extractNeutralCitation($: cheerio.CheerioAPI, url: string): string {
    const citationPattern = /\[\d{4}\]\s+[A-Z]+(?:\s+(?:Civ|Crim|Ch|KB|Fam|Admin))?\s*\d+/;

    // Try page title and headers
    const titleText = $('h1, title, .citation').text();
    const match = titleText.match(citationPattern);
    if (match) return match[0];

    // Construct from URL pattern
    const urlMatch = url.match(/\/(uksc|ewca|ewhc|ukut|ukftt)\/(?:(civ|crim|ch|kb|fam|admin)\/)?(?:(\d{4})\/)?(\d+)/i);
    if (urlMatch) {
      const court = urlMatch[1].toUpperCase();
      const division = urlMatch[2] ? ` ${urlMatch[2].charAt(0).toUpperCase() + urlMatch[2].slice(1)}` : '';
      const year = urlMatch[3] || new Date().getFullYear();
      const number = urlMatch[4];
      return `[${year}] ${court}${division} ${number}`;
    }

    return `Unknown-${Date.now()}`; // Fallback
  }

  /**
   * Extract case name
   */
  private extractCaseName($: cheerio.CheerioAPI): string {
    const title = $('h1').first().text().trim();
    // Remove citation and clean up
    return title.replace(/\[\d{4}\].*$/, '').trim() || 'Unknown Case Name';
  }

  /**
   * Extract court from URL
   */
  private extractCourt(url: string): UKCourt {
    if (url.includes('/uksc/')) return UKCourt.UKSC;
    if (url.includes('/ewca/civ')) return UKCourt.EWCA_CIV;
    if (url.includes('/ewca/crim')) return UKCourt.EWCA_CRIM;
    if (url.includes('/ewhc/kb')) return UKCourt.EWHC_KB;
    if (url.includes('/ewhc/ch')) return UKCourt.EWHC_CH;
    if (url.includes('/ewhc/fam')) return UKCourt.EWHC_FAM;
    if (url.includes('/ewhc/admin')) return UKCourt.EWHC_ADMIN;
    if (url.includes('/ukut/')) return UKCourt.UKUT;
    if (url.includes('/ukftt/')) return UKCourt.UKFTT;
    
    return UKCourt.EWHC_KB; // Default fallback
  }

  /**
   * Extract judgment date
   */
  private extractJudgmentDate($: cheerio.CheerioAPI): Date {
    // Try meta tag
    const metaDate = $('meta[name="date"], meta[property="date"]').attr('content');
    if (metaDate) {
      const parsed = new Date(metaDate);
      if (!isNaN(parsed.getTime())) return parsed;
    }

    // Try common date elements
    const dateSelectors = ['.date', 'time', '.judgment-date', '.handed-down'];
    for (const selector of dateSelectors) {
      const dateText = $(selector).first().text();
      if (dateText) {
        const parsed = new Date(dateText);
        if (!isNaN(parsed.getTime())) return parsed;
      }
    }

    return new Date(); // Fallback to current date
  }

  /**
   * Extract judge names
   */
  private extractJudges($: cheerio.CheerioAPI): string[] {
    const judges: string[] = [];
    const text = $('body').text();

    // UK judge title patterns
    const judgePatterns = [
      /Lord\s+(?:Justice\s+)?[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?/g,
      /Lady\s+(?:Justice\s+)?[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?/g,
      /(?:Mr|Mrs)\s+Justice\s+[A-Z][a-z]+/g,
      /Master\s+[A-Z][a-z]+/g,
      /Judge\s+[A-Z][a-z]+/g
    ];

    for (const pattern of judgePatterns) {
      const matches = text.match(pattern) || [];
      judges.push(...matches);
    }

    return [...new Set(judges)]; // Remove duplicates
  }

  /**
   * Extract party names
   */
  private extractParties($: cheerio.CheerioAPI) {
    const caseName = this.extractCaseName($);
    
    // Parse common case name patterns
    const vsMatch = caseName.match(/^(.+?)\s+v\s+(.+)$/);
    if (vsMatch) {
      return {
        claimant: vsMatch[1].trim(),
        defendant: vsMatch[2].trim()
      };
    }

    const reMatch = caseName.match(/^Re\s+(.+)$/);
    if (reMatch) {
      return {
        applicant: reMatch[1].trim()
      };
    }

    return {};
  }

  /**
   * Extract cited statutes
   */
  private extractStatutesCited(text: string): string[] {
    const statutes: string[] = [];
    
    // UK statute patterns
    const statutePatterns = [
      /[A-Z][A-Za-z\\s]+Act\\s+\\d{4}/g,
      /Human Rights Act 1998/g,
      /Children Act 1989/g,
      /Companies Act 2006/g,
      /Criminal Justice Act \\d{4}/g
    ];

    for (const pattern of statutePatterns) {
      const matches = text.match(pattern) || [];
      statutes.push(...matches);
    }

    return [...new Set(statutes)];
  }

  /**
   * Extract cited cases
   */
  private extractCasesCited(text: string): string[] {
    const cases: string[] = [];
    
    // Neutral citation pattern
    const neutralPattern = /\[\d{4}\]\s+[A-Z]+(?:\s+(?:Civ|Crim|Ch|KB|Fam|Admin))?\s*\d+/g;
    const matches = text.match(neutralPattern) || [];
    cases.push(...matches);

    return [...new Set(cases)];
  }

  /**
   * Extract keywords
   */
  private extractKeywords(text: string): string[] {
    // Simple keyword extraction - can be enhanced with NLP
    const legalTerms = [
      'negligence', 'contract', 'tort', 'damages', 'injunction',
      'appeal', 'jurisdiction', 'precedent', 'statute', 'common law',
      'equity', 'breach', 'liability', 'remedy', 'evidence'
    ];

    const found = legalTerms.filter(term => 
      text.toLowerCase().includes(term.toLowerCase())
    );

    return found;
  }

  /**
   * Fetch HTML with proper headers and error handling
   */
  private async fetchHtml(url: string): Promise<string> {
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'LexNovus Legal Research Bot (research purposes)',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-GB,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate',
        'Connection': 'keep-alive',
      },
      timeout: parseInt(process.env.SCRAPE_TIMEOUT || '30000'),
    });

    return response.data;
  }

  /**
   * Handle scraping errors
   */
  private handleScrapingError(url: string, error: any): void {
    const errorMsg = error instanceof Error ? error.message : String(error) || 'Unknown error';
    this.stats.errorCount++;
    this.stats.errors.push({
      url,
      error: errorMsg,
      timestamp: new Date()
    });
    this.logger.error(`✗ Failed to scrape ${url}: ${errorMsg}`);
  }

  /**
   * Format date for API queries
   */
  private formatDate(date: Date): string {
    return date.toISOString().split('T')[0];
  }

  /**
   * Get scraping statistics
   */
  getStats(): ScrapingStats {
    return {
      ...this.stats,
      endTime: new Date()
    };
  }

  /**
   * Main scraping method - scrape multiple courts and date ranges
   */
  async scrapeAll(options: {
    courts?: string[];
    dateFrom: Date;
    dateTo: Date;
    maxPages?: number;
  }): Promise<UKCase[]> {
    const courts = options.courts || ['uksc', 'ewca/civ', 'ewca/crim', 'ewhc'];
    const maxPages = options.maxPages || 10;
    const allCases: UKCase[] = [];

    this.logger.info(`Starting scrape: ${courts.join(', ')} from ${this.formatDate(options.dateFrom)} to ${this.formatDate(options.dateTo)}`);

    for (const court of courts) {
      this.logger.info(`\\n=== Scraping ${court} ===`);
      
      let page = 1;
      let hasMorePages = true;

      while (page <= maxPages && hasMorePages) {
        const urls = await this.getCaseUrls({
          court,
          dateFrom: options.dateFrom,
          dateTo: options.dateTo,
          page,
        });

        if (urls.length === 0) {
          hasMorePages = false;
          break;
        }

        for (const url of urls) {
          const caseData = await this.scrapeCase(url);
          if (caseData) {
            allCases.push(caseData);
            this.stats.totalScraped++;
          }
        }

        page++;
      }
    }

    this.stats.endTime = new Date();
    this.logger.info(`\\nScraping completed. Total cases: ${allCases.length}`);
    this.logger.info(`Success rate: ${((this.stats.successCount / this.stats.totalScraped) * 100).toFixed(1)}%`);

    return allCases;
  }
}