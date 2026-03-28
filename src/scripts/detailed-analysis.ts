import { UKCaseLawScraper } from '../scraper/uk-caselaw-scraper';
import { Logger } from '../utils/logger';
import * as fs from 'fs';

/**
 * METICULOUS DATA EXTRACTION ANALYSIS
 * Let's examine EXACTLY what we're getting from each case
 */
export class DetailedAnalysis {
  private scraper: UKCaseLawScraper;
  private logger: Logger;

  constructor() {
    this.scraper = new UKCaseLawScraper();
    this.logger = new Logger('DetailedAnalysis');
  }

  async analyzeDataCompleteness(): Promise<void> {
    this.logger.info('🔍 METICULOUS DATA EXTRACTION ANALYSIS');
    this.logger.info('Let\'s examine EXACTLY what we capture from each case...');

    // Test multiple case types
    const testCases = [
      {
        url: 'https://caselaw.nationalarchives.gov.uk/uksc/2021/29',
        description: 'Commercial/Contract Case - Triple Point Technology'
      },
      {
        url: 'https://caselaw.nationalarchives.gov.uk/uksc/2024/1', 
        description: 'Recent Supreme Court Case'
      },
      {
        url: 'https://caselaw.nationalarchives.gov.uk/uksc/2025/47',
        description: 'Very Recent Case (2025)'
      }
    ];

    const analysisResults = [];

    for (const testCase of testCases) {
      this.logger.info(`\\n🔍 ANALYZING: ${testCase.description}`);
      this.logger.info(`URL: ${testCase.url}`);
      
      try {
        const caseData = await this.scraper.scrapeCase(testCase.url);
        
        if (caseData) {
          const analysis = await this.analyzeCase(caseData);
          analysisResults.push({
            url: testCase.url,
            description: testCase.description,
            ...analysis
          });
        }
        
      } catch (error) {
        this.logger.error(`Failed to analyze ${testCase.url}: ${error}`);
      }
    }

    // Generate comprehensive report
    await this.generateMeticulousReport(analysisResults);
  }

  private async analyzeCase(caseData: any): Promise<any> {
    this.logger.info('\\n📊 FIELD-BY-FIELD ANALYSIS:');

    // 1. BASIC METADATA
    const metadata = {
      hasCitation: !!caseData.neutralCitation,
      citationFormat: caseData.neutralCitation,
      hasCaseName: !!caseData.caseName,
      caseName: caseData.caseName,
      hasCourt: !!caseData.court,
      court: caseData.court,
      hasDate: !!caseData.judgmentDate,
      date: caseData.judgmentDate.toISOString().split('T')[0],
      hasSourceUrl: !!caseData.sourceUrl
    };

    this.logger.info(`✅ Citation: ${metadata.citationFormat}`);
    this.logger.info(`✅ Case Name: ${metadata.caseName}`);
    this.logger.info(`✅ Court: ${metadata.court}`);
    this.logger.info(`✅ Date: ${metadata.date}`);

    // 2. CONTENT ANALYSIS
    const contentAnalysis = {
      fullTextLength: caseData.fullText.length,
      rawHtmlLength: caseData.rawHtml.length,
      hasFullText: caseData.fullText.length > 0,
      hasRawHtml: caseData.rawHtml.length > 0,
      contentQuality: this.assessContentQuality(caseData.fullText)
    };

    this.logger.info(`\\n📄 CONTENT ANALYSIS:`);
    this.logger.info(`Full Text: ${contentAnalysis.fullTextLength.toLocaleString()} chars`);
    this.logger.info(`Raw HTML: ${contentAnalysis.rawHtmlLength.toLocaleString()} chars`);
    this.logger.info(`Quality Score: ${contentAnalysis.contentQuality.score}/10`);
    
    if (contentAnalysis.contentQuality.issues.length > 0) {
      this.logger.warn(`Issues: ${contentAnalysis.contentQuality.issues.join(', ')}`);
    }

    // 3. JUDGE EXTRACTION
    const judgeAnalysis = {
      judgeCount: caseData.judges.length,
      judges: caseData.judges,
      judgeQuality: this.assessJudgeExtraction(caseData.judges, caseData.fullText)
    };

    this.logger.info(`\\n👨‍⚖️ JUDGE ANALYSIS:`);
    this.logger.info(`Judges Found: ${judgeAnalysis.judgeCount}`);
    this.logger.info(`Judge Names: ${judgeAnalysis.judges.slice(0, 3).join(', ')}${judgeAnalysis.judgeCount > 3 ? '...' : ''}`);
    this.logger.info(`Extraction Quality: ${judgeAnalysis.judgeQuality.score}/10`);

    // 4. LEGAL REFERENCES
    const referencesAnalysis = {
      casesCited: caseData.casesCited.length,
      statutesCited: caseData.statutesCited.length,
      caseCitations: caseData.casesCited,
      statuteCitations: caseData.statutesCited,
      citationQuality: this.assessCitationExtraction(caseData.fullText, caseData.casesCited)
    };

    this.logger.info(`\\n⚖️ LEGAL REFERENCES:`);
    this.logger.info(`Cases Cited: ${referencesAnalysis.casesCited}`);
    this.logger.info(`Statutes Cited: ${referencesAnalysis.statutesCited}`);
    if (referencesAnalysis.caseCitations.length > 0) {
      this.logger.info(`Example Citations: ${referencesAnalysis.caseCitations.slice(0, 2).join(', ')}`);
    }

    // 5. PARTY EXTRACTION
    const partyAnalysis = {
      hasParties: !!caseData.parties && Object.keys(caseData.parties).length > 0,
      parties: caseData.parties || {},
      partyTypes: caseData.parties ? Object.keys(caseData.parties) : []
    };

    this.logger.info(`\\n👥 PARTIES:`);
    this.logger.info(`Parties Found: ${partyAnalysis.hasParties ? 'Yes' : 'No'}`);
    if (partyAnalysis.hasParties) {
      this.logger.info(`Party Types: ${partyAnalysis.partyTypes.join(', ')}`);
      Object.entries(partyAnalysis.parties).forEach(([type, name]) => {
        this.logger.info(`  ${type}: ${name}`);
      });
    }

    // 6. KEYWORDS & LEGAL AREAS
    const keywordAnalysis = {
      keywordCount: caseData.keywords.length,
      keywords: caseData.keywords,
      legalAreaCount: caseData.legalAreas ? caseData.legalAreas.length : 0,
      legalAreas: caseData.legalAreas || []
    };

    this.logger.info(`\\n🔍 KEYWORDS & LEGAL AREAS:`);
    this.logger.info(`Keywords: ${keywordAnalysis.keywordCount} found`);
    this.logger.info(`Keywords: ${keywordAnalysis.keywords.join(', ')}`);
    this.logger.info(`Legal Areas: ${keywordAnalysis.legalAreaCount} identified`);

    // 7. STRUCTURAL ANALYSIS
    const structuralAnalysis = this.analyzeTextStructure(caseData.fullText);

    this.logger.info(`\\n🏗️ TEXT STRUCTURE:`);
    this.logger.info(`Paragraphs: ~${structuralAnalysis.paragraphs}`);
    this.logger.info(`Sections: ~${structuralAnalysis.sections}`);
    this.logger.info(`Legal Terms: ${structuralAnalysis.legalTermDensity}/100 chars`);

    return {
      metadata,
      content: contentAnalysis,
      judges: judgeAnalysis,
      references: referencesAnalysis,
      parties: partyAnalysis,
      keywords: keywordAnalysis,
      structure: structuralAnalysis,
      overallQuality: this.calculateOverallQuality({
        metadata, 
        content: contentAnalysis, 
        judges: judgeAnalysis, 
        references: referencesAnalysis
      })
    };
  }

  private assessContentQuality(text: string): { score: number; issues: string[] } {
    const issues = [];
    let score = 10;

    if (text.length < 1000) {
      issues.push('Very short content');
      score -= 4;
    } else if (text.length < 5000) {
      issues.push('Short content');
      score -= 2;
    }

    if (text.includes('JavaScript')) {
      issues.push('Contains JavaScript');
      score -= 2;
    }

    if (text.includes('Navigation') || text.includes('Skip to main content')) {
      issues.push('Contains navigation elements');
      score -= 1;
    }

    if (!text.includes('judgment') && !text.includes('appeal') && !text.includes('court')) {
      issues.push('May not be legal content');
      score -= 3;
    }

    return { score: Math.max(0, score), issues };
  }

  private assessJudgeExtraction(judges: string[], fullText: string): { score: number; issues: string[] } {
    const issues = [];
    let score = 10;

    if (judges.length === 0) {
      issues.push('No judges found');
      return { score: 0, issues };
    }

    if (judges.length < 2) {
      issues.push('Only one judge found (unusual for Supreme Court)');
      score -= 2;
    }

    // Check if judges appear in text
    const textLower = fullText.toLowerCase();
    let foundInText = 0;
    
    for (const judge of judges.slice(0, 5)) { // Check first 5
      if (textLower.includes(judge.toLowerCase())) {
        foundInText++;
      }
    }

    if (foundInText < judges.length * 0.5) {
      issues.push('Many judges not found in text');
      score -= 3;
    }

    return { score: Math.max(0, score), issues };
  }

  private assessCitationExtraction(fullText: string, extractedCitations: string[]): { score: number; estimated: number } {
    // Rough estimate of citations that should be in text
    const citationPatterns = [
      /\\[\\d{4}\\]\\s+[A-Z]+\\s+\\d+/g,  // Neutral citations
      /\\(\\d{4}\\)\\s+\\d+\\s+[A-Z]+/g,  // Year citations
      /\\[\\d{4}\\]\\s+\\d+\\s+[A-Z]+/g   // Alternative format
    ];

    let estimatedTotal = 0;
    for (const pattern of citationPatterns) {
      const matches = fullText.match(pattern);
      if (matches) estimatedTotal += matches.length;
    }

    const extractedCount = extractedCitations.length;
    const captureRate = estimatedTotal > 0 ? (extractedCount / estimatedTotal) * 100 : 100;

    return {
      score: Math.min(10, captureRate / 10),
      estimated: estimatedTotal
    };
  }

  private analyzeTextStructure(text: string): any {
    const paragraphs = (text.match(/\\n\\s*\\n/g) || []).length;
    const sections = (text.match(/^\\d+\\./gm) || []).length;
    
    const legalTerms = [
      'appeal', 'judgment', 'ruling', 'precedent', 'statute', 'breach', 
      'negligence', 'damages', 'liability', 'jurisdiction', 'evidence'
    ];
    
    let termCount = 0;
    const textLower = text.toLowerCase();
    for (const term of legalTerms) {
      termCount += (textLower.match(new RegExp(term, 'g')) || []).length;
    }

    return {
      paragraphs,
      sections,
      legalTermDensity: Math.round((termCount / text.length) * 100 * 100) / 100
    };
  }

  private calculateOverallQuality(analysis: any): { score: number; grade: string; issues: string[] } {
    const scores = [
      analysis.content.contentQuality.score,
      analysis.judges.judgeQuality.score,
      analysis.references.citationQuality.score
    ];

    const avgScore = scores.reduce((sum, s) => sum + s, 0) / scores.length;
    
    const allIssues = [
      ...analysis.content.contentQuality.issues,
      ...analysis.judges.judgeQuality.issues
    ];

    let grade = 'F';
    if (avgScore >= 9) grade = 'A+';
    else if (avgScore >= 8) grade = 'A';
    else if (avgScore >= 7) grade = 'B';
    else if (avgScore >= 6) grade = 'C';
    else if (avgScore >= 5) grade = 'D';

    return { score: avgScore, grade, issues: allIssues };
  }

  private async generateMeticulousReport(results: any[]): Promise<void> {
    const report = {
      analysisTime: new Date().toISOString(),
      testType: 'METICULOUS DATA EXTRACTION ANALYSIS',
      summary: {
        totalCasesAnalyzed: results.length,
        averageQualityScore: results.reduce((sum, r) => sum + r.overallQuality.score, 0) / results.length,
        successfulExtractions: results.filter(r => r.overallQuality.score >= 7).length
      },
      detailedResults: results,
      findings: {
        contentExtraction: {
          success: results.every(r => r.content.hasFullText),
          averageLength: Math.round(results.reduce((sum, r) => sum + r.content.fullTextLength, 0) / results.length),
          issues: results.flatMap(r => r.content.contentQuality.issues)
        },
        judgeExtraction: {
          averageJudgesPerCase: Math.round(results.reduce((sum, r) => sum + r.judges.judgeCount, 0) / results.length * 10) / 10,
          judgeExtractionSuccess: results.filter(r => r.judges.judgeCount > 0).length,
          commonIssues: results.flatMap(r => r.judges.judgeQuality.issues)
        },
        citationExtraction: {
          averageCasesPerCase: Math.round(results.reduce((sum, r) => sum + r.references.casesCited, 0) / results.length),
          averageStatutesPerCase: Math.round(results.reduce((sum, r) => sum + r.references.statutesCited, 0) / results.length),
          extractionQuality: results.reduce((sum, r) => sum + r.references.citationQuality.score, 0) / results.length
        }
      },
      readinessAssessment: {
        readyForAI: results.every(r => r.content.hasFullText && r.content.fullTextLength > 5000),
        readyForJudgeAnalysis: results.every(r => r.judges.judgeCount > 0),
        readyForGraphBuilding: results.some(r => r.references.casesCited > 0),
        overallReadiness: results.every(r => r.overallQuality.score >= 7) ? 'READY' : 'NEEDS_IMPROVEMENT'
      }
    };

    fs.writeFileSync('meticulous-analysis-report.json', JSON.stringify(report, null, 2));
    
    this.logger.info('\\n📋 METICULOUS ANALYSIS COMPLETE');
    this.logger.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    this.logger.info(`Cases Analyzed: ${report.summary.totalCasesAnalyzed}`);
    this.logger.info(`Average Quality: ${report.summary.averageQualityScore.toFixed(1)}/10`);
    this.logger.info(`Success Rate: ${report.summary.successfulExtractions}/${report.summary.totalCasesAnalyzed}`);
    this.logger.info('\\n🎯 READINESS ASSESSMENT:');
    this.logger.info(`AI Processing: ${report.readinessAssessment.readyForAI ? '✅ READY' : '❌ NOT READY'}`);
    this.logger.info(`Judge Analysis: ${report.readinessAssessment.readyForJudgeAnalysis ? '✅ READY' : '❌ NOT READY'}`);
    this.logger.info(`Graph Building: ${report.readinessAssessment.readyForGraphBuilding ? '✅ READY' : '❌ NOT READY'}`);
    this.logger.info(`Overall Status: ${report.readinessAssessment.overallReadiness}`);
    this.logger.info('\\nDetailed report saved to: meticulous-analysis-report.json');
  }
}

// CLI runner
if (require.main === module) {
  async function main() {
    const analyzer = new DetailedAnalysis();
    
    try {
      await analyzer.analyzeDataCompleteness();
      console.log('\\n🔍 METICULOUS ANALYSIS COMPLETED');
      console.log('Check meticulous-analysis-report.json for full details');
    } catch (error) {
      console.error('\\n❌ Analysis failed:', error instanceof Error ? error.message : String(error) : error);
      process.exit(1);
    }
  }

  main();
}