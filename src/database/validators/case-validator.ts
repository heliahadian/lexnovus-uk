import { UKCase, UKCourt, CaseParties, CaseOutcome } from '../../scraper/types';
import { Logger } from '../../utils/logger';

export interface ValidationResult {
  isValid: boolean;
  errors: ValidationError[];
  warnings: ValidationWarning[];
  sanitizedData?: UKCase;
  validationScore: number; // 0-100, confidence in data quality
}

export interface ValidationError {
  field: string;
  code: string;
  message: string;
  severity: 'critical' | 'major' | 'minor';
  suggestedFix?: string;
}

export interface ValidationWarning {
  field: string;
  message: string;
  suggestedAction: string;
}

export interface ValidationStats {
  totalValidated: number;
  passedValidation: number;
  failedValidation: number;
  averageScore: number;
  commonErrors: { [key: string]: number };
  commonWarnings: { [key: string]: number };
}

export class CaseValidator {
  private logger = new Logger('CaseValidator');
  private stats: ValidationStats;

  // UK-specific validation rules and patterns
  private readonly NEUTRAL_CITATION_PATTERNS = {
    UKSC: /^\[\d{4}\] UKSC \d+$/,
    EWCA_CIV: /^\[\d{4}\] EWCA Civ \d+$/,
    EWCA_CRIM: /^\[\d{4}\] EWCA Crim \d+$/,
    EWHC_KB: /^\[\d{4}\] EWHC \d+ \(KB\)$/,
    EWHC_CH: /^\[\d{4}\] EWHC \d+ \(Ch\)$/,
    EWHC_FAM: /^\[\d{4}\] EWHC \d+ \(Fam\)$/,
    EWHC_ADMIN: /^\[\d{4}\] EWHC \d+ \(Admin\)$/,
    UKUT: /^\[\d{4}\] UKUT \d+ \([A-Z]+\)$/,
    UKFTT: /^\[\d{4}\] UKFTT \d+ \([A-Z]+\)$/
  };

  private readonly VALID_LEGAL_AREAS = [
    'contract', 'tort', 'criminal', 'family', 'property', 'constitutional',
    'administrative', 'employment', 'commercial', 'intellectual property',
    'human rights', 'immigration', 'tax', 'planning', 'environmental',
    'company', 'insolvency', 'personal injury', 'medical negligence',
    'defamation', 'equity', 'trusts', 'wills', 'probate', 'landlord tenant'
  ];

  private readonly COMMON_PARTY_TYPES = [
    'appellant', 'respondent', 'claimant', 'defendant', 'applicant',
    'petitioner', 'prosecutor', 'accused', 'plaintiff', 'intervener'
  ];

  private readonly SUSPICIOUS_PATTERNS = [
    /test\s*case/i,
    /example/i,
    /lorem\s*ipsum/i,
    /placeholder/i,
    /<script/i,
    /<iframe/i,
    /javascript:/i
  ];

  constructor() {
    this.initializeStats();
  }

  /**
   * Comprehensive validation of UK case data
   * Ensures legal data integrity throughout the pipeline
   */
  async validateCase(caseData: UKCase): Promise<ValidationResult> {
    const errors: ValidationError[] = [];
    const warnings: ValidationWarning[] = [];
    
    try {
      // Essential field validation
      this.validateEssentialFields(caseData, errors);
      
      // UK-specific format validation
      this.validateNeutralCitation(caseData, errors, warnings);
      this.validateCourtInformation(caseData, errors);
      this.validateJudgmentDate(caseData, errors, warnings);
      
      // Content validation
      this.validateCaseContent(caseData, errors, warnings);
      this.validateParties(caseData, errors, warnings);
      this.validateOutcome(caseData, errors, warnings);
      
      // Legal metadata validation
      this.validateLegalAreas(caseData, warnings);
      this.validateCitations(caseData, warnings);
      this.validateJudges(caseData, warnings);
      
      // Security and quality checks
      this.performSecurityChecks(caseData, errors, warnings);
      this.performQualityChecks(caseData, warnings);
      
      // Calculate validation score
      const validationScore = this.calculateValidationScore(caseData, errors, warnings);
      
      // Determine if case passes validation
      const criticalErrors = errors.filter(e => e.severity === 'critical');
      const isValid = criticalErrors.length === 0 && validationScore >= 70;
      
      // Create sanitized data if valid
      const sanitizedData = isValid ? this.sanitizeCase(caseData, warnings) : undefined;
      
      // Update statistics
      this.updateStats(isValid, validationScore, errors, warnings);
      
      const result: ValidationResult = {
        isValid,
        errors,
        warnings,
        sanitizedData,
        validationScore
      };

      this.logger.debug(`Case validation ${isValid ? 'passed' : 'failed'} with score ${validationScore}%`, {
        citation: caseData.neutralCitation,
        errors: errors.length,
        warnings: warnings.length
      });

      return result;

    } catch (error) {
      this.logger.error('Validation process failed:', error);
      return {
        isValid: false,
        errors: [{
          field: 'validation',
          code: 'VALIDATION_SYSTEM_ERROR',
          message: 'Internal validation system error',
          severity: 'critical',
          suggestedFix: 'Check validation system configuration'
        }],
        warnings: [],
        validationScore: 0
      };
    }
  }

  /**
   * Batch validation for high-volume processing
   */
  async validateBatch(cases: UKCase[]): Promise<{
    results: ValidationResult[];
    summary: {
      totalCases: number;
      validCases: number;
      invalidCases: number;
      averageScore: number;
      processingTime: number;
    };
  }> {
    const startTime = Date.now();
    const results: ValidationResult[] = [];

    this.logger.info(`Starting batch validation of ${cases.length} cases`);

    for (const caseData of cases) {
      try {
        const result = await this.validateCase(caseData);
        results.push(result);
      } catch (error) {
        this.logger.error('Individual case validation failed:', error);
        results.push({
          isValid: false,
          errors: [{
            field: 'validation',
            code: 'CASE_VALIDATION_ERROR',
            message: `Failed to validate case: ${error instanceof Error ? error.message : String(error)}`,
            severity: 'critical'
          }],
          warnings: [],
          validationScore: 0
        });
      }
    }

    const validCases = results.filter(r => r.isValid).length;
    const averageScore = results.reduce((sum, r) => sum + r.validationScore, 0) / results.length;
    const processingTime = Date.now() - startTime;

    const summary = {
      totalCases: cases.length,
      validCases,
      invalidCases: cases.length - validCases,
      averageScore: Math.round(averageScore * 100) / 100,
      processingTime
    };

    this.logger.info(`Batch validation completed: ${validCases}/${cases.length} valid (${Math.round((validCases/cases.length)*100)}%)`);

    return { results, summary };
  }

  /**
   * Get comprehensive validation statistics
   */
  getValidationStats(): ValidationStats {
    return { ...this.stats };
  }

  /**
   * Reset validation statistics
   */
  resetStats(): void {
    this.initializeStats();
  }

  // Private validation methods

  private validateEssentialFields(caseData: UKCase, errors: ValidationError[]): void {
    // Required fields check
    const requiredFields = [
      'neutralCitation', 'caseName', 'court', 'judgmentDate', 
      'fullText', 'sourceUrl', 'scrapedAt'
    ];

    for (const field of requiredFields) {
      const value = caseData[field as keyof UKCase];
      if (!value || (typeof value === 'string' && value.trim().length === 0)) {
        errors.push({
          field,
          code: 'REQUIRED_FIELD_MISSING',
          message: `Required field '${field}' is missing or empty`,
          severity: 'critical',
          suggestedFix: `Ensure ${field} is properly scraped and populated`
        });
      }
    }

    // String length validations
    if (caseData.caseName && caseData.caseName.length > 500) {
      errors.push({
        field: 'caseName',
        code: 'FIELD_TOO_LONG',
        message: 'Case name exceeds maximum length of 500 characters',
        severity: 'major',
        suggestedFix: 'Truncate or clean case name'
      });
    }

    if (caseData.sourceUrl && caseData.sourceUrl.length > 500) {
      errors.push({
        field: 'sourceUrl',
        code: 'FIELD_TOO_LONG',
        message: 'Source URL exceeds maximum length',
        severity: 'major'
      });
    }
  }

  private validateNeutralCitation(
    caseData: UKCase, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): void {
    const citation = caseData.neutralCitation?.trim();
    if (!citation) return;

    // Check format against known patterns
    const isValidFormat = Object.values(this.NEUTRAL_CITATION_PATTERNS).some(
      pattern => pattern.test(citation)
    );

    if (!isValidFormat) {
      errors.push({
        field: 'neutralCitation',
        code: 'INVALID_CITATION_FORMAT',
        message: 'Neutral citation does not match UK court citation patterns',
        severity: 'critical',
        suggestedFix: 'Check if citation follows format like [YYYY] UKSC N or [YYYY] EWCA Civ N'
      });
    }

    // Check year consistency
    const yearMatch = citation.match(/\[(\d{4})\]/);
    if (yearMatch) {
      const citationYear = parseInt(yearMatch[1]);
      const judgmentYear = caseData.judgmentDate?.getFullYear();
      
      if (judgmentYear && Math.abs(citationYear - judgmentYear) > 1) {
        warnings.push({
          field: 'neutralCitation',
          message: `Citation year (${citationYear}) differs significantly from judgment year (${judgmentYear})`,
          suggestedAction: 'Verify citation and judgment date accuracy'
        });
      }
    }
  }

  private validateCourtInformation(caseData: UKCase, errors: ValidationError[]): void {
    if (!caseData.court) return;

    const validCourts = Object.values(UKCourt);
    if (!validCourts.includes(caseData.court)) {
      errors.push({
        field: 'court',
        code: 'INVALID_COURT',
        message: `Court '${caseData.court}' is not a recognized UK court`,
        severity: 'major',
        suggestedFix: 'Use standard UK court designations'
      });
    }

    // Validate court-citation consistency
    const citation = caseData.neutralCitation;
    if (citation) {
      const courtMismatch = this.checkCourtCitationConsistency(caseData.court, citation);
      if (courtMismatch) {
        errors.push({
          field: 'court',
          code: 'COURT_CITATION_MISMATCH',
          message: courtMismatch,
          severity: 'major',
          suggestedFix: 'Ensure court designation matches neutral citation prefix'
        });
      }
    }
  }

  private validateJudgmentDate(
    caseData: UKCase, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): void {
    if (!caseData.judgmentDate) return;

    const date = new Date(caseData.judgmentDate);
    const now = new Date();
    const minDate = new Date('1800-01-01');

    // Basic date validation
    if (isNaN(date.getTime())) {
      errors.push({
        field: 'judgmentDate',
        code: 'INVALID_DATE',
        message: 'Judgment date is not a valid date',
        severity: 'critical',
        suggestedFix: 'Ensure date is in valid format'
      });
      return;
    }

    // Range validation
    if (date < minDate) {
      errors.push({
        field: 'judgmentDate',
        code: 'DATE_TOO_OLD',
        message: 'Judgment date is unreasonably old',
        severity: 'major'
      });
    }

    if (date > now) {
      warnings.push({
        field: 'judgmentDate',
        message: 'Judgment date is in the future',
        suggestedAction: 'Verify judgment date accuracy'
      });
    }

    // Check scraped date consistency
    if (caseData.scrapedAt) {
      const scrapedDate = new Date(caseData.scrapedAt);
      if (date > scrapedDate) {
        warnings.push({
          field: 'judgmentDate',
          message: 'Judgment date is after scraping date',
          suggestedAction: 'Verify temporal consistency'
        });
      }
    }
  }

  private validateCaseContent(
    caseData: UKCase, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): void {
    // Full text validation
    if (caseData.fullText) {
      const textLength = caseData.fullText.length;
      
      if (textLength < 100) {
        warnings.push({
          field: 'fullText',
          message: 'Case text appears very short',
          suggestedAction: 'Verify complete case text was captured'
        });
      }

      if (textLength > 500000) { // 500KB
        warnings.push({
          field: 'fullText',
          message: 'Case text is exceptionally long',
          suggestedAction: 'Verify text does not contain duplicate content'
        });
      }

      // Content quality checks
      const suspiciousContent = this.SUSPICIOUS_PATTERNS.some(
        pattern => pattern.test(caseData.fullText!)
      );
      
      if (suspiciousContent) {
        errors.push({
          field: 'fullText',
          code: 'SUSPICIOUS_CONTENT',
          message: 'Case text contains suspicious patterns',
          severity: 'major',
          suggestedFix: 'Review and clean case content'
        });
      }
    }

    // URL validation
    if (caseData.sourceUrl) {
      try {
        new URL(caseData.sourceUrl);
        
        // Check if URL looks like a UK legal database
        const validDomains = [
          'caselaw.nationalarchives.gov.uk',
          'bailii.org',
          'supremecourt.uk',
          'judiciary.uk'
        ];
        
        const url = new URL(caseData.sourceUrl);
        const isValidDomain = validDomains.some(domain => 
          url.hostname.includes(domain)
        );
        
        if (!isValidDomain) {
          warnings.push({
            field: 'sourceUrl',
            message: 'Source URL is not from a recognized UK legal database',
            suggestedAction: 'Verify source authenticity'
          });
        }
      } catch {
        errors.push({
          field: 'sourceUrl',
          code: 'INVALID_URL',
          message: 'Source URL is not a valid URL',
          severity: 'major',
          suggestedFix: 'Ensure URL format is correct'
        });
      }
    }
  }

  private validateParties(
    caseData: UKCase, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): void {
    if (!caseData.parties) return;

    const parties = caseData.parties;
    const partyTypes = Object.keys(parties);

    // Check for valid party types
    const invalidTypes = partyTypes.filter(
      type => !this.COMMON_PARTY_TYPES.includes(type) && type !== 'other'
    );

    if (invalidTypes.length > 0) {
      warnings.push({
        field: 'parties',
        message: `Uncommon party types found: ${invalidTypes.join(', ')}`,
        suggestedAction: 'Verify party type accuracy'
      });
    }

    // Check for meaningful party names
    for (const [type, name] of Object.entries(parties)) {
      if (name && typeof name === 'string') {
        if (name.length < 2) {
          warnings.push({
            field: 'parties',
            message: `${type} name appears too short`,
            suggestedAction: 'Verify complete party name was captured'
          });
        }

        if (name.toLowerCase().includes('unknown') || name.toLowerCase().includes('unnamed')) {
          warnings.push({
            field: 'parties',
            message: `${type} marked as unknown/unnamed`,
            suggestedAction: 'Consider if party information is available'
          });
        }
      }
    }
  }

  private validateOutcome(
    caseData: UKCase, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): void {
    if (!caseData.outcome) return;

    const outcome = caseData.outcome;

    // Decision validation
    if (outcome.decision) {
      const validDecisions = [
        'allowed', 'dismissed', 'upheld', 'quashed', 'granted', 'refused',
        'convicted', 'acquitted', 'settled', 'withdrawn'
      ];

      const isValidDecision = validDecisions.some(valid =>
        outcome.decision.toLowerCase().includes(valid)
      );

      if (!isValidDecision) {
        warnings.push({
          field: 'outcome',
          message: `Unusual decision type: "${outcome.decision}"`,
          suggestedAction: 'Verify decision terminology'
        });
      }
    }

    // Financial validation
    if (outcome.damages && (outcome.damages < 0 || outcome.damages > 100000000)) {
      warnings.push({
        field: 'outcome',
        message: 'Damages amount appears unusual',
        suggestedAction: 'Verify financial amounts'
      });
    }

    if (outcome.costs && (outcome.costs < 0 || outcome.costs > 10000000)) {
      warnings.push({
        field: 'outcome',
        message: 'Costs amount appears unusual',
        suggestedAction: 'Verify cost calculations'
      });
    }
  }

  private validateLegalAreas(caseData: UKCase, warnings: ValidationWarning[]): void {
    if (!caseData.legalAreas || caseData.legalAreas.length === 0) {
      warnings.push({
        field: 'legalAreas',
        message: 'No legal areas specified',
        suggestedAction: 'Consider extracting legal subject matter'
      });
      return;
    }

    const unknownAreas = caseData.legalAreas.filter(
      area => !this.VALID_LEGAL_AREAS.includes(area.toLowerCase())
    );

    if (unknownAreas.length > 0) {
      warnings.push({
        field: 'legalAreas',
        message: `Unknown legal areas: ${unknownAreas.join(', ')}`,
        suggestedAction: 'Verify legal area classifications'
      });
    }
  }

  private validateCitations(caseData: UKCase, warnings: ValidationWarning[]): void {
    // Validate cited statutes
    if (caseData.statutesCited && caseData.statutesCited.length > 0) {
      const suspiciousStatutes = caseData.statutesCited.filter(statute =>
        statute.length < 5 || !statute.match(/\d{4}|Act|Regulation/i)
      );

      if (suspiciousStatutes.length > 0) {
        warnings.push({
          field: 'statutesCited',
          message: 'Some statute citations appear malformed',
          suggestedAction: 'Review statute citation format'
        });
      }
    }

    // Validate cited cases
    if (caseData.casesCited && caseData.casesCited.length > 0) {
      const suspiciousCases = caseData.casesCited.filter(caseRef =>
        !caseRef.match(/\[\d{4}\]|\(\d{4}\)|v\.?\s+/i)
      );

      if (suspiciousCases.length > 0) {
        warnings.push({
          field: 'casesCited',
          message: 'Some case citations appear malformed',
          suggestedAction: 'Review case citation format'
        });
      }
    }
  }

  private validateJudges(caseData: UKCase, warnings: ValidationWarning[]): void {
    if (!caseData.judges || caseData.judges.length === 0) {
      warnings.push({
        field: 'judges',
        message: 'No judges specified',
        suggestedAction: 'Extract judge information from judgment'
      });
      return;
    }

    // Check for common judge title patterns
    const judgePatterns = [
      /Lord|Lady|Justice|Judge|Chief|President|Master|Recorder/i
    ];

    const suspiciousJudges = caseData.judges.filter(judge =>
      !judgePatterns.some(pattern => pattern.test(judge)) && judge.length > 3
    );

    if (suspiciousJudges.length > 0) {
      warnings.push({
        field: 'judges',
        message: 'Some judge names may not include proper titles',
        suggestedAction: 'Verify judge name format and titles'
      });
    }
  }

  private performSecurityChecks(
    caseData: UKCase, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): void {
    // XSS and injection protection
    const textFields = [caseData.fullText, caseData.caseName, caseData.summary];
    
    for (const field of textFields) {
      if (field && typeof field === 'string') {
        if (field.includes('<script') || field.includes('javascript:')) {
          errors.push({
            field: 'content',
            code: 'SECURITY_VIOLATION',
            message: 'Content contains potentially malicious code',
            severity: 'critical',
            suggestedFix: 'Sanitize content and remove script tags'
          });
        }
      }
    }

    // Check for data injection patterns
    const injectionPatterns = [
      /union\s+select/i,
      /drop\s+table/i,
      /exec\s*\(/i,
      /eval\s*\(/i
    ];

    const hasInjection = textFields.some(field =>
      field && injectionPatterns.some(pattern => pattern.test(field))
    );

    if (hasInjection) {
      errors.push({
        field: 'content',
        code: 'INJECTION_DETECTED',
        message: 'Content contains potential injection patterns',
        severity: 'critical',
        suggestedFix: 'Review and sanitize content'
      });
    }
  }

  private performQualityChecks(caseData: UKCase, warnings: ValidationWarning[]): void {
    // Check for duplicate content patterns
    if (caseData.fullText) {
      const sentences = caseData.fullText.split(/[.!?]+/);
      const duplicateSentences = sentences.filter((sentence, index) =>
        sentences.indexOf(sentence) !== index && sentence.trim().length > 50
      );

      if (duplicateSentences.length > 5) {
        warnings.push({
          field: 'fullText',
          message: 'High number of duplicate sentences detected',
          suggestedAction: 'Check for content duplication or parsing errors'
        });
      }
    }

    // Check for reasonable content ratios
    if (caseData.fullText && caseData.summary) {
      const summaryRatio = caseData.summary.length / caseData.fullText.length;
      if (summaryRatio > 0.5) {
        warnings.push({
          field: 'summary',
          message: 'Summary appears disproportionately long compared to full text',
          suggestedAction: 'Verify summary extraction accuracy'
        });
      }
    }
  }

  private calculateValidationScore(
    caseData: UKCase, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): number {
    let score = 100;

    // Deduct points for errors
    for (const error of errors) {
      switch (error.severity) {
        case 'critical':
          score -= 30;
          break;
        case 'major':
          score -= 15;
          break;
        case 'minor':
          score -= 5;
          break;
      }
    }

    // Deduct points for warnings
    score -= warnings.length * 2;

    // Bonus points for completeness
    const completenessBonus = this.calculateCompletenessBonus(caseData);
    score += completenessBonus;

    return Math.max(0, Math.min(100, score));
  }

  private calculateCompletenessBonus(caseData: UKCase): number {
    let bonus = 0;
    
    if (caseData.summary) bonus += 5;
    if (caseData.parties) bonus += 5;
    if (caseData.outcome) bonus += 5;
    if (caseData.legalAreas && caseData.legalAreas.length > 0) bonus += 5;
    if (caseData.judges && caseData.judges.length > 0) bonus += 3;
    if (caseData.statutesCited && caseData.statutesCited.length > 0) bonus += 3;
    if (caseData.casesCited && caseData.casesCited.length > 0) bonus += 3;
    if (caseData.keywords && caseData.keywords.length > 0) bonus += 2;

    return bonus;
  }

  private sanitizeCase(caseData: UKCase, warnings: ValidationWarning[]): UKCase {
    const sanitized = { ...caseData };

    // Trim whitespace from string fields
    if (sanitized.neutralCitation) {
      sanitized.neutralCitation = sanitized.neutralCitation.trim();
    }
    
    if (sanitized.caseName) {
      sanitized.caseName = sanitized.caseName.trim();
    }

    // Sanitize arrays
    if (sanitized.legalAreas) {
      sanitized.legalAreas = sanitized.legalAreas
        .map(area => area.trim().toLowerCase())
        .filter(area => this.VALID_LEGAL_AREAS.includes(area));
    }

    if (sanitized.keywords) {
      sanitized.keywords = sanitized.keywords
        .map(keyword => keyword.trim())
        .filter(keyword => keyword.length > 2);
    }

    // Remove potential security risks from content
    if (sanitized.fullText) {
      sanitized.fullText = sanitized.fullText
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/javascript:/gi, '');
    }

    return sanitized;
  }

  private checkCourtCitationConsistency(court: UKCourt, citation: string): string | null {
    const courtMappings: { [key in UKCourt]: string[] } = {
      [UKCourt.UKSC]: ['UKSC'],
      [UKCourt.EWCA_CIV]: ['EWCA Civ'],
      [UKCourt.EWCA_CRIM]: ['EWCA Crim'],
      [UKCourt.EWHC_KB]: ['EWHC', 'KB'],
      [UKCourt.EWHC_CH]: ['EWHC', 'Ch'],
      [UKCourt.EWHC_FAM]: ['EWHC', 'Fam'],
      [UKCourt.EWHC_ADMIN]: ['EWHC', 'Admin'],
      [UKCourt.UKUT]: ['UKUT'],
      [UKCourt.UKFTT]: ['UKFTT']
    };

    const expectedPrefixes = courtMappings[court];
    if (expectedPrefixes && !expectedPrefixes.some(prefix => citation.includes(prefix))) {
      return `Court designation '${court}' does not match citation prefix in '${citation}'`;
    }

    return null;
  }

  private initializeStats(): void {
    this.stats = {
      totalValidated: 0,
      passedValidation: 0,
      failedValidation: 0,
      averageScore: 0,
      commonErrors: {},
      commonWarnings: {}
    };
  }

  private updateStats(
    isValid: boolean, 
    score: number, 
    errors: ValidationError[], 
    warnings: ValidationWarning[]
  ): void {
    this.stats.totalValidated++;
    
    if (isValid) {
      this.stats.passedValidation++;
    } else {
      this.stats.failedValidation++;
    }

    this.stats.averageScore = 
      (this.stats.averageScore * (this.stats.totalValidated - 1) + score) / 
      this.stats.totalValidated;

    // Track common errors and warnings
    for (const error of errors) {
      this.stats.commonErrors[error.code] = (this.stats.commonErrors[error.code] || 0) + 1;
    }

    for (const warning of warnings) {
      const key = warning.field + '_' + warning.message.slice(0, 30);
      this.stats.commonWarnings[key] = (this.stats.commonWarnings[key] || 0) + 1;
    }
  }
}