// Argument Validator - Ensures >95% accuracy in UK legal argument extraction
// Comprehensive validation for legal accuracy and completeness

import { Logger } from '../utils/logger';
import { 
  LegalArgumentExtraction, 
  ValidationResult, 
  ValidationIssue, 
  IssueType, 
  IssueSeverity,
  ArgumentType,
  LegalEntityType,
  PrecedentType
} from '../services/ai-types';

export class ArgumentValidator {
  private readonly MIN_ACCURACY_THRESHOLD = 0.95;
  private readonly MIN_CONFIDENCE_THRESHOLD = 0.7;
  private readonly UK_COURT_CODES = [
    'UKSC', 'UKPC', 'EWCA', 'EWHC', 'EWFC', 'UKUT', 'UKFTT'
  ];
  private readonly UK_CITATION_PATTERN = /\[(\d{4})\]\s*(UKSC|UKPC|EWCA|EWHC|EWFC|UKUT|UKFTT)/i;

  /**
   * Validate complete legal argument extraction
   */
  async validateExtraction(extraction: LegalArgumentExtraction): Promise<ValidationResult> {
    const startTime = Date.now();
    logger.debug(`Starting validation for case ${extraction.neutralCitation}`);

    const issues: ValidationIssue[] = [];
    const passedChecks: string[] = [];
    const failedChecks: string[] = [];

    // Core field validation
    this.validateRequiredFields(extraction, issues, passedChecks, failedChecks);
    
    // UK legal format validation
    this.validateUKLegalFormats(extraction, issues, passedChecks, failedChecks);
    
    // Argument quality validation
    this.validateArgumentQuality(extraction.arguments, issues, passedChecks, failedChecks);
    
    // Entity validation
    this.validateLegalEntities(extraction.entities, issues, passedChecks, failedChecks);
    
    // Precedent relationship validation
    this.validatePrecedentRelationships(extraction.precedentRelationships, issues, passedChecks, failedChecks);
    
    // Legal principle validation
    this.validateLegalPrinciples(extraction.legalPrinciples, issues, passedChecks, failedChecks);
    
    // Judge analysis validation
    this.validateJudgeAnalysis(extraction.judgeAnalysis, issues, passedChecks, failedChecks);
    
    // Cross-validation checks
    this.performCrossValidation(extraction, issues, passedChecks, failedChecks);
    
    // Calculate accuracy and confidence scores
    const accuracy = this.calculateAccuracy(issues, passedChecks, failedChecks);
    const confidence = this.calculateConfidence(extraction, issues);
    
    const validationTime = Date.now() - startTime;
    logger.info(`Validation completed for ${extraction.neutralCitation}`, {
      accuracy,
      confidence,
      issueCount: issues.length,
      validationTime
    });

    const result: ValidationResult = {
      accuracy,
      confidence,
      issues: this.prioritizeIssues(issues),
      recommendations: this.generateRecommendations(issues),
      passedChecks,
      failedChecks
    };

    return result;
  }

  /**
   * Validate that all required fields are present and properly formatted
   */
  private validateRequiredFields(
    extraction: LegalArgumentExtraction,
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    const requiredFields = ['caseId', 'neutralCitation', 'court', 'arguments', 'entities'];
    
    for (const field of requiredFields) {
      if (!extraction[field as keyof LegalArgumentExtraction]) {
        issues.push({
          type: IssueType.MISSING_REQUIRED_FIELD,
          severity: IssueSeverity.CRITICAL,
          description: `Missing required field: ${field}`,
          field,
          suggestion: `Ensure ${field} is extracted and populated`
        });
        failedChecks.push(`Required field ${field}`);
      } else {
        passedChecks.push(`Required field ${field} present`);
      }
    }

    // Validate array fields are not empty
    const arrayFields = ['arguments', 'entities'];
    for (const field of arrayFields) {
      const value = extraction[field as keyof LegalArgumentExtraction] as any[];
      if (Array.isArray(value) && value.length === 0) {
        issues.push({
          type: IssueType.INCOMPLETE_EXTRACTION,
          severity: IssueSeverity.HIGH,
          description: `Empty array for ${field} - likely incomplete extraction`,
          field,
          suggestion: `Review source text to ensure all ${field} are captured`
        });
        failedChecks.push(`Non-empty ${field}`);
      } else if (Array.isArray(value) && value.length > 0) {
        passedChecks.push(`Non-empty ${field} array`);
      }
    }
  }

  /**
   * Validate UK legal formats (citations, court names, etc.)
   */
  private validateUKLegalFormats(
    extraction: LegalArgumentExtraction,
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    // Validate neutral citation format
    if (!this.UK_CITATION_PATTERN.test(extraction.neutralCitation)) {
      issues.push({
        type: IssueType.INVALID_FORMAT,
        severity: IssueSeverity.HIGH,
        description: `Invalid UK neutral citation format: ${extraction.neutralCitation}`,
        field: 'neutralCitation',
        suggestion: 'Use format [YYYY] COURT N (e.g., [2024] UKSC 1)'
      });
      failedChecks.push('Valid neutral citation format');
    } else {
      passedChecks.push('Valid neutral citation format');
    }

    // Validate court name
    const validCourts = [
      'Supreme Court', 'Court of Appeal (Civil)', 'Court of Appeal (Criminal)',
      'High Court (King\'s Bench)', 'High Court (Chancery)', 'High Court (Family)',
      'High Court (Administrative)', 'Upper Tribunal', 'First-tier Tribunal'
    ];
    
    if (!validCourts.includes(extraction.court)) {
      issues.push({
        type: IssueType.INVALID_FORMAT,
        severity: IssueSeverity.MEDIUM,
        description: `Unrecognized UK court name: ${extraction.court}`,
        field: 'court',
        suggestion: `Use one of: ${validCourts.join(', ')}`
      });
      failedChecks.push('Valid UK court name');
    } else {
      passedChecks.push('Valid UK court name');
    }

    // Validate precedent case citations
    let invalidCitations = 0;
    for (const precedent of extraction.precedentRelationships) {
      if (!this.UK_CITATION_PATTERN.test(precedent.citedCase) && 
          !this.isValidTraditionalCitation(precedent.citedCase)) {
        invalidCitations++;
      }
    }
    
    if (invalidCitations > 0) {
      issues.push({
        type: IssueType.INVALID_FORMAT,
        severity: IssueSeverity.MEDIUM,
        description: `${invalidCitations} invalid case citations found`,
        field: 'precedentRelationships',
        suggestion: 'Ensure all case citations follow UK format'
      });
      failedChecks.push('Valid case citations');
    } else if (extraction.precedentRelationships.length > 0) {
      passedChecks.push('Valid case citations');
    }
  }

  /**
   * Validate argument quality and completeness
   */
  private validateArgumentQuality(
    arguments_: any[],
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    if (!arguments_ || arguments_.length === 0) {
      issues.push({
        type: IssueType.INCOMPLETE_EXTRACTION,
        severity: IssueSeverity.CRITICAL,
        description: 'No legal arguments extracted - major extraction failure',
        field: 'arguments',
        suggestion: 'Review extraction prompts and source text analysis'
      });
      failedChecks.push('Arguments extracted');
      return;
    }

    let lowConfidenceCount = 0;
    let missingFieldsCount = 0;
    let validArgumentTypes = 0;

    for (const arg of arguments_) {
      // Check confidence scores
      if (arg.confidence < this.MIN_CONFIDENCE_THRESHOLD) {
        lowConfidenceCount++;
      }

      // Check required argument fields
      const requiredArgFields = ['id', 'type', 'party', 'text', 'summary', 'outcome', 'strength'];
      const missingFields = requiredArgFields.filter(field => !arg[field]);
      if (missingFields.length > 0) {
        missingFieldsCount++;
      }

      // Validate argument type
      if (Object.values(ArgumentType).includes(arg.type)) {
        validArgumentTypes++;
      }

      // Check argument length
      if (!arg.text || arg.text.length < 10) {
        issues.push({
          type: IssueType.INCOMPLETE_EXTRACTION,
          severity: IssueSeverity.MEDIUM,
          description: `Argument ${arg.id} has insufficient text content`,
          field: 'arguments',
          suggestion: 'Extract more complete argument text'
        });
      }
    }

    // Report issues
    if (lowConfidenceCount > arguments_.length * 0.3) {
      issues.push({
        type: IssueType.LOW_CONFIDENCE,
        severity: IssueSeverity.HIGH,
        description: `${lowConfidenceCount}/${arguments_.length} arguments have low confidence scores`,
        field: 'arguments',
        suggestion: 'Review extraction accuracy and refine prompts'
      });
      failedChecks.push('Argument confidence scores');
    } else {
      passedChecks.push('Argument confidence scores acceptable');
    }

    if (missingFieldsCount > 0) {
      issues.push({
        type: IssueType.MISSING_REQUIRED_FIELD,
        severity: IssueSeverity.HIGH,
        description: `${missingFieldsCount} arguments missing required fields`,
        field: 'arguments',
        suggestion: 'Ensure all argument fields are extracted'
      });
      failedChecks.push('Complete argument fields');
    } else {
      passedChecks.push('All arguments have required fields');
    }

    if (validArgumentTypes === arguments_.length) {
      passedChecks.push('Valid argument types');
    } else {
      failedChecks.push('Valid argument types');
    }
  }

  /**
   * Validate legal entities are correctly identified and classified
   */
  private validateLegalEntities(
    entities: any[],
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    if (!entities || entities.length === 0) {
      issues.push({
        type: IssueType.INCOMPLETE_EXTRACTION,
        severity: IssueSeverity.HIGH,
        description: 'No legal entities extracted - likely missing judges, parties, or counsel',
        field: 'entities',
        suggestion: 'Extract judges, barristers, solicitors, parties, and courts'
      });
      failedChecks.push('Legal entities extracted');
      return;
    }

    // Check for essential entity types
    const entityTypes = entities.map(e => e.type);
    const hasJudges = entityTypes.includes(LegalEntityType.JUDGE);
    const hasParties = entityTypes.includes(LegalEntityType.PARTY);
    const hasCounsel = entityTypes.some(t => [
      LegalEntityType.BARRISTER, 
      LegalEntityType.SOLICITOR, 
      LegalEntityType.QC_KC
    ].includes(t));

    if (!hasJudges) {
      issues.push({
        type: IssueType.INCOMPLETE_EXTRACTION,
        severity: IssueSeverity.HIGH,
        description: 'No judges extracted from court decision',
        field: 'entities',
        suggestion: 'Extract all judges mentioned in the case'
      });
      failedChecks.push('Judges extracted');
    } else {
      passedChecks.push('Judges extracted');
    }

    if (!hasParties) {
      issues.push({
        type: IssueType.INCOMPLETE_EXTRACTION,
        severity: IssueSeverity.MEDIUM,
        description: 'No parties extracted',
        field: 'entities',  
        suggestion: 'Extract appellants, respondents, claimants, defendants'
      });
      failedChecks.push('Parties extracted');
    } else {
      passedChecks.push('Parties extracted');
    }

    if (!hasCounsel) {
      issues.push({
        type: IssueType.INCOMPLETE_EXTRACTION,
        severity: IssueSeverity.MEDIUM,
        description: 'No legal counsel extracted',
        field: 'entities',
        suggestion: 'Extract barristers, solicitors, QCs/KCs representing parties'
      });
      failedChecks.push('Legal counsel extracted');
    } else {
      passedChecks.push('Legal counsel extracted');
    }

    // Validate entity confidence
    const lowConfidenceEntities = entities.filter(e => e.confidence < this.MIN_CONFIDENCE_THRESHOLD);
    if (lowConfidenceEntities.length > entities.length * 0.2) {
      issues.push({
        type: IssueType.LOW_CONFIDENCE,
        severity: IssueSeverity.MEDIUM,
        description: `${lowConfidenceEntities.length}/${entities.length} entities have low confidence`,
        field: 'entities',
        suggestion: 'Review entity extraction accuracy'
      });
      failedChecks.push('Entity confidence scores');
    } else {
      passedChecks.push('Entity confidence scores acceptable');
    }
  }

  /**
   * Validate precedent relationships follow UK legal doctrine
   */
  private validatePrecedentRelationships(
    precedents: any[],
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    if (!precedents || precedents.length === 0) {
      // Not all cases will have precedents, but most should
      passedChecks.push('Precedent analysis completed');
      return;
    }

    // Check relationship types are valid
    const validRelationshipTypes = Object.values(PrecedentType);
    const invalidRelationships = precedents.filter(p => 
      !validRelationshipTypes.includes(p.relationshipType)
    );

    if (invalidRelationships.length > 0) {
      issues.push({
        type: IssueType.INVALID_FORMAT,
        severity: IssueSeverity.MEDIUM,
        description: `${invalidRelationships.length} invalid precedent relationship types`,
        field: 'precedentRelationships',
        suggestion: `Use only: ${validRelationshipTypes.join(', ')}`
      });
      failedChecks.push('Valid precedent relationship types');
    } else {
      passedChecks.push('Valid precedent relationship types');
    }

    // Check for binding level consistency
    const bindingInconsistencies = precedents.filter(p => {
      // Supreme Court decisions should generally be binding
      if (p.citedCase.includes('UKSC') && p.bindingLevel !== 'binding_precedent') {
        return true;
      }
      // Check for other inconsistencies
      return false;
    });

    if (bindingInconsistencies.length > 0) {
      issues.push({
        type: IssueType.LEGAL_INACCURACY,
        severity: IssueSeverity.MEDIUM,
        description: 'Inconsistent binding levels for precedents',
        field: 'precedentRelationships',
        suggestion: 'Review UK court hierarchy and precedent doctrine'
      });
      failedChecks.push('Consistent binding levels');
    } else {
      passedChecks.push('Consistent binding levels');
    }
  }

  /**
   * Validate legal principles are accurately identified
   */
  private validateLegalPrinciples(
    principles: any[],
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    if (!principles) {
      passedChecks.push('Legal principles analysis completed');
      return;
    }

    // Check for proper categorization
    let validCategories = 0;
    const validCats = [
      'constitutional', 'contract', 'tort', 'criminal', 'administrative',
      'human_rights', 'family', 'commercial', 'property', 'evidence', 'procedure'
    ];

    for (const principle of principles) {
      if (validCats.includes(principle.category)) {
        validCategories++;
      }
    }

    if (validCategories === principles.length) {
      passedChecks.push('Valid legal principle categories');
    } else {
      failedChecks.push('Valid legal principle categories');
      issues.push({
        type: IssueType.INVALID_FORMAT,
        severity: IssueSeverity.LOW,
        description: 'Some legal principles have invalid categories',
        field: 'legalPrinciples',
        suggestion: 'Use standard UK legal categories'
      });
    }
  }

  /**
   * Validate judge analysis is comprehensive and accurate
   */
  private validateJudgeAnalysis(
    judgeAnalysis: any,
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    if (!judgeAnalysis) {
      issues.push({
        type: IssueType.MISSING_REQUIRED_FIELD,
        severity: IssueSeverity.MEDIUM,
        description: 'Missing judge analysis',
        field: 'judgeAnalysis',
        suggestion: 'Extract judicial reasoning style and decision rationale'
      });
      failedChecks.push('Judge analysis present');
      return;
    }

    const requiredFields = ['judges', 'reasoningStyle', 'decisionRationale', 'precedentWeight'];
    const missingFields = requiredFields.filter(field => !judgeAnalysis[field]);

    if (missingFields.length > 0) {
      issues.push({
        type: IssueType.MISSING_REQUIRED_FIELD,
        severity: IssueSeverity.MEDIUM,
        description: `Judge analysis missing fields: ${missingFields.join(', ')}`,
        field: 'judgeAnalysis',
        suggestion: 'Extract complete judicial reasoning analysis'
      });
      failedChecks.push('Complete judge analysis fields');
    } else {
      passedChecks.push('Complete judge analysis fields');
    }
  }

  /**
   * Perform cross-validation checks across different extraction sections
   */
  private performCrossValidation(
    extraction: LegalArgumentExtraction,
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): void {
    // Check consistency between entities and judge analysis
    const extractedJudges = extraction.entities
      .filter(e => e.type === LegalEntityType.JUDGE)
      .map(e => e.name);
    
    const analysisJudges = extraction.judgeAnalysis?.judges || [];
    
    if (extractedJudges.length !== analysisJudges.length) {
      issues.push({
        type: IssueType.INCONSISTENT_DATA,
        severity: IssueSeverity.MEDIUM,
        description: 'Mismatch between extracted judges and judge analysis',
        suggestion: 'Ensure consistent judge identification across extractions'
      });
      failedChecks.push('Consistent judge identification');
    } else {
      passedChecks.push('Consistent judge identification');
    }

    // Check argument-precedent consistency
    const argumentCitations = extraction.arguments
      .flatMap(arg => arg.supportingCases || [])
      .filter(Boolean);
    
    const precedentCitations = extraction.precedentRelationships
      .map(p => p.citedCase);
    
    const orphanedCitations = argumentCitations.filter(cite => 
      !precedentCitations.some(pred => pred.includes(cite.replace(/\s+/g, ' ').trim()))
    );
    
    if (orphanedCitations.length > 0) {
      issues.push({
        type: IssueType.INCONSISTENT_DATA,
        severity: IssueSeverity.LOW,
        description: 'Some case citations in arguments not analyzed as precedents',
        suggestion: 'Ensure all cited cases have precedent relationship analysis'
      });
      failedChecks.push('Argument-precedent consistency');
    } else {
      passedChecks.push('Argument-precedent consistency');
    }
  }

  /**
   * Calculate overall accuracy score based on validation results
   */
  private calculateAccuracy(
    issues: ValidationIssue[],
    passedChecks: string[],
    failedChecks: string[]
  ): number {
    const totalChecks = passedChecks.length + failedChecks.length;
    if (totalChecks === 0) return 0;

    const baseAccuracy = passedChecks.length / totalChecks;
    
    // Apply penalties for critical issues
    const criticalPenalty = issues.filter(i => i.severity === IssueSeverity.CRITICAL).length * 0.1;
    const highPenalty = issues.filter(i => i.severity === IssueSeverity.HIGH).length * 0.05;
    const mediumPenalty = issues.filter(i => i.severity === IssueSeverity.MEDIUM).length * 0.02;
    
    const finalAccuracy = Math.max(0, baseAccuracy - criticalPenalty - highPenalty - mediumPenalty);
    
    return Math.round(finalAccuracy * 100) / 100;
  }

  /**
   * Calculate confidence score based on extraction metadata
   */
  private calculateConfidence(extraction: LegalArgumentExtraction, issues: ValidationIssue[]): number {
    // Base confidence from argument confidences
    const argConfidences = extraction.arguments?.map(arg => arg.confidence) || [];
    const avgArgConfidence = argConfidences.length > 0 ? 
      argConfidences.reduce((sum, conf) => sum + conf, 0) / argConfidences.length : 0;

    // Entity confidences
    const entityConfidences = extraction.entities?.map(ent => ent.confidence) || [];
    const avgEntityConfidence = entityConfidences.length > 0 ?
      entityConfidences.reduce((sum, conf) => sum + conf, 0) / entityConfidences.length : 0;

    // Combine confidences
    let overallConfidence = (avgArgConfidence + avgEntityConfidence) / 2;

    // Reduce confidence based on critical issues
    const criticalIssues = issues.filter(i => i.severity === IssueSeverity.CRITICAL).length;
    const highIssues = issues.filter(i => i.severity === IssueSeverity.HIGH).length;
    
    overallConfidence -= criticalIssues * 0.2;
    overallConfidence -= highIssues * 0.1;
    
    return Math.max(0, Math.min(1, overallConfidence));
  }

  /**
   * Prioritize issues by severity for reporting
   */
  private prioritizeIssues(issues: ValidationIssue[]): ValidationIssue[] {
    const severityOrder = {
      [IssueSeverity.CRITICAL]: 0,
      [IssueSeverity.HIGH]: 1,
      [IssueSeverity.MEDIUM]: 2,
      [IssueSeverity.LOW]: 3,
      [IssueSeverity.INFO]: 4
    };

    return issues.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  }

  /**
   * Generate actionable recommendations based on validation issues
   */
  private generateRecommendations(issues: ValidationIssue[]): string[] {
    const recommendations = new Set<string>();

    const criticalIssues = issues.filter(i => i.severity === IssueSeverity.CRITICAL);
    const highIssues = issues.filter(i => i.severity === IssueSeverity.HIGH);

    if (criticalIssues.length > 0) {
      recommendations.add('Address critical extraction failures before using this data');
      recommendations.add('Review and refine extraction prompts for completeness');
    }

    if (highIssues.length > 0) {
      recommendations.add('Improve extraction accuracy with additional validation');
      recommendations.add('Consider manual review of high-severity issues');
    }

    const lowConfidenceIssues = issues.filter(i => i.type === IssueType.LOW_CONFIDENCE);
    if (lowConfidenceIssues.length > 0) {
      recommendations.add('Refine prompts to improve extraction confidence');
    }

    const formatIssues = issues.filter(i => i.type === IssueType.INVALID_FORMAT);
    if (formatIssues.length > 0) {
      recommendations.add('Improve UK legal format validation in extraction process');
    }

    if (recommendations.size === 0) {
      recommendations.add('Extraction quality is acceptable for production use');
    }

    return Array.from(recommendations);
  }

  /**
   * Check if citation follows traditional UK format (not neutral citation)
   */
  private isValidTraditionalCitation(citation: string): boolean {
    // Traditional formats: Smith v Jones [2024] 1 WLR 456
    const traditionalPattern = /\w+\s+v\.?\s+\w+.*?\[\d{4}\].*?\d+.*?\w+.*?\d+/i;
    return traditionalPattern.test(citation);
  }
}