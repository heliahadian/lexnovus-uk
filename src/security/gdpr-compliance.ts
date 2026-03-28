import { createHash } from 'crypto';
import { AuditLogger } from './audit-logger';

export interface GDPRConfig {
  dataRetentionDays: number;
  anonymizationThreshold: number;
  consentRequired: boolean;
  rightToErasure: boolean;
}

export interface DataSubject {
  id: string;
  email?: string;
  name?: string;
  role: 'solicitor' | 'barrister' | 'judge' | 'clerk' | 'admin' | 'researcher';
  consentGiven: boolean;
  consentDate?: Date;
  lastAccess?: Date;
}

export interface ProcessingPurpose {
  purpose: string;
  legalBasis: 'consent' | 'contract' | 'legal_obligation' | 'vital_interests' | 'public_task' | 'legitimate_interests';
  dataTypes: string[];
  retentionPeriod: number; // days
  description: string;
}

export interface GDPRDataMapping {
  fieldName: string;
  dataCategory: 'personal' | 'sensitive' | 'legal_professional_privilege' | 'public' | 'judicial';
  encryptionRequired: boolean;
  anonymizationMethod?: 'hash' | 'pseudonym' | 'redaction' | 'generalization';
  retentionDays: number;
  accessLevel: 'public' | 'authenticated' | 'legal_professional' | 'admin_only';
}

export class GDPRComplianceService {
  private config: GDPRConfig;
  private auditLogger: AuditLogger;
  
  // GDPR data mapping for UK court cases
  private static readonly DATA_MAPPINGS: GDPRDataMapping[] = [
    {
      fieldName: 'neutralCitation',
      dataCategory: 'public',
      encryptionRequired: false,
      retentionDays: -1, // Indefinite for public court records
      accessLevel: 'public'
    },
    {
      fieldName: 'caseName',
      dataCategory: 'public',
      encryptionRequired: false,
      retentionDays: -1,
      accessLevel: 'public'
    },
    {
      fieldName: 'judges',
      dataCategory: 'judicial',
      encryptionRequired: true,
      retentionDays: -1,
      accessLevel: 'authenticated'
    },
    {
      fieldName: 'parties',
      dataCategory: 'personal',
      encryptionRequired: true,
      anonymizationMethod: 'pseudonym',
      retentionDays: 2555, // 7 years as per UK legal requirements
      accessLevel: 'legal_professional'
    },
    {
      fieldName: 'fullText',
      dataCategory: 'legal_professional_privilege',
      encryptionRequired: true,
      retentionDays: 2555,
      accessLevel: 'legal_professional'
    },
    {
      fieldName: 'solicitorNotes',
      dataCategory: 'sensitive',
      encryptionRequired: true,
      anonymizationMethod: 'redaction',
      retentionDays: 2555,
      accessLevel: 'admin_only'
    }
  ];

  // Legal basis definitions for UK legal data processing
  private static readonly PROCESSING_PURPOSES: ProcessingPurpose[] = [
    {
      purpose: 'legal_research',
      legalBasis: 'legitimate_interests',
      dataTypes: ['case_citations', 'legal_precedents', 'court_decisions'],
      retentionPeriod: 2555, // 7 years
      description: 'Processing court decisions for legal research and analysis purposes'
    },
    {
      purpose: 'case_management',
      legalBasis: 'legal_obligation',
      dataTypes: ['case_files', 'client_data', 'court_documents'],
      retentionPeriod: 2555,
      description: 'Management of legal cases as required by Law Society regulations'
    },
    {
      purpose: 'judicial_administration',
      legalBasis: 'public_task',
      dataTypes: ['court_records', 'judgment_texts', 'case_outcomes'],
      retentionPeriod: -1, // Indefinite for judicial records
      description: 'Administration of justice and maintenance of judicial records'
    }
  ];

  constructor(config: GDPRConfig) {
    this.config = config;
    this.auditLogger = new AuditLogger();
  }

  /**
   * Check if data processing is lawful under GDPR for UK legal context
   */
  public isProcessingLawful(
    purpose: string, 
    dataTypes: string[], 
    dataSubject?: DataSubject
  ): { lawful: boolean; basis: string; reason?: string } {
    const processingPurpose = GDPRComplianceService.PROCESSING_PURPOSES.find(p => p.purpose === purpose);
    
    if (!processingPurpose) {
      return { lawful: false, basis: 'unknown', reason: 'Purpose not defined in legal framework' };
    }

    // Special handling for legal professional privilege
    if (dataTypes.includes('legal_professional_privilege')) {
      if (dataSubject?.role !== 'solicitor' && dataSubject?.role !== 'barrister') {
        return { 
          lawful: false, 
          basis: processingPurpose.legalBasis, 
          reason: 'Access to privileged communications requires legal professional status' 
        };
      }
    }

    // Check consent requirements for sensitive data
    if (processingPurpose.legalBasis === 'consent' && dataSubject) {
      if (!dataSubject.consentGiven) {
        return { lawful: false, basis: 'consent', reason: 'Consent not provided by data subject' };
      }
    }

    this.auditLogger.logDataProcessing({
      action: 'lawfulness_check',
      purpose,
      dataTypes,
      dataSubject: dataSubject?.id,
      result: 'lawful',
      legalBasis: processingPurpose.legalBasis,
      timestamp: new Date()
    });

    return { lawful: true, basis: processingPurpose.legalBasis };
  }

  /**
   * Generate privacy notice for UK legal data processing
   */
  public generatePrivacyNotice(): string {
    return `
PRIVACY NOTICE - LexNovus UK Legal Data Processing

Under the UK Data Protection Act 2018 and UK GDPR, we process legal data for the following purposes:

LAWFUL BASIS FOR PROCESSING:
• Legal Obligation (Article 6(1)(c)): Processing required for compliance with Law Society regulations
• Public Task (Article 6(1)(e)): Administration of justice and judicial record maintenance  
• Legitimate Interests (Article 6(1)(f)): Legal research and case analysis

YOUR RIGHTS:
• Right of access to your personal data
• Right to rectification of inaccurate data
• Right to erasure (where applicable - note: judicial records may be exempt)
• Right to restrict processing
• Right to data portability
• Right to object to processing
• Rights related to automated decision making

RETENTION PERIODS:
• Court decisions and judicial records: Retained indefinitely (public interest)
• Case files and client data: 7 years as per Law Society guidelines
• Research data: 7 years from last access

SPECIAL CATEGORIES:
Legal professional privilege is maintained in accordance with the Legal Services Act 2007.
All privileged communications are encrypted and access-controlled.

CONTACT: 
Data Protection Officer: dpo@lexnovus.uk
Information Commissioner's Office: ico.org.uk
    `;
  }

  /**
   * Check if data retention period has expired
   */
  public isRetentionExpired(dataMapping: GDPRDataMapping, createdAt: Date): boolean {
    if (dataMapping.retentionDays === -1) return false; // Indefinite retention
    
    const expiryDate = new Date(createdAt);
    expiryDate.setDate(expiryDate.getDate() + dataMapping.retentionDays);
    
    return new Date() > expiryDate;
  }

  /**
   * Handle data subject access request (Article 15)
   */
  public async handleAccessRequest(
    dataSubjectId: string, 
    requestType: 'access' | 'rectification' | 'erasure' | 'portability'
  ): Promise<{ success: boolean; data?: any; message: string }> {
    this.auditLogger.logDataSubjectRequest({
      action: `gdpr_${requestType}_request`,
      dataSubjectId,
      timestamp: new Date(),
      status: 'initiated'
    });

    try {
      switch (requestType) {
        case 'access':
          return await this.processAccessRequest(dataSubjectId);
        case 'erasure':
          return await this.processErasureRequest(dataSubjectId);
        case 'portability':
          return await this.processPortabilityRequest(dataSubjectId);
        default:
          throw new Error(`Unsupported request type: ${requestType}`);
      }
    } catch (error) {
      this.auditLogger.logDataSubjectRequest({
        action: `gdpr_${requestType}_request`,
        dataSubjectId,
        timestamp: new Date(),
        status: 'failed',
        error: error instanceof Error ? error.message : String(error) : 'Unknown error'
      });
      throw error;
    }
  }

  private async processAccessRequest(dataSubjectId: string) {
    // Implementation would query database for all data related to subject
    // This is a framework - actual implementation depends on database structure
    return {
      success: true,
      message: 'Access request processed. Data package will be provided within 30 days.',
      data: {
        personalData: {},
        processingActivities: [],
        retentionPeriods: {},
        recipients: []
      }
    };
  }

  private async processErasureRequest(dataSubjectId: string) {
    // Check if erasure is possible (judicial records may be exempt)
    const exemptData = this.checkErasureExemptions(dataSubjectId);
    
    if (exemptData.length > 0) {
      return {
        success: false,
        message: `Erasure not possible for judicial records: ${exemptData.join(', ')}. These are exempt under public interest grounds.`
      };
    }

    return {
      success: true,
      message: 'Erasure request processed. Non-exempt personal data has been removed.'
    };
  }

  private async processPortabilityRequest(dataSubjectId: string) {
    return {
      success: true,
      message: 'Data portability request processed. Structured data export provided.',
      data: {
        format: 'JSON',
        exportDate: new Date(),
        personalData: {}
      }
    };
  }

  private checkErasureExemptions(dataSubjectId: string): string[] {
    // Judicial records and published court decisions are typically exempt from erasure
    const exemptions = [];
    
    // Check for judicial exemptions
    exemptions.push('Published court decisions (public interest)');
    exemptions.push('Judicial administrative records (administration of justice)');
    
    return exemptions;
  }

  /**
   * Anonymize personal data in case content
   */
  public anonymizePersonalData(text: string, method: 'hash' | 'pseudonym' | 'redaction' = 'pseudonym'): string {
    let anonymizedText = text;

    // Common UK personal data patterns
    const patterns = {
      // Names (Mr/Mrs/Ms/Dr followed by surname)
      names: /\b(Mr|Mrs|Ms|Dr|Lord|Lady|Sir)\s+[A-Z][a-z]+\b/g,
      // UK postcodes
      postcodes: /\b[A-Z]{1,2}[0-9R][0-9A-Z]?\s*[0-9][A-Z]{2}\b/g,
      // UK phone numbers
      phoneNumbers: /\b(?:0[1-9]\d{8,9}|\+44[1-9]\d{8,9})\b/g,
      // Email addresses
      emails: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g,
      // National Insurance numbers
      ninumbers: /\b[A-Z]{2}[0-9]{6}[A-Z]?\b/g
    };

    switch (method) {
      case 'hash':
        Object.entries(patterns).forEach(([type, pattern]) => {
          anonymizedText = anonymizedText.replace(pattern, (match) => {
            const hash = createHash('sha256').update(match).digest('hex');
            return `[${type.toUpperCase()}_${hash.substring(0, 8)}]`;
          });
        });
        break;

      case 'pseudonym':
        const pseudonymMap: { [key: string]: string } = {};
        let pseudonymCounter = 1;

        Object.entries(patterns).forEach(([type, pattern]) => {
          anonymizedText = anonymizedText.replace(pattern, (match) => {
            if (!pseudonymMap[match]) {
              pseudonymMap[match] = `[${type.toUpperCase()}_${pseudonymCounter++}]`;
            }
            return pseudonymMap[match];
          });
        });
        break;

      case 'redaction':
        Object.values(patterns).forEach(pattern => {
          anonymizedText = anonymizedText.replace(pattern, '[REDACTED]');
        });
        break;
    }

    this.auditLogger.logDataProcessing({
      action: 'data_anonymization',
      method,
      timestamp: new Date(),
      fieldsProcessed: Object.keys(patterns)
    });

    return anonymizedText;
  }

  /**
   * Get GDPR data mappings for a specific field
   */
  public static getDataMapping(fieldName: string): GDPRDataMapping | undefined {
    return this.DATA_MAPPINGS.find(mapping => mapping.fieldName === fieldName);
  }

  /**
   * Get all processing purposes
   */
  public static getProcessingPurposes(): ProcessingPurpose[] {
    return [...this.PROCESSING_PURPOSES];
  }

  /**
   * Validate data processing compliance
   */
  public validateProcessingCompliance(
    fieldName: string, 
    accessLevel: string, 
    purpose: string
  ): { compliant: boolean; issues: string[] } {
    const mapping = GDPRComplianceService.getDataMapping(fieldName);
    const issues: string[] = [];

    if (!mapping) {
      issues.push(`No GDPR mapping defined for field: ${fieldName}`);
      return { compliant: false, issues };
    }

    // Check access level compliance
    const accessLevels = ['public', 'authenticated', 'legal_professional', 'admin_only'];
    const requiredLevel = accessLevels.indexOf(mapping.accessLevel);
    const requestedLevel = accessLevels.indexOf(accessLevel);

    if (requestedLevel < requiredLevel) {
      issues.push(`Insufficient access level. Required: ${mapping.accessLevel}, Requested: ${accessLevel}`);
    }

    // Check purpose compatibility
    const processingPurpose = GDPRComplianceService.PROCESSING_PURPOSES.find(p => p.purpose === purpose);
    if (!processingPurpose) {
      issues.push(`Invalid processing purpose: ${purpose}`);
    }

    return { compliant: issues.length === 0, issues };
  }
}

export default GDPRComplianceService;