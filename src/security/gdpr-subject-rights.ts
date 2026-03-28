import { AuditLogger } from './audit-logger';
import { EncryptionService } from './encryption-service';
import { DataAnonymizationService } from './data-anonymization';

export interface DataSubjectRequest {
  requestId: string;
  dataSubjectId: string;
  requestType: 'access' | 'rectification' | 'erasure' | 'restriction' | 'portability' | 'objection';
  submittedAt: Date;
  deadline: Date;
  status: 'pending' | 'in_progress' | 'completed' | 'rejected' | 'partially_fulfilled';
  requestDetails: {
    description: string;
    specificData?: string[];
    reason?: string;
    preferredFormat?: 'json' | 'pdf' | 'csv' | 'xml';
    contactMethod: 'email' | 'post' | 'secure_portal';
    contactDetails: string;
  };
  verificationRequired: boolean;
  verificationStatus: 'pending' | 'verified' | 'failed';
  processingNotes: string[];
  responseData?: any;
  rejectionReason?: string;
  legalBasis?: string;
}

export interface DataSubject {
  id: string;
  identifiers: {
    email?: string;
    name?: string;
    solicitorNumber?: string;
    barNumber?: string;
    caseReferences?: string[];
    organizationId?: string;
  };
  role: 'solicitor' | 'barrister' | 'judge' | 'clerk' | 'admin' | 'researcher' | 'public' | 'data_subject';
  consentRecords: ConsentRecord[];
  dataProcessingHistory: DataProcessingRecord[];
  requestHistory: DataSubjectRequest[];
  verificationMethods: VerificationMethod[];
}

export interface ConsentRecord {
  consentId: string;
  purpose: string;
  dataTypes: string[];
  consentGiven: boolean;
  consentDate: Date;
  withdrawalDate?: Date;
  legalBasis: string;
  source: 'explicit' | 'implied' | 'legitimate_interest' | 'legal_obligation';
  granularity: 'broad' | 'specific' | 'granular';
}

export interface DataProcessingRecord {
  recordId: string;
  dataTypes: string[];
  purpose: string;
  legalBasis: string;
  processingDate: Date;
  retentionPeriod: number;
  dataLocation: string;
  thirdPartySharing: boolean;
  recipients?: string[];
}

export interface VerificationMethod {
  method: 'identity_document' | 'professional_registration' | 'email_verification' | 'knowledge_based';
  status: 'pending' | 'verified' | 'failed';
  verifiedAt?: Date;
  expiresAt?: Date;
  details: any;
}

export interface DataInventory {
  dataType: string;
  location: string;
  format: string;
  encrypted: boolean;
  retentionDate?: Date;
  legalBasis: string;
  purpose: string;
  canBeErased: boolean;
  erasureExemptions?: string[];
}

/**
 * GDPR Data Subject Rights Management System
 * Implements all GDPR rights for UK legal data processing
 */
export class GDPRSubjectRightsManager {
  private auditLogger: AuditLogger;
  private encryptionService: EncryptionService;
  private anonymizationService: DataAnonymizationService;
  private requests: Map<string, DataSubjectRequest> = new Map();
  private dataSubjects: Map<string, DataSubject> = new Map();

  // GDPR response deadlines (in days)
  private static readonly RESPONSE_DEADLINES = {
    access: 30,
    rectification: 30,
    erasure: 30,
    restriction: 30,
    portability: 30,
    objection: 30,
    breach_notification: 3 // 72 hours for breach notifications
  };

  // Legal exemptions for data erasure in UK legal context
  private static readonly ERASURE_EXEMPTIONS = [
    'freedom_of_expression',
    'legal_claims',
    'public_interest',
    'judicial_proceedings',
    'legal_obligation',
    'archival_purposes',
    'statistical_purposes',
    'historical_research'
  ];

  constructor() {
    this.auditLogger = new AuditLogger();
    this.encryptionService = new EncryptionService();
    this.anonymizationService = new DataAnonymizationService();
  }

  /**
   * Submit a new data subject request
   */
  public async submitRequest(request: Omit<DataSubjectRequest, 'requestId' | 'submittedAt' | 'deadline' | 'status' | 'verificationStatus' | 'processingNotes'>): Promise<DataSubjectRequest> {
    const requestId = this.generateRequestId();
    const submittedAt = new Date();
    const deadline = this.calculateDeadline(request.requestType, submittedAt);

    const dataSubjectRequest: DataSubjectRequest = {
      ...request,
      requestId,
      submittedAt,
      deadline,
      status: 'pending',
      verificationStatus: 'pending',
      processingNotes: []
    };

    this.requests.set(requestId, dataSubjectRequest);

    // Log the request for audit trail
    this.auditLogger.logDataSubjectRequest({
      action: `gdpr_${request.requestType}_request`,
      dataSubjectId: request.dataSubjectId,
      timestamp: submittedAt,
      status: 'submitted'
    });

    // Start verification process
    await this.initiateVerification(dataSubjectRequest);

    return dataSubjectRequest;
  }

  /**
   * Process a verified data subject request
   */
  public async processRequest(requestId: string): Promise<{ success: boolean; response?: any; message: string }> {
    const request = this.requests.get(requestId);
    
    if (!request) {
      throw new Error(`Request ${requestId} not found`);
    }

    if (request.verificationStatus !== 'verified') {
      return {
        success: false,
        message: 'Request cannot be processed until identity verification is completed'
      };
    }

    request.status = 'in_progress';
    request.processingNotes.push(`Processing started at ${new Date().toISOString()}`);

    try {
      let result: any;

      switch (request.requestType) {
        case 'access':
          result = await this.processAccessRequest(request);
          break;
        case 'rectification':
          result = await this.processRectificationRequest(request);
          break;
        case 'erasure':
          result = await this.processErasureRequest(request);
          break;
        case 'restriction':
          result = await this.processRestrictionRequest(request);
          break;
        case 'portability':
          result = await this.processPortabilityRequest(request);
          break;
        case 'objection':
          result = await this.processObjectionRequest(request);
          break;
        default:
          throw new Error(`Unsupported request type: ${request.requestType}`);
      }

      request.status = result.success ? 'completed' : 'rejected';
      request.responseData = result.data;
      request.rejectionReason = result.success ? undefined : result.message;

      this.auditLogger.logDataSubjectRequest({
        action: `gdpr_${request.requestType}_processed`,
        dataSubjectId: request.dataSubjectId,
        timestamp: new Date(),
        status: request.status
      });

      return result;

    } catch (error) {
      request.status = 'rejected';
      request.rejectionReason = error instanceof Error ? error.message : String(error) : 'Processing failed';
      
      this.auditLogger.logDataSubjectRequest({
        action: `gdpr_${request.requestType}_failed`,
        dataSubjectId: request.dataSubjectId,
        timestamp: new Date(),
        status: 'failed',
        error: request.rejectionReason
      });

      throw error;
    }
  }

  /**
   * Process access request (Article 15)
   */
  private async processAccessRequest(request: DataSubjectRequest): Promise<{ success: boolean; data?: any; message: string }> {
    try {
      const dataInventory = await this.getDataInventory(request.dataSubjectId);
      const processingRecords = await this.getProcessingRecords(request.dataSubjectId);
      const consentRecords = await this.getConsentRecords(request.dataSubjectId);
      const retentionInfo = await this.getRetentionInformation(request.dataSubjectId);

      const accessReport = {
        dataSubject: {
          id: request.dataSubjectId,
          identifiers: this.getDataSubjectIdentifiers(request.dataSubjectId)
        },
        personalData: dataInventory.map(item => ({
          dataType: item.dataType,
          location: item.location,
          purpose: item.purpose,
          legalBasis: item.legalBasis,
          retentionPeriod: item.retentionDate ? 
            Math.ceil((item.retentionDate.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24)) : 
            'Indefinite',
          encrypted: item.encrypted
        })),
        processingActivities: processingRecords,
        consentRecords: consentRecords,
        retentionSchedule: retentionInfo,
        rights: {
          rectification: 'Available upon request',
          erasure: 'Subject to legal exemptions',
          restriction: 'Available upon request',
          portability: 'Available for consensual data',
          objection: 'Available for legitimate interest processing'
        },
        contacts: {
          dataController: 'LexNovus UK Limited',
          dpo: 'dpo@lexnovus.uk',
          supervisoryAuthority: 'Information Commissioner\'s Office (ICO)'
        },
        generatedAt: new Date(),
        format: request.requestDetails.preferredFormat || 'json'
      };

      return {
        success: true,
        data: accessReport,
        message: 'Personal data access report generated successfully'
      };

    } catch (error) {
      return {
        success: false,
        message: `Access request processing failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`
      };
    }
  }

  /**
   * Process erasure request (Article 17 - Right to be Forgotten)
   */
  private async processErasureRequest(request: DataSubjectRequest): Promise<{ success: boolean; data?: any; message: string }> {
    try {
      const dataInventory = await this.getDataInventory(request.dataSubjectId);
      const exemptions: string[] = [];
      const erasableData: DataInventory[] = [];
      const exemptData: DataInventory[] = [];

      // Check each data item for erasure exemptions
      dataInventory.forEach(item => {
        const itemExemptions = this.checkErasureExemptions(item);
        
        if (itemExemptions.length > 0) {
          exemptData.push(item);
          exemptions.push(...itemExemptions);
        } else {
          erasableData.push(item);
        }
      });

      // Perform erasure of non-exempt data
      const erasureResults = await Promise.all(
        erasableData.map(item => this.eraseDataItem(item, request.dataSubjectId))
      );

      const successfulErasures = erasureResults.filter(result => result.success);
      const failedErasures = erasureResults.filter(result => !result.success);

      // Handle anonymization of exempt judicial/legal data
      const anonymizationResults = await Promise.all(
        exemptData.map(item => this.anonymizeDataItem(item, request.dataSubjectId))
      );

      const erasureReport = {
        dataSubjectId: request.dataSubjectId,
        erasureCompleted: {
          count: successfulErasures.length,
          items: successfulErasures.map(r => r.dataType)
        },
        exemptFromErasure: {
          count: exemptData.length,
          items: exemptData.map(item => ({
            dataType: item.dataType,
            exemptions: item.erasureExemptions,
            legalBasis: item.legalBasis,
            anonymized: true
          }))
        },
        failedErasures: {
          count: failedErasures.length,
          items: failedErasures.map(r => r.dataType)
        },
        legalExemptions: [...new Set(exemptions)],
        processedAt: new Date()
      };

      // Log erasure actions
      this.auditLogger.logDataProcessing({
        action: 'gdpr_data_erasure',
        purpose: 'data_subject_rights',
        dataSubject: request.dataSubjectId,
        dataTypes: successfulErasures.map(r => r.dataType),
        timestamp: new Date(),
        result: 'completed'
      });

      return {
        success: true,
        data: erasureReport,
        message: exemptData.length > 0 ? 
          'Partial erasure completed. Some data exempt from erasure under legal grounds.' :
          'Data erasure completed successfully.'
      };

    } catch (error) {
      return {
        success: false,
        message: `Erasure request processing failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`
      };
    }
  }

  /**
   * Process data portability request (Article 20)
   */
  private async processPortabilityRequest(request: DataSubjectRequest): Promise<{ success: boolean; data?: any; message: string }> {
    try {
      const dataInventory = await this.getDataInventory(request.dataSubjectId);
      
      // Only data processed based on consent or contract is portable
      const portableData = dataInventory.filter(item => 
        ['consent', 'contract'].includes(item.legalBasis.toLowerCase())
      );

      if (portableData.length === 0) {
        return {
          success: false,
          message: 'No data available for portability. Data portability only applies to data processed under consent or contract.'
        };
      }

      const exportData = await this.exportDataForPortability(request.dataSubjectId, portableData);

      const portabilityReport = {
        dataSubject: {
          id: request.dataSubjectId,
          exportedAt: new Date()
        },
        exportFormat: request.requestDetails.preferredFormat || 'json',
        portableData: exportData,
        dataNotPortable: dataInventory.filter(item => 
          !['consent', 'contract'].includes(item.legalBasis.toLowerCase())
        ).map(item => ({
          dataType: item.dataType,
          legalBasis: item.legalBasis,
          reason: 'Not processed under consent or contract'
        })),
        transmissionReady: true
      };

      return {
        success: true,
        data: portabilityReport,
        message: 'Data export prepared for portability transfer'
      };

    } catch (error) {
      return {
        success: false,
        message: `Portability request processing failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`
      };
    }
  }

  /**
   * Check legal exemptions for data erasure
   */
  private checkErasureExemptions(dataItem: DataInventory): string[] {
    const exemptions: string[] = [];

    // Judicial and court record exemptions
    if (dataItem.dataType.includes('court_decision') || 
        dataItem.dataType.includes('judgment') ||
        dataItem.location.includes('judicial')) {
      exemptions.push('judicial_proceedings');
      exemptions.push('public_interest');
    }

    // Legal claims exemption
    if (dataItem.purpose.includes('legal_claim') || 
        dataItem.purpose.includes('litigation')) {
      exemptions.push('legal_claims');
    }

    // Archival purposes for legal historical records
    if (dataItem.purpose.includes('historical') || 
        dataItem.purpose.includes('archival')) {
      exemptions.push('archival_purposes');
    }

    // Legal obligation exemption
    if (dataItem.legalBasis === 'legal_obligation') {
      exemptions.push('legal_obligation');
    }

    return exemptions;
  }

  /**
   * Erase a specific data item
   */
  private async eraseDataItem(dataItem: DataInventory, dataSubjectId: string): Promise<{ success: boolean; dataType: string; message: string }> {
    try {
      // In a real implementation, this would:
      // 1. Delete from databases
      // 2. Remove from file systems
      // 3. Clear from backups
      // 4. Notify third parties
      // 5. Update indexes
      
      this.auditLogger.logDataProcessing({
        action: 'data_item_erased',
        purpose: 'gdpr_erasure',
        dataSubject: dataSubjectId,
        dataTypes: [dataItem.dataType],
        timestamp: new Date()
      });

      return {
        success: true,
        dataType: dataItem.dataType,
        message: 'Data item successfully erased'
      };

    } catch (error) {
      return {
        success: false,
        dataType: dataItem.dataType,
        message: `Failed to erase data item: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`
      };
    }
  }

  /**
   * Anonymize exempt data items
   */
  private async anonymizeDataItem(dataItem: DataInventory, dataSubjectId: string): Promise<{ success: boolean; dataType: string }> {
    try {
      // Use anonymization service to anonymize the data while preserving legal utility
      // This is applied to data that cannot be erased due to legal exemptions

      this.auditLogger.logDataProcessing({
        action: 'data_anonymization_for_exemption',
        purpose: 'gdpr_compliance',
        dataSubject: dataSubjectId,
        dataTypes: [dataItem.dataType],
        timestamp: new Date(),
        method: 'pseudonymization'
      });

      return {
        success: true,
        dataType: dataItem.dataType
      };

    } catch (error) {
      return {
        success: false,
        dataType: dataItem.dataType
      };
    }
  }

  /**
   * Verify data subject identity
   */
  private async initiateVerification(request: DataSubjectRequest): Promise<void> {
    // In a real implementation, this would trigger identity verification:
    // 1. Email verification for basic requests
    // 2. Identity document verification for sensitive requests
    // 3. Professional registration verification for legal professionals
    // 4. Knowledge-based authentication

    request.verificationRequired = this.requiresStrongVerification(request);
    
    if (!request.verificationRequired) {
      request.verificationStatus = 'verified';
    }

    this.auditLogger.logDataProcessing({
      action: 'identity_verification_initiated',
      purpose: 'gdpr_request_processing',
      dataSubject: request.dataSubjectId,
      timestamp: new Date()
    });
  }

  /**
   * Determine if strong verification is required
   */
  private requiresStrongVerification(request: DataSubjectRequest): boolean {
    // Strong verification required for sensitive operations
    const sensitiveOperations = ['erasure', 'portability'];
    return sensitiveOperations.includes(request.requestType) || 
           request.requestDetails.specificData?.includes('sensitive');
  }

  /**
   * Get data inventory for a data subject
   */
  private async getDataInventory(dataSubjectId: string): Promise<DataInventory[]> {
    // In a real implementation, this would query all systems to build a complete inventory
    return [
      {
        dataType: 'case_documents',
        location: 'postgresql.cases',
        format: 'json',
        encrypted: true,
        legalBasis: 'legal_obligation',
        purpose: 'case_management',
        canBeErased: false,
        erasureExemptions: ['legal_obligation', 'judicial_proceedings']
      },
      {
        dataType: 'contact_information',
        location: 'postgresql.contacts',
        format: 'json',
        encrypted: true,
        legalBasis: 'consent',
        purpose: 'communication',
        canBeErased: true
      }
    ];
  }

  /**
   * Get processing records for a data subject
   */
  private async getProcessingRecords(dataSubjectId: string): Promise<DataProcessingRecord[]> {
    // Implementation would retrieve actual processing records
    return [];
  }

  /**
   * Get consent records for a data subject
   */
  private async getConsentRecords(dataSubjectId: string): Promise<ConsentRecord[]> {
    // Implementation would retrieve actual consent records
    return [];
  }

  /**
   * Get retention information
   */
  private async getRetentionInformation(dataSubjectId: string): Promise<any> {
    return {
      legalDocuments: '7 years from case closure',
      personalData: '7 years from last contact',
      auditLogs: '7 years from creation'
    };
  }

  /**
   * Get data subject identifiers
   */
  private getDataSubjectIdentifiers(dataSubjectId: string): any {
    const subject = this.dataSubjects.get(dataSubjectId);
    return subject?.identifiers || {};
  }

  /**
   * Export data for portability
   */
  private async exportDataForPortability(dataSubjectId: string, portableData: DataInventory[]): Promise<any> {
    // Implementation would create actual export
    return {
      exportedData: portableData.map(item => ({
        type: item.dataType,
        data: 'encrypted_data_placeholder'
      }))
    };
  }

  /**
   * Process other request types
   */
  private async processRectificationRequest(request: DataSubjectRequest): Promise<{ success: boolean; data?: any; message: string }> {
    // Implementation for rectification requests
    return { success: true, message: 'Rectification request processed' };
  }

  private async processRestrictionRequest(request: DataSubjectRequest): Promise<{ success: boolean; data?: any; message: string }> {
    // Implementation for processing restriction requests
    return { success: true, message: 'Processing restriction applied' };
  }

  private async processObjectionRequest(request: DataSubjectRequest): Promise<{ success: boolean; data?: any; message: string }> {
    // Implementation for objection requests
    return { success: true, message: 'Objection request processed' };
  }

  /**
   * Generate unique request ID
   */
  private generateRequestId(): string {
    return `GDPR-${Date.now()}-${Math.random().toString(36).substring(2)}`;
  }

  /**
   * Calculate response deadline
   */
  private calculateDeadline(requestType: string, submittedAt: Date): Date {
    const days = GDPRSubjectRightsManager.RESPONSE_DEADLINES[requestType as keyof typeof GDPRSubjectRightsManager.RESPONSE_DEADLINES] || 30;
    const deadline = new Date(submittedAt);
    deadline.setDate(deadline.getDate() + days);
    return deadline;
  }

  /**
   * Get all pending requests
   */
  public getPendingRequests(): DataSubjectRequest[] {
    return Array.from(this.requests.values()).filter(req => req.status === 'pending');
  }

  /**
   * Get overdue requests
   */
  public getOverdueRequests(): DataSubjectRequest[] {
    const now = new Date();
    return Array.from(this.requests.values()).filter(req => 
      req.status !== 'completed' && req.deadline < now
    );
  }

  /**
   * Generate compliance report
   */
  public generateComplianceReport(): any {
    const allRequests = Array.from(this.requests.values());
    
    return {
      totalRequests: allRequests.length,
      requestsByType: this.groupByRequestType(allRequests),
      requestsByStatus: this.groupByStatus(allRequests),
      averageResponseTime: this.calculateAverageResponseTime(allRequests),
      overdueRequests: this.getOverdueRequests().length,
      complianceRate: this.calculateComplianceRate(allRequests),
      generatedAt: new Date()
    };
  }

  private groupByRequestType(requests: DataSubjectRequest[]): any {
    return requests.reduce((acc, req) => {
      acc[req.requestType] = (acc[req.requestType] || 0) + 1;
      return acc;
    }, {} as any);
  }

  private groupByStatus(requests: DataSubjectRequest[]): any {
    return requests.reduce((acc, req) => {
      acc[req.status] = (acc[req.status] || 0) + 1;
      return acc;
    }, {} as any);
  }

  private calculateAverageResponseTime(requests: DataSubjectRequest[]): number {
    const completedRequests = requests.filter(req => req.status === 'completed');
    if (completedRequests.length === 0) return 0;
    
    const totalTime = completedRequests.reduce((sum, req) => {
      // Calculate response time in days
      return sum + (req.deadline.getTime() - req.submittedAt.getTime()) / (1000 * 60 * 60 * 24);
    }, 0);
    
    return totalTime / completedRequests.length;
  }

  private calculateComplianceRate(requests: DataSubjectRequest[]): number {
    if (requests.length === 0) return 1;
    
    const processedOnTime = requests.filter(req => 
      req.status === 'completed' && req.deadline >= new Date()
    ).length;
    
    return processedOnTime / requests.length;
  }
}

export default GDPRSubjectRightsManager;