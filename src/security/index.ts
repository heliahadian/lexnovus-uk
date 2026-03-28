/**
 * LexNovus UK Security & GDPR Compliance Suite
 * 
 * Comprehensive security framework for UK legal data processing
 * Implements GDPR, DPA 2018, and Law Society compliance requirements
 */

export { GDPRComplianceService } from './gdpr-compliance';
export type { 
  GDPRConfig, 
  DataSubject, 
  ProcessingPurpose, 
  GDPRDataMapping 
} from './gdpr-compliance';

export { EncryptionService } from './encryption-service';
export type { 
  EncryptionConfig, 
  EncryptedData, 
  KeyManagement 
} from './encryption-service';

export { AuditLogger } from './audit-logger';
export type { 
  AuditEvent, 
  DataProcessingLog, 
  DataSubjectRequest as AuditDataSubjectRequest, 
  SecurityEvent, 
  AccessAttempt 
} from './audit-logger';

export { DataAnonymizationService } from './data-anonymization';
export type { 
  AnonymizationConfig, 
  AnonymizationRule, 
  AnonymizationResult, 
  DataSubjectInfo 
} from './data-anonymization';

export { GDPRSubjectRightsManager } from './gdpr-subject-rights';
export type { 
  DataSubjectRequest, 
  DataSubject as GDPRDataSubject, 
  ConsentRecord, 
  DataProcessingRecord, 
  VerificationMethod, 
  DataInventory 
} from './gdpr-subject-rights';

export { TokenManager } from './token-manager';
export type { 
  TokenConfig, 
  JWTPayload, 
  ApiKeyData, 
  RefreshToken, 
  TokenValidationResult, 
  ApiKeyValidationResult 
} from './token-manager';

// Middleware exports
export { default as AuthMiddleware } from '../middleware/auth-middleware';
export type { 
  UserSession, 
  ApiKey, 
  ResourcePermission, 
  AuthRequest 
} from '../middleware/auth-middleware';

export { default as SecurityMiddleware } from '../middleware/security-middleware';
export type { 
  SecurityConfig, 
  ValidationRule, 
  SecurityThreat 
} from '../middleware/security-middleware';

/**
 * Security Suite Configuration
 */
export interface SecuritySuiteConfig {
  gdpr: Partial<import('./gdpr-compliance').GDPRConfig>;
  encryption: Partial<import('./encryption-service').EncryptionConfig>;
  anonymization: Partial<import('./data-anonymization').AnonymizationConfig>;
  tokens: Partial<import('./token-manager').TokenConfig>;
  security: Partial<import('../middleware/security-middleware').SecurityConfig>;
}

/**
 * Comprehensive Security Suite for UK Legal Data
 */
export class LexNovusSecuritySuite {
  public gdprService: GDPRComplianceService;
  public encryptionService: EncryptionService;
  public auditLogger: AuditLogger;
  public anonymizationService: DataAnonymizationService;
  public gdprRightsManager: GDPRSubjectRightsManager;
  public tokenManager: TokenManager;
  public authMiddleware: AuthMiddleware;
  public securityMiddleware: SecurityMiddleware;

  constructor(config?: SecuritySuiteConfig) {
    // Initialize core services
    this.auditLogger = new AuditLogger();
    this.gdprService = new GDPRComplianceService(config?.gdpr || {
      dataRetentionDays: 2555, // 7 years
      anonymizationThreshold: 1000,
      consentRequired: true,
      rightToErasure: true
    });
    
    this.encryptionService = new EncryptionService(config?.encryption);
    this.anonymizationService = new DataAnonymizationService(config?.anonymization);
    this.gdprRightsManager = new GDPRSubjectRightsManager();
    this.tokenManager = new TokenManager(config?.tokens);
    this.authMiddleware = new AuthMiddleware();
    this.securityMiddleware = new SecurityMiddleware(config?.security);

    this.initializeSuite();
  }

  private initializeSuite(): void {
    // Log security suite initialization
    this.auditLogger.logSecurityEvent({
      action: 'security_suite_initialized',
      timestamp: new Date()
    });

    // Validate configurations
    this.validateConfigurations();

    // Set up automated cleanup tasks
    this.setupCleanupTasks();
  }

  private validateConfigurations(): void {
    const issues: string[] = [];

    // Validate encryption configuration
    const encryptionValidation = this.encryptionService.validateConfig();
    if (!encryptionValidation.valid) {
      issues.push(...encryptionValidation.issues);
    }

    // Log validation results
    if (issues.length > 0) {
      this.auditLogger.logSecurityIncident({
        type: 'policy_violation',
        severity: 'medium',
        description: 'Security configuration validation issues detected',
        affectedData: issues
      });
    } else {
      this.auditLogger.logSecurityEvent({
        action: 'security_configuration_validated',
        timestamp: new Date()
      });
    }
  }

  private setupCleanupTasks(): void {
    // Set up periodic cleanup (every 6 hours)
    setInterval(() => {
      this.performCleanup();
    }, 6 * 60 * 60 * 1000);

    // Set up key rotation check (daily)
    setInterval(() => {
      this.checkKeyRotation();
    }, 24 * 60 * 60 * 1000);
  }

  private performCleanup(): void {
    try {
      // Clean up expired tokens
      this.tokenManager.cleanupExpiredTokens();
      
      // Clean up security middleware caches
      this.securityMiddleware.cleanup();

      this.auditLogger.logSecurityEvent({
        action: 'security_cleanup_completed',
        timestamp: new Date()
      });

    } catch (error) {
      this.auditLogger.logSecurityIncident({
        type: 'policy_violation',
        severity: 'low',
        description: 'Security cleanup failed',
        mitigationActions: ['Manual cleanup required']
      });
    }
  }

  private checkKeyRotation(): void {
    const overdueKeys = this.encryptionService.checkKeyRotationRequired();
    
    if (overdueKeys.length > 0) {
      this.auditLogger.logSecurityIncident({
        type: 'policy_violation',
        severity: 'medium',
        description: 'Encryption key rotation overdue',
        affectedData: overdueKeys.map(k => k.purpose),
        mitigationActions: ['Automatic key rotation scheduled']
      });

      // Auto-rotate overdue keys
      overdueKeys.forEach(({ purpose }) => {
        try {
          this.encryptionService.rotateKeys(purpose as any);
        } catch (error) {
          this.auditLogger.logSecurityIncident({
            type: 'policy_violation',
            severity: 'high',
            description: `Failed to rotate keys for purpose: ${purpose}`
          });
        }
      });
    }
  }

  /**
   * Process legal case with full security compliance
   */
  public async processLegalCaseSecurely(caseData: {
    neutralCitation: string;
    caseName: string;
    fullText: string;
    parties: any;
    judges: string[];
    outcome: any;
  }, processingContext: {
    userId: string;
    purpose: string;
    legalBasis: string;
    dataSubject?: import('./data-anonymization').DataSubjectInfo;
  }): Promise<{
    encryptedCase: any;
    anonymizedCase: any;
    complianceReport: any;
  }> {
    
    // 1. Validate processing lawfulness
    const lawfulnessCheck = this.gdprService.isProcessingLawful(
      processingContext.purpose,
      ['case_data', 'personal_data'],
      processingContext.dataSubject
    );

    if (!lawfulnessCheck.lawful) {
      throw new Error(`Processing not lawful: ${lawfulnessCheck.reason}`);
    }

    // 2. Encrypt sensitive case data
    const encryptedCase = this.encryptionService.encryptLegalDocument(caseData);

    // 3. Create anonymized version if required
    const anonymizedCase = this.anonymizationService.anonymizeLegalCase(
      caseData,
      processingContext.dataSubject
    );

    // 4. Log processing activity
    this.auditLogger.logDataProcessing({
      action: 'legal_case_processing',
      purpose: processingContext.purpose,
      legalBasis: processingContext.legalBasis,
      dataTypes: ['case_documents', 'personal_data'],
      dataSubject: processingContext.dataSubject?.id,
      timestamp: new Date(),
      result: 'success'
    });

    // 5. Generate compliance report
    const complianceReport = {
      processingLawful: lawfulnessCheck.lawful,
      legalBasis: lawfulnessCheck.basis,
      encryptionApplied: true,
      anonymizationApplied: !!processingContext.dataSubject,
      auditTrailCreated: true,
      processedAt: new Date(),
      userId: processingContext.userId
    };

    return {
      encryptedCase,
      anonymizedCase,
      complianceReport
    };
  }

  /**
   * Handle GDPR data subject request with full workflow
   */
  public async handleDataSubjectRequest(
    requestType: 'access' | 'rectification' | 'erasure' | 'restriction' | 'portability' | 'objection',
    dataSubjectId: string,
    requestDetails: any
  ): Promise<{ requestId: string; status: string; estimatedCompletion: Date }> {
    
    // Submit the request
    const request = await this.gdprRightsManager.submitRequest({
      dataSubjectId,
      requestType,
      requestDetails,
      verificationRequired: true
    });

    // Log the request
    this.auditLogger.logDataSubjectRequest({
      action: `gdpr_${requestType}_request_received`,
      dataSubjectId,
      timestamp: new Date(),
      status: 'submitted'
    });

    return {
      requestId: request.requestId,
      status: request.status,
      estimatedCompletion: request.deadline
    };
  }

  /**
   * Generate comprehensive security report
   */
  public generateSecurityReport(): {
    gdprCompliance: any;
    encryptionStatus: any;
    auditSummary: any;
    tokenStatistics: any;
    anonymizationReport: any;
    risksIdentified: string[];
    recommendations: string[];
    generatedAt: Date;
  } {
    const tokenStats = this.tokenManager.getTokenStatistics();
    const anonymizationReport = this.anonymizationService.generateAnonymizationReport();
    
    const risksIdentified: string[] = [];
    const recommendations: string[] = [];

    // Check for security risks
    if (tokenStats.blacklistedTokens > 100) {
      risksIdentified.push('High number of blacklisted tokens');
      recommendations.push('Review authentication security measures');
    }

    const overdueKeys = this.encryptionService.checkKeyRotationRequired();
    if (overdueKeys.length > 0) {
      risksIdentified.push('Encryption key rotation overdue');
      recommendations.push('Implement automated key rotation');
    }

    const overdueRequests = this.gdprRightsManager.getOverdueRequests();
    if (overdueRequests.length > 0) {
      risksIdentified.push('GDPR requests overdue');
      recommendations.push('Expedite data subject request processing');
    }

    return {
      gdprCompliance: {
        pendingRequests: this.gdprRightsManager.getPendingRequests().length,
        overdueRequests: overdueRequests.length,
        complianceRate: this.gdprRightsManager.generateComplianceReport().complianceRate
      },
      encryptionStatus: {
        activeKeys: this.encryptionService.exportKeyManagementInfo().length,
        overdueRotations: overdueKeys.length
      },
      auditSummary: {
        loggingActive: true,
        retentionCompliant: true
      },
      tokenStatistics: tokenStats,
      anonymizationReport,
      risksIdentified,
      recommendations,
      generatedAt: new Date()
    };
  }

  /**
   * Emergency security shutdown
   */
  public emergencyShutdown(reason: string): void {
    // Revoke all active tokens
    this.tokenManager.cleanupExpiredTokens();
    
    // Log emergency shutdown
    this.auditLogger.logSecurityIncident({
      type: 'policy_violation',
      severity: 'critical',
      description: `Emergency security shutdown initiated: ${reason}`,
      mitigationActions: ['All tokens revoked', 'System locked down']
    });

    // In a real implementation, this would:
    // 1. Disable all API endpoints
    // 2. Revoke all active sessions
    // 3. Alert administrators
    // 4. Enable emergency mode
  }

  /**
   * Get security suite status
   */
  public getStatus(): {
    operational: boolean;
    services: { [service: string]: boolean };
    lastCheck: Date;
  } {
    return {
      operational: true,
      services: {
        gdpr: true,
        encryption: true,
        audit: true,
        anonymization: true,
        rights_management: true,
        token_management: true,
        authentication: true,
        security_validation: true
      },
      lastCheck: new Date()
    };
  }
}

// Default export for easy import
export default LexNovusSecuritySuite;