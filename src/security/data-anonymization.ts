import { createHash, randomBytes } from 'crypto';
import { AuditLogger } from './audit-logger';

export interface AnonymizationConfig {
  preserveFormat: boolean;
  hashingSalt: string;
  pseudonymSeed: string;
  retainPartialData: boolean;
  consistentMapping: boolean;
}

export interface AnonymizationRule {
  fieldName: string;
  dataType: 'name' | 'address' | 'phone' | 'email' | 'nino' | 'postcode' | 'case_reference' | 'date' | 'amount';
  method: 'hash' | 'pseudonym' | 'redaction' | 'generalization' | 'partial_masking' | 'date_shifting';
  preserveStructure: boolean;
  retainLength: boolean;
  partialVisibility?: {
    showFirst?: number;
    showLast?: number;
    maskChar?: string;
  };
}

export interface AnonymizationResult {
  originalValue: string;
  anonymizedValue: string;
  method: string;
  timestamp: Date;
  hash: string;
  reversible: boolean;
}

export interface DataSubjectInfo {
  id: string;
  consentLevel: 'full_anonymization' | 'pseudonymization' | 'minimal_processing';
  retentionPeriod: number;
  specialCategories: string[];
  legalBasis: string;
}

/**
 * Advanced data anonymization service for UK legal data
 * Implements GDPR-compliant anonymization techniques for legal documents
 */
export class DataAnonymizationService {
  private config: AnonymizationConfig;
  private auditLogger: AuditLogger;
  private pseudonymMappings: Map<string, string> = new Map();
  private consistencyMappings: Map<string, Map<string, string>> = new Map();

  // UK legal data patterns for identification and anonymization
  private static readonly UK_DATA_PATTERNS = {
    // Personal names (various UK legal formats)
    personalNames: {
      pattern: /\b(Mr|Mrs|Ms|Miss|Dr|Professor|Lord|Lady|Sir|Dame|The Honourable|The Right Honourable)\s+([A-Z][a-z]+([\s\-][A-Z][a-z]+)*)\b/gi,
      category: 'personal_identifier'
    },
    
    // UK postcodes (full pattern)
    postcodes: {
      pattern: /\b[A-Z]{1,2}[0-9R][0-9A-Z]?\s*[0-9][A-Z]{2}\b/gi,
      category: 'location_identifier'
    },
    
    // UK phone numbers (various formats)
    phoneNumbers: {
      pattern: /\b(?:(?:\+44\s?|0044\s?|0)(?:1|2|3|7|8|9)\d{8,9})\b/gi,
      category: 'contact_identifier'
    },
    
    // Email addresses
    emailAddresses: {
      pattern: /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/gi,
      category: 'contact_identifier'
    },
    
    // National Insurance Numbers
    nationalInsurance: {
      pattern: /\b[A-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-Z]\b/gi,
      category: 'government_identifier'
    },
    
    // UK addresses (simplified pattern)
    addresses: {
      pattern: /\b\d+\s+[A-Z][a-z]+(\s+[A-Z][a-z]+)*\s+(Street|Road|Avenue|Lane|Close|Drive|Way|Place|Gardens|Square|Crescent|Terrace|Hill|Green|Court)\b/gi,
      category: 'location_identifier'
    },
    
    // Case references and court identifiers
    caseReferences: {
      pattern: /\[[0-9]{4}\]\s+(UKSC|EWCA|EWHC|UKUT|UKFTT)\s+(Civ|Crim|Admin|Ch|Fam|QB)\s+\d+/gi,
      category: 'case_identifier'
    },
    
    // Legal monetary amounts
    monetaryAmounts: {
      pattern: /£[\d,]+(?:\.\d{2})?|\b\d+(?:,\d{3})*(?:\.\d{2})?\s*(?:pounds?|GBP)\b/gi,
      category: 'financial_data'
    },
    
    // Dates (various UK formats)
    dates: {
      pattern: /\b(?:\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4})\b/gi,
      category: 'temporal_identifier'
    },
    
    // Company registration numbers
    companyNumbers: {
      pattern: /\b(?:Company\s+)?(?:No\.?\s*)?(\d{8}|\d{2}\d{6})\b/gi,
      category: 'business_identifier'
    }
  };

  // Default anonymization rules for UK legal data
  private static readonly DEFAULT_RULES: AnonymizationRule[] = [
    {
      fieldName: 'parties.claimant',
      dataType: 'name',
      method: 'pseudonym',
      preserveStructure: true,
      retainLength: false
    },
    {
      fieldName: 'parties.defendant',
      dataType: 'name',
      method: 'pseudonym',
      preserveStructure: true,
      retainLength: false
    },
    {
      fieldName: 'solicitor_details',
      dataType: 'name',
      method: 'partial_masking',
      preserveStructure: true,
      retainLength: true,
      partialVisibility: { showFirst: 2, showLast: 2, maskChar: '*' }
    },
    {
      fieldName: 'contact_information',
      dataType: 'email',
      method: 'hash',
      preserveStructure: false,
      retainLength: false
    },
    {
      fieldName: 'addresses',
      dataType: 'address',
      method: 'generalization',
      preserveStructure: true,
      retainLength: false
    },
    {
      fieldName: 'financial_amounts',
      dataType: 'amount',
      method: 'generalization',
      preserveStructure: true,
      retainLength: false
    },
    {
      fieldName: 'judgment_date',
      dataType: 'date',
      method: 'date_shifting',
      preserveStructure: true,
      retainLength: true
    }
  ];

  constructor(config?: Partial<AnonymizationConfig>) {
    this.config = {
      preserveFormat: true,
      hashingSalt: process.env.ANONYMIZATION_SALT || 'lexnovus-uk-anonymization-salt-2024',
      pseudonymSeed: process.env.PSEUDONYM_SEED || 'uk-legal-pseudonym-seed',
      retainPartialData: true,
      consistentMapping: true,
      ...config
    };
    
    this.auditLogger = new AuditLogger();
    this.initializeConsistencyMappings();
  }

  private initializeConsistencyMappings(): void {
    // Initialize mapping tables for consistent pseudonymization
    Object.keys(DataAnonymizationService.UK_DATA_PATTERNS).forEach(pattern => {
      this.consistencyMappings.set(pattern, new Map());
    });
  }

  /**
   * Anonymize a complete UK legal case document
   */
  public anonymizeLegalCase(caseData: {
    neutralCitation: string;
    caseName: string;
    fullText: string;
    parties: any;
    judges: string[];
    outcome: any;
  }, dataSubject?: DataSubjectInfo): any {
    const anonymizedCase = { ...caseData };

    this.auditLogger.logDataProcessing({
      action: 'legal_case_anonymization',
      purpose: 'privacy_protection',
      dataTypes: ['case_data', 'personal_information'],
      dataSubject: dataSubject?.id,
      timestamp: new Date(),
      method: 'comprehensive_anonymization'
    });

    try {
      // Anonymize case name (keep public elements, anonymize parties)
      anonymizedCase.caseName = this.anonymizeText(
        caseData.caseName,
        ['personalNames', 'companyNumbers'],
        'pseudonym'
      );

      // Anonymize full text content
      anonymizedCase.fullText = this.anonymizeText(
        caseData.fullText,
        Object.keys(DataAnonymizationService.UK_DATA_PATTERNS),
        dataSubject?.consentLevel === 'full_anonymization' ? 'redaction' : 'pseudonym'
      );

      // Anonymize party information
      anonymizedCase.parties = this.anonymizeParties(caseData.parties, dataSubject);

      // Handle judicial information (judges typically remain public)
      if (dataSubject?.specialCategories.includes('judicial_confidentiality')) {
        anonymizedCase.judges = caseData.judges.map(() => '[JUDGE_REDACTED]');
      }

      // Anonymize outcome data if it contains personal information
      anonymizedCase.outcome = this.anonymizeOutcome(caseData.outcome, dataSubject);

      this.auditLogger.logDataProcessing({
        action: 'legal_case_anonymization_completed',
        purpose: 'privacy_protection',
        dataSubject: dataSubject?.id,
        timestamp: new Date(),
        result: 'success'
      });

      return anonymizedCase;

    } catch (error) {
      this.auditLogger.logDataProcessing({
        action: 'legal_case_anonymization_failed',
        purpose: 'privacy_protection',
        dataSubject: dataSubject?.id,
        timestamp: new Date(),
        result: 'error'
      });

      throw new Error(`Case anonymization failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
    }
  }

  /**
   * Anonymize text content using specified patterns and methods
   */
  public anonymizeText(
    text: string,
    patterns: string[],
    defaultMethod: 'hash' | 'pseudonym' | 'redaction' | 'partial_masking' = 'pseudonym'
  ): string {
    let anonymizedText = text;

    patterns.forEach(patternName => {
      const patternInfo = DataAnonymizationService.UK_DATA_PATTERNS[patternName as keyof typeof DataAnonymizationService.UK_DATA_PATTERNS];
      
      if (!patternInfo) return;

      anonymizedText = anonymizedText.replace(patternInfo.pattern, (match) => {
        return this.applyAnonymizationMethod(match, defaultMethod, patternName);
      });
    });

    return anonymizedText;
  }

  /**
   * Anonymize party information with legal context preservation
   */
  private anonymizeParties(parties: any, dataSubject?: DataSubjectInfo): any {
    if (!parties || typeof parties !== 'object') return parties;

    const anonymizedParties = { ...parties };

    Object.keys(anonymizedParties).forEach(role => {
      if (typeof anonymizedParties[role] === 'string') {
        // Determine anonymization level based on role and consent
        let method: 'hash' | 'pseudonym' | 'redaction' = 'pseudonym';
        
        if (dataSubject?.consentLevel === 'full_anonymization') {
          method = 'redaction';
        } else if (['claimant', 'defendant', 'appellant', 'respondent'].includes(role)) {
          method = 'pseudonym'; // Maintain case structure while protecting identity
        }

        anonymizedParties[role] = this.applyAnonymizationMethod(
          anonymizedParties[role],
          method,
          'parties'
        );
      }
    });

    return anonymizedParties;
  }

  /**
   * Anonymize case outcome information
   */
  private anonymizeOutcome(outcome: any, dataSubject?: DataSubjectInfo): any {
    if (!outcome || typeof outcome !== 'object') return outcome;

    const anonymizedOutcome = { ...outcome };

    // Anonymize monetary amounts if present
    if (anonymizedOutcome.damages) {
      anonymizedOutcome.damages = this.anonymizeMonetaryAmount(anonymizedOutcome.damages);
    }

    if (anonymizedOutcome.costs) {
      anonymizedOutcome.costs = this.anonymizeMonetaryAmount(anonymizedOutcome.costs);
    }

    // Anonymize orders that might contain personal information
    if (Array.isArray(anonymizedOutcome.orders)) {
      anonymizedOutcome.orders = anonymizedOutcome.orders.map((order: string) => 
        this.anonymizeText(order, ['personalNames', 'addresses', 'phoneNumbers'], 'pseudonym')
      );
    }

    return anonymizedOutcome;
  }

  /**
   * Apply specific anonymization method to a piece of text
   */
  private applyAnonymizationMethod(
    text: string,
    method: 'hash' | 'pseudonym' | 'redaction' | 'partial_masking' | 'generalization',
    context: string
  ): string {
    switch (method) {
      case 'hash':
        return this.generateHash(text, context);

      case 'pseudonym':
        return this.generatePseudonym(text, context);

      case 'redaction':
        return '[REDACTED]';

      case 'partial_masking':
        return this.applyPartialMasking(text);

      case 'generalization':
        return this.applyGeneralization(text, context);

      default:
        return this.generatePseudonym(text, context);
    }
  }

  /**
   * Generate consistent hash for data
   */
  private generateHash(text: string, context: string): string {
    const hash = createHash('sha256')
      .update(text + this.config.hashingSalt + context)
      .digest('hex')
      .substring(0, 8)
      .toUpperCase();

    return `[${context.toUpperCase()}_${hash}]`;
  }

  /**
   * Generate consistent pseudonym
   */
  private generatePseudonym(text: string, context: string): string {
    const mappingTable = this.consistencyMappings.get(context);
    
    if (mappingTable && mappingTable.has(text)) {
      return mappingTable.get(text)!;
    }

    let pseudonym: string;

    if (context === 'personalNames') {
      pseudonym = this.generateNamePseudonym(text);
    } else if (context === 'addresses') {
      pseudonym = this.generateAddressPseudonym(text);
    } else if (context === 'phoneNumbers') {
      pseudonym = this.generatePhonePseudonym(text);
    } else if (context === 'emailAddresses') {
      pseudonym = this.generateEmailPseudonym(text);
    } else {
      // Generic pseudonym
      const hash = createHash('sha256')
        .update(text + this.config.pseudonymSeed + context)
        .digest('hex');
      
      pseudonym = `[${context.toUpperCase()}_${hash.substring(0, 6).toUpperCase()}]`;
    }

    // Store for consistency
    if (mappingTable && this.config.consistentMapping) {
      mappingTable.set(text, pseudonym);
    }

    return pseudonym;
  }

  /**
   * Generate realistic name pseudonym
   */
  private generateNamePseudonym(name: string): string {
    const commonSurnames = ['SMITH', 'JONES', 'TAYLOR', 'WILLIAMS', 'BROWN', 'DAVIES', 'EVANS', 'WILSON', 'THOMAS', 'ROBERTS'];
    const commonForenames = ['JOHN', 'DAVID', 'MICHAEL', 'ANDREW', 'STEPHEN', 'SARAH', 'HELEN', 'NICOLA', 'KAREN', 'LOUISE'];
    
    const hash = createHash('sha256').update(name + this.config.pseudonymSeed).digest('hex');
    const surnameIndex = parseInt(hash.substring(0, 2), 16) % commonSurnames.length;
    const forenameIndex = parseInt(hash.substring(2, 4), 16) % commonForenames.length;
    
    const title = name.match(/^(Mr|Mrs|Ms|Miss|Dr|Professor|Lord|Lady|Sir|Dame)/i);
    const titlePart = title ? title[0] : '';
    
    return `${titlePart} ${commonForenames[forenameIndex]} ${commonSurnames[surnameIndex]}`.trim();
  }

  /**
   * Generate address pseudonym
   */
  private generateAddressPseudonym(address: string): string {
    const streetTypes = ['Street', 'Road', 'Avenue', 'Lane', 'Close', 'Drive'];
    const streetNames = ['Victoria', 'Church', 'Mill', 'School', 'Station', 'King', 'Queen', 'High'];
    
    const hash = createHash('sha256').update(address + this.config.pseudonymSeed).digest('hex');
    const number = (parseInt(hash.substring(0, 2), 16) % 200) + 1;
    const streetIndex = parseInt(hash.substring(2, 4), 16) % streetNames.length;
    const typeIndex = parseInt(hash.substring(4, 6), 16) % streetTypes.length;
    
    return `${number} ${streetNames[streetIndex]} ${streetTypes[typeIndex]}`;
  }

  /**
   * Generate phone pseudonym
   */
  private generatePhonePseudonym(phone: string): string {
    const hash = createHash('sha256').update(phone + this.config.pseudonymSeed).digest('hex');
    const areaCode = '01' + (parseInt(hash.substring(0, 2), 16) % 90 + 10);
    const number = hash.substring(2, 8);
    
    return `${areaCode}${number}`;
  }

  /**
   * Generate email pseudonym
   */
  private generateEmailPseudonym(email: string): string {
    const domains = ['example.com', 'test.co.uk', 'sample.org.uk'];
    const hash = createHash('sha256').update(email + this.config.pseudonymSeed).digest('hex');
    const domainIndex = parseInt(hash.substring(0, 2), 16) % domains.length;
    const username = 'user' + hash.substring(2, 8);
    
    return `${username}@${domains[domainIndex]}`;
  }

  /**
   * Apply partial masking to text
   */
  private applyPartialMasking(text: string, showFirst: number = 2, showLast: number = 2, maskChar: string = '*'): string {
    if (text.length <= showFirst + showLast) {
      return maskChar.repeat(text.length);
    }

    const firstPart = text.substring(0, showFirst);
    const lastPart = text.substring(text.length - showLast);
    const middlePart = maskChar.repeat(text.length - showFirst - showLast);

    return firstPart + middlePart + lastPart;
  }

  /**
   * Apply generalization to data
   */
  private applyGeneralization(text: string, context: string): string {
    switch (context) {
      case 'postcodes':
        // Generalize to area only
        const postcode = text.toUpperCase().replace(/\s/g, '');
        return postcode.substring(0, postcode.length - 3) + 'XXX';

      case 'monetaryAmounts':
        return this.anonymizeMonetaryAmount(text);

      case 'addresses':
        // Generalize to area/district only
        const parts = text.split(' ');
        return parts.slice(-2).join(' ') + ' Area';

      default:
        return '[GENERALIZED]';
    }
  }

  /**
   * Anonymize monetary amounts using range generalization
   */
  private anonymizeMonetaryAmount(amount: number | string): string {
    const numAmount = typeof amount === 'string' ? parseFloat(amount.replace(/[£,]/g, '')) : amount;
    
    if (numAmount < 1000) return '£0 - £1,000';
    if (numAmount < 5000) return '£1,000 - £5,000';
    if (numAmount < 10000) return '£5,000 - £10,000';
    if (numAmount < 50000) return '£10,000 - £50,000';
    if (numAmount < 100000) return '£50,000 - £100,000';
    if (numAmount < 500000) return '£100,000 - £500,000';
    
    return '£500,000+';
  }

  /**
   * De-anonymize data (only possible for pseudonymized data with stored mappings)
   */
  public deanonymizeData(anonymizedText: string, context: string): string | null {
    const mappingTable = this.consistencyMappings.get(context);
    
    if (!mappingTable) return null;

    // Find original value by reverse lookup
    for (const [original, pseudonym] of mappingTable.entries()) {
      if (pseudonym === anonymizedText) {
        this.auditLogger.logDataProcessing({
          action: 'data_deanonymization',
          purpose: 'legitimate_access',
          timestamp: new Date(),
          method: context
        });

        return original;
      }
    }

    return null;
  }

  /**
   * Validate anonymization effectiveness
   */
  public validateAnonymization(originalText: string, anonymizedText: string): {
    effective: boolean;
    riskLevel: 'low' | 'medium' | 'high';
    identifiablePatterns: string[];
    recommendations: string[];
  } {
    const identifiablePatterns: string[] = [];
    const recommendations: string[] = [];

    // Check for remaining personal data patterns
    Object.entries(DataAnonymizationService.UK_DATA_PATTERNS).forEach(([name, pattern]) => {
      if (pattern.pattern.test(anonymizedText)) {
        identifiablePatterns.push(name);
      }
    });

    // Calculate risk level
    let riskLevel: 'low' | 'medium' | 'high' = 'low';
    
    if (identifiablePatterns.length > 3) {
      riskLevel = 'high';
      recommendations.push('Consider stronger anonymization methods');
    } else if (identifiablePatterns.length > 1) {
      riskLevel = 'medium';
      recommendations.push('Review anonymization for specific data types');
    }

    // Check for text similarity (simple check)
    const similarity = this.calculateSimilarity(originalText, anonymizedText);
    if (similarity > 0.8) {
      riskLevel = 'high';
      recommendations.push('Text too similar to original - increase anonymization strength');
    }

    return {
      effective: riskLevel === 'low',
      riskLevel,
      identifiablePatterns,
      recommendations
    };
  }

  /**
   * Simple text similarity calculation
   */
  private calculateSimilarity(text1: string, text2: string): number {
    const words1 = text1.toLowerCase().split(/\s+/);
    const words2 = text2.toLowerCase().split(/\s+/);
    
    const commonWords = words1.filter(word => words2.includes(word));
    return commonWords.length / Math.max(words1.length, words2.length);
  }

  /**
   * Generate anonymization report for compliance
   */
  public generateAnonymizationReport(): {
    totalAnonymizations: number;
    methodsUsed: { [method: string]: number };
    dataTypesProcessed: string[];
    lastAnonymization: Date;
    complianceStatus: 'compliant' | 'review_required';
  } {
    // In a real implementation, this would analyze stored anonymization logs
    return {
      totalAnonymizations: this.pseudonymMappings.size,
      methodsUsed: {
        'pseudonym': 0,
        'hash': 0,
        'redaction': 0,
        'partial_masking': 0
      },
      dataTypesProcessed: Object.keys(DataAnonymizationService.UK_DATA_PATTERNS),
      lastAnonymization: new Date(),
      complianceStatus: 'compliant'
    };
  }

  /**
   * Clear anonymization mappings (for GDPR erasure requests)
   */
  public clearMappings(context?: string): void {
    if (context) {
      this.consistencyMappings.get(context)?.clear();
    } else {
      this.consistencyMappings.clear();
      this.pseudonymMappings.clear();
    }

    this.auditLogger.logDataProcessing({
      action: 'anonymization_mappings_cleared',
      purpose: 'gdpr_erasure',
      timestamp: new Date(),
      method: context || 'all'
    });
  }
}

export default DataAnonymizationService;