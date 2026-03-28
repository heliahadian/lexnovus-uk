// Core types for UK case law data structures

export interface UKCase {
  id?: string;
  neutralCitation: string;     // [2024] UKSC 1
  caseName: string;           // Smith v Jones  
  caseNumber?: string;        // Additional reference numbers
  court: UKCourt;
  judgmentDate: Date;
  fullText: string;           // Complete judgment text
  rawHtml: string;           // Original HTML for preservation
  sourceUrl: string;         // Original URL
  judges: string[];          // Judge names
  parties?: CaseParties;
  outcome?: CaseOutcome;
  legalAreas: string[];      // contract, tort, criminal, etc.
  statutesCited: string[];   // Acts and regulations cited
  casesCited: string[];      // Other cases referenced
  keywords: string[];        // Extracted keywords
  summary?: string;          // Brief summary
  embedding?: number[];      // Vector embedding for similarity
  scrapedAt: Date;
  lastUpdated?: Date;
}

export interface CaseParties {
  appellant?: string;
  respondent?: string;
  claimant?: string;
  defendant?: string;
  applicant?: string;
  [key: string]: string | undefined;
}

export interface CaseOutcome {
  decision: string;          // allowed, dismissed, upheld, etc.
  appealAllowed?: boolean;
  damages?: number;
  costs?: number;
  orders: string[];          // Court orders made
}

export enum UKCourt {
  UKSC = 'Supreme Court',
  EWCA_CIV = 'Court of Appeal (Civil)',
  EWCA_CRIM = 'Court of Appeal (Criminal)',
  EWHC_KB = 'High Court (King\'s Bench)',
  EWHC_CH = 'High Court (Chancery)',
  EWHC_FAM = 'High Court (Family)',
  EWHC_ADMIN = 'High Court (Administrative)',
  UKUT = 'Upper Tribunal',
  UKFTT = 'First-tier Tribunal'
}

export interface ScrapingOptions {
  court?: string;
  dateFrom?: Date;
  dateTo?: Date;
  page?: number;
  maxPages?: number;
  query?: string;
}

export interface ScrapingStats {
  totalScraped: number;
  successCount: number;
  errorCount: number;
  startTime: Date;
  endTime?: Date;
  errors: ScrapingError[];
}

export interface ScrapingError {
  url: string;
  error: string;
  timestamp: Date;
}

// UK-specific argument types for legal reasoning
export enum UKArgumentType {
  RATIO_DECIDENDI = 'ratio_decidendi',           // Core legal reasoning
  OBITER_DICTA = 'obiter_dicta',                // Supplementary comments
  PRECEDENT_BINDING = 'precedent_binding',       // Binding precedent application
  PRECEDENT_DISTINGUISHED = 'precedent_distinguished', // Distinguishing cases
  STATUTORY_INTERPRETATION = 'statutory_interpretation', // Act interpretation
  PROPORTIONALITY_TEST = 'proportionality_test', // Human Rights tests
  WEDNESBURY = 'wednesbury_unreasonableness',   // Admin law standard
  BALANCE_OF_PROBABILITIES = 'balance_of_probabilities', // Civil standard
  BEYOND_REASONABLE_DOUBT = 'beyond_reasonable_doubt',  // Criminal standard
  DUTY_OF_CARE = 'duty_of_care',                // Tort law (Caparo test)
  BREACH_OF_CONTRACT = 'breach_of_contract',    // Contract law
  ECHR_RIGHTS = 'european_convention_rights',   // Human Rights Act
  COMMON_LAW = 'common_law_principle',          // Common law development
  EQUITY = 'equitable_principle'                // Equitable principles
}