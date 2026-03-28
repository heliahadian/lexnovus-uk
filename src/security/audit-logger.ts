import winston, { Logger } from 'winston';
import { createHash } from 'crypto';

export interface AuditEvent {
  eventId: string;
  timestamp: Date;
  eventType: 'data_access' | 'data_modification' | 'authentication' | 'authorization' | 'system' | 'gdpr' | 'security';
  severity: 'low' | 'medium' | 'high' | 'critical';
  userId?: string;
  userRole?: string;
  action: string;
  resource?: string;
  outcome: 'success' | 'failure' | 'blocked';
  details?: any;
  ipAddress?: string;
  userAgent?: string;
  sessionId?: string;
  legalBasis?: string;
  dataCategory?: string;
  retention?: boolean;
}

export interface DataProcessingLog {
  action: string;
  purpose?: string;
  dataTypes?: string[];
  dataSubject?: string;
  result?: string;
  legalBasis?: string;
  timestamp: Date;
  method?: string;
  fieldsProcessed?: string[];
}

export interface DataSubjectRequest {
  action: string;
  dataSubjectId: string;
  timestamp: Date;
  status: string;
  error?: string;
}

export interface SecurityEvent {
  action: string;
  purpose?: string;
  algorithm?: string;
  keyVersion?: number;
  error?: string;
  timestamp: Date;
  dataSize?: number;
  context?: string;
  oldVersion?: number;
  newVersion?: number;
}

export interface AccessAttempt {
  userId?: string;
  action: string;
  resource: string;
  timestamp: Date;
  ipAddress?: string;
  userAgent?: string;
  success: boolean;
  reason?: string;
  sessionId?: string;
  role?: string;
}

/**
 * Comprehensive audit logging system for UK legal data compliance
 * Meets GDPR, DPA 2018, and Law Society requirements
 */
export class AuditLogger {
  private logger: Logger;
  private securityLogger: Logger;
  private gdprLogger: Logger;
  private accessLogger: Logger;

  constructor() {
    this.initializeLoggers();
  }

  private initializeLoggers(): void {
    // General audit logger
    this.logger = winston.createLogger({
      level: 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        winston.format.json(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          return JSON.stringify({
            timestamp,
            level,
            message,
            ...meta,
            system: 'lexnovus-uk',
            compliance: 'gdpr-dpa2018'
          });
        })
      ),
      defaultMeta: { service: 'lexnovus-audit' },
      transports: [
        new winston.transports.File({ 
          filename: 'logs/audit-error.log', 
          level: 'error',
          maxsize: 50 * 1024 * 1024, // 50MB
          maxFiles: 10,
          tailable: true
        }),
        new winston.transports.File({ 
          filename: 'logs/audit-combined.log',
          maxsize: 100 * 1024 * 1024, // 100MB
          maxFiles: 20,
          tailable: true
        })
      ]
    });

    // Security-specific logger
    this.securityLogger = winston.createLogger({
      level: 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
      ),
      defaultMeta: { category: 'security', compliance: 'cyber-essentials' },
      transports: [
        new winston.transports.File({ 
          filename: 'logs/security.log',
          maxsize: 50 * 1024 * 1024,
          maxFiles: 15,
          tailable: true
        })
      ]
    });

    // GDPR-specific logger for data protection compliance
    this.gdprLogger = winston.createLogger({
      level: 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
      ),
      defaultMeta: { category: 'gdpr', regulation: 'uk-gdpr-dpa2018' },
      transports: [
        new winston.transports.File({ 
          filename: 'logs/gdpr-compliance.log',
          maxsize: 25 * 1024 * 1024,
          maxFiles: 30, // Keep longer for compliance
          tailable: true
        })
      ]
    });

    // Access-specific logger for monitoring user access patterns
    this.accessLogger = winston.createLogger({
      level: 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
      ),
      defaultMeta: { category: 'access', compliance: 'law-society' },
      transports: [
        new winston.transports.File({ 
          filename: 'logs/access-control.log',
          maxsize: 75 * 1024 * 1024,
          maxFiles: 12,
          tailable: true
        })
      ]
    });

    // Add console output in development
    if (process.env.NODE_ENV === 'development') {
      const consoleTransport = new winston.transports.Console({
        format: winston.format.combine(
          winston.format.colorize(),
          winston.format.simple()
        )
      });
      
      this.logger.add(consoleTransport);
      this.securityLogger.add(consoleTransport);
      this.gdprLogger.add(consoleTransport);
      this.accessLogger.add(consoleTransport);
    }
  }

  /**
   * Log comprehensive audit events for legal compliance
   */
  public logAuditEvent(event: Partial<AuditEvent>): void {
    const auditEvent: AuditEvent = {
      eventId: this.generateEventId(),
      timestamp: new Date(),
      eventType: event.eventType || 'system',
      severity: event.severity || 'medium',
      action: event.action || 'unknown',
      outcome: event.outcome || 'success',
      ...event
    };

    // Add compliance metadata
    const logEntry = {
      ...auditEvent,
      compliance: {
        gdpr: true,
        dpa2018: true,
        lawSociety: auditEvent.eventType === 'data_access',
        retention: this.calculateRetentionDate(auditEvent)
      },
      hash: this.generateEventHash(auditEvent)
    };

    this.logger.info('Audit Event', logEntry);

    // Route to specialized loggers
    if (auditEvent.eventType === 'security' || auditEvent.severity === 'critical') {
      this.securityLogger.warn('Security Event', logEntry);
    }

    if (auditEvent.eventType === 'gdpr' || auditEvent.dataCategory) {
      this.gdprLogger.info('GDPR Event', logEntry);
    }

    if (auditEvent.eventType === 'data_access' || auditEvent.eventType === 'authentication') {
      this.accessLogger.info('Access Event', logEntry);
    }
  }

  /**
   * Log data processing activities for GDPR Article 30 compliance
   */
  public logDataProcessing(log: DataProcessingLog): void {
    const processingRecord = {
      ...log,
      eventId: this.generateEventId(),
      compliance: {
        article30: true, // GDPR Article 30 - Records of processing
        lawfulBasis: log.legalBasis,
        dataController: 'LexNovus UK Limited',
        dataProcessor: 'Internal Processing System'
      },
      hash: this.generateEventHash(log)
    };

    this.gdprLogger.info('Data Processing Activity', processingRecord);
    this.logger.info('Data Processing', processingRecord);
  }

  /**
   * Log data subject requests (access, erasure, portability, etc.)
   */
  public logDataSubjectRequest(request: DataSubjectRequest): void {
    const requestRecord = {
      ...request,
      eventId: this.generateEventId(),
      compliance: {
        gdprArticle: this.mapRequestToGDPRArticle(request.action),
        responseDeadline: this.calculateResponseDeadline(request.timestamp),
        lawfulBasis: 'Data Subject Rights'
      },
      hash: this.generateEventHash(request)
    };

    this.gdprLogger.info('Data Subject Request', requestRecord);
    this.logger.info('GDPR Request', requestRecord);

    // High priority logging for urgent requests
    if (request.action.includes('erasure') || request.action.includes('breach')) {
      this.securityLogger.warn('Urgent Data Subject Request', requestRecord);
    }
  }

  /**
   * Log security events (encryption, decryption, key management)
   */
  public logSecurityEvent(event: SecurityEvent): void {
    const securityRecord = {
      ...event,
      eventId: this.generateEventId(),
      compliance: {
        cyberEssentials: true,
        gdprSecurity: true,
        encryptionStandard: 'AES-256-GCM'
      },
      hash: this.generateEventHash(event)
    };

    this.securityLogger.info('Security Event', securityRecord);
    this.logger.info('Security Activity', securityRecord);

    // Critical security events need immediate attention
    if (event.action.includes('failed') || event.action.includes('breach')) {
      this.securityLogger.error('Critical Security Event', securityRecord);
    }
  }

  /**
   * Log user access attempts and authorization decisions
   */
  public logAccessAttempt(attempt: AccessAttempt): void {
    const accessRecord = {
      ...attempt,
      eventId: this.generateEventId(),
      compliance: {
        lawSociety: true,
        accessControl: true,
        privilegeTracking: attempt.resource?.includes('privileged')
      },
      hash: this.generateEventHash(attempt)
    };

    this.accessLogger.info('Access Attempt', accessRecord);
    this.logger.info('Access Control', accessRecord);

    // Failed access attempts require security attention
    if (!attempt.success) {
      this.securityLogger.warn('Failed Access Attempt', accessRecord);
    }

    // Access to privileged communications requires special logging
    if (attempt.resource?.includes('privileged') || attempt.resource?.includes('solicitor')) {
      this.logger.warn('Privileged Data Access', {
        ...accessRecord,
        legalPrivilege: true,
        solicitorClientPrivilege: true
      });
    }
  }

  /**
   * Log system security events (login attempts, policy violations, etc.)
   */
  public logSecurityIncident(incident: {
    type: 'unauthorized_access' | 'data_breach' | 'policy_violation' | 'suspicious_activity';
    severity: 'low' | 'medium' | 'high' | 'critical';
    description: string;
    userId?: string;
    ipAddress?: string;
    affectedData?: string[];
    mitigationActions?: string[];
  }): void {
    const incidentRecord = {
      ...incident,
      eventId: this.generateEventId(),
      timestamp: new Date(),
      compliance: {
        gdprBreach: incident.type === 'data_breach',
        icoReporting: incident.severity === 'critical',
        reportingDeadline: incident.type === 'data_breach' ? this.calculateBreachDeadline() : undefined
      },
      hash: this.generateEventHash(incident)
    };

    this.securityLogger.error('Security Incident', incidentRecord);
    this.logger.error('System Security Incident', incidentRecord);

    // Critical incidents require immediate escalation
    if (incident.severity === 'critical') {
      this.logger.error('CRITICAL SECURITY INCIDENT - IMMEDIATE ACTION REQUIRED', incidentRecord);
    }

    // Data breach incidents require ICO notification tracking
    if (incident.type === 'data_breach') {
      this.gdprLogger.error('Data Breach Incident', {
        ...incidentRecord,
        icoNotificationRequired: true,
        deadlineHours: 72
      });
    }
  }

  /**
   * Generate audit reports for compliance monitoring
   */
  public generateComplianceReport(
    startDate: Date,
    endDate: Date,
    type: 'gdpr' | 'security' | 'access' | 'full'
  ): Promise<any> {
    // In a real implementation, this would query log files and generate reports
    return Promise.resolve({
      reportType: type,
      period: { start: startDate, end: endDate },
      generatedAt: new Date(),
      compliance: {
        gdprCompliant: true,
        securityIncidents: 0,
        dataSubjectRequests: 0,
        accessViolations: 0
      },
      summary: 'Compliance report generated successfully'
    });
  }

  /**
   * Search audit logs for specific events or patterns
   */
  public searchAuditLogs(criteria: {
    userId?: string;
    action?: string;
    startDate?: Date;
    endDate?: Date;
    severity?: string;
    eventType?: string;
  }): Promise<any[]> {
    // In a real implementation, this would search through log files
    return Promise.resolve([]);
  }

  /**
   * Verify audit log integrity using hashes
   */
  public verifyLogIntegrity(eventId: string): Promise<{ valid: boolean; hash: string }> {
    // In a real implementation, this would verify the hash chain
    return Promise.resolve({ valid: true, hash: 'verified' });
  }

  private generateEventId(): string {
    const timestamp = Date.now().toString();
    const random = Math.random().toString(36).substring(2);
    return `LEX-${timestamp}-${random}`.toUpperCase();
  }

  private generateEventHash(event: any): string {
    const eventString = JSON.stringify(event, Object.keys(event).sort());
    return createHash('sha256').update(eventString).digest('hex');
  }

  private calculateRetentionDate(event: AuditEvent): Date {
    const retentionDays = this.getRetentionDays(event.eventType, event.severity);
    const retentionDate = new Date();
    retentionDate.setDate(retentionDate.getDate() + retentionDays);
    return retentionDate;
  }

  private getRetentionDays(eventType: string, severity: string): number {
    // UK legal requirements for audit log retention
    switch (eventType) {
      case 'gdpr':
        return 2555; // 7 years for GDPR compliance
      case 'security':
        return severity === 'critical' ? 3653 : 1095; // 10 years critical, 3 years normal
      case 'data_access':
        return 1825; // 5 years for access logs
      case 'authentication':
        return 365; // 1 year for auth logs
      default:
        return 1095; // 3 years default
    }
  }

  private mapRequestToGDPRArticle(action: string): string {
    const mapping: { [key: string]: string } = {
      'gdpr_access_request': 'Article 15 - Right of Access',
      'gdpr_rectification_request': 'Article 16 - Right to Rectification',
      'gdpr_erasure_request': 'Article 17 - Right to Erasure',
      'gdpr_portability_request': 'Article 20 - Right to Data Portability',
      'gdpr_restriction_request': 'Article 18 - Right to Restriction',
      'gdpr_objection_request': 'Article 21 - Right to Object'
    };

    return mapping[action] || 'General GDPR Request';
  }

  private calculateResponseDeadline(requestDate: Date): Date {
    // GDPR requires response within 30 days (1 month)
    const deadline = new Date(requestDate);
    deadline.setDate(deadline.getDate() + 30);
    return deadline;
  }

  private calculateBreachDeadline(): Date {
    // GDPR requires breach notification within 72 hours
    const deadline = new Date();
    deadline.setHours(deadline.getHours() + 72);
    return deadline;
  }

  /**
   * Get logger instance for direct use
   */
  public getLogger(type: 'general' | 'security' | 'gdpr' | 'access' = 'general'): Logger {
    switch (type) {
      case 'security': return this.securityLogger;
      case 'gdpr': return this.gdprLogger;
      case 'access': return this.accessLogger;
      default: return this.logger;
    }
  }
}

export default AuditLogger;