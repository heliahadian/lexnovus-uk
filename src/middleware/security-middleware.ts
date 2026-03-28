import { Request, Response, NextFunction } from 'express';
import { createHash } from 'crypto';
import { AuditLogger } from '../security/audit-logger';

export interface SecurityConfig {
  maxRequestSize: number; // bytes
  allowedContentTypes: string[];
  rateLimitWindow: number; // minutes
  rateLimitMax: number; // requests per window
  enableCSRFProtection: boolean;
  enableXSSProtection: boolean;
  enableSQLInjectionProtection: boolean;
  enableFileUploadValidation: boolean;
  trustedProxies: string[];
}

export interface ValidationRule {
  field: string;
  type: 'string' | 'number' | 'email' | 'phone' | 'postcode' | 'case_reference' | 'uuid' | 'date';
  required: boolean;
  maxLength?: number;
  minLength?: number;
  pattern?: RegExp;
  sanitize: boolean;
  allowHTML: boolean;
}

export interface SecurityThreat {
  type: 'xss' | 'sql_injection' | 'csrf' | 'file_upload' | 'rate_limit' | 'malformed_data' | 'unauthorized_content';
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  payload?: string;
  blocked: boolean;
}

/**
 * Comprehensive security middleware for UK legal data processing
 * Implements defense against common web application vulnerabilities
 */
export class SecurityMiddleware {
  private config: SecurityConfig;
  private auditLogger: AuditLogger;
  private rateLimitStore: Map<string, { count: number; resetTime: Date }> = new Map();
  private csrfTokens: Map<string, { token: string; expires: Date }> = new Map();

  private static readonly DEFAULT_CONFIG: SecurityConfig = {
    maxRequestSize: 50 * 1024 * 1024, // 50MB for legal documents
    allowedContentTypes: [
      'application/json',
      'application/pdf',
      'text/plain',
      'text/html',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ],
    rateLimitWindow: 15, // 15 minutes
    rateLimitMax: 1000, // 1000 requests per 15 minutes per IP
    enableCSRFProtection: true,
    enableXSSProtection: true,
    enableSQLInjectionProtection: true,
    enableFileUploadValidation: true,
    trustedProxies: ['127.0.0.1', '::1']
  };

  // Dangerous patterns that should be blocked in UK legal context
  private static readonly SECURITY_PATTERNS = {
    xss: [
      /<script[^>]*>.*?<\/script>/gi,
      /javascript:/gi,
      /on\w+\s*=/gi,
      /<iframe[^>]*>/gi,
      /<object[^>]*>/gi,
      /<embed[^>]*>/gi,
      /expression\s*\(/gi,
      /@import/gi,
      /vbscript:/gi
    ],
    
    sqlInjection: [
      /('|(\\')|(;)|(\\;)|(--)|(%27)|(%3B)|(%3D))/gi,
      /\b(union|select|insert|update|delete|drop|create|alter|exec|execute)\b/gi,
      /\b(or|and)\s+\w+\s*=\s*\w+/gi,
      /\b(or|and)\s+[\d\w]+\s*=\s*[\d\w]+/gi,
      /'.*or.*'.*=/gi,
      /'.*and.*'.*=/gi,
      /\bxp_\w+/gi,
      /\bsp_\w+/gi
    ],
    
    pathTraversal: [
      /\.\.\//g,
      /\.\.\\/g,
      /%2e%2e%2f/gi,
      /%252e%252e%252f/gi,
      /\.\.%2f/gi,
      /%2e%2e/gi
    ],
    
    commandInjection: [
      /[;&|`$(){}[\]]/g,
      /\b(cat|ls|pwd|whoami|id|uname|nc|netcat|wget|curl)\b/gi,
      /\$\([^)]*\)/g,
      /`[^`]*`/g
    ],
    
    legalContentValidation: [
      // Validate UK legal citation formats
      /^\[[0-9]{4}\]\s+(UKSC|EWCA|EWHC|UKUT|UKFTT)/,
      // Validate UK court names
      /^(Supreme Court|Court of Appeal|High Court|Upper Tribunal|First-tier Tribunal)/
    ]
  };

  // Validation rules for UK legal data
  private static readonly LEGAL_VALIDATION_RULES: ValidationRule[] = [
    {
      field: 'neutralCitation',
      type: 'case_reference',
      required: true,
      maxLength: 100,
      pattern: /^\[[0-9]{4}\]\s+(UKSC|EWCA|EWHC|UKUT|UKFTT)\s+(Civ|Crim|Admin|Ch|Fam|QB)\s+\d+$/,
      sanitize: true,
      allowHTML: false
    },
    {
      field: 'caseName',
      type: 'string',
      required: true,
      maxLength: 500,
      sanitize: true,
      allowHTML: false
    },
    {
      field: 'court',
      type: 'string',
      required: true,
      maxLength: 200,
      pattern: /^(Supreme Court|Court of Appeal \((Civil|Criminal)\)|High Court \((King's Bench|Chancery|Family|Administrative)\)|Upper Tribunal|First-tier Tribunal)$/,
      sanitize: true,
      allowHTML: false
    },
    {
      field: 'judgmentDate',
      type: 'date',
      required: true,
      sanitize: true,
      allowHTML: false
    },
    {
      field: 'sourceUrl',
      type: 'string',
      required: true,
      maxLength: 500,
      pattern: /^https:\/\/(www\.)?bailii\.org\//,
      sanitize: true,
      allowHTML: false
    },
    {
      field: 'fullText',
      type: 'string',
      required: false,
      maxLength: 10000000, // 10MB for full legal text
      sanitize: true,
      allowHTML: false
    }
  ];

  constructor(config?: Partial<SecurityConfig>) {
    this.config = { ...SecurityMiddleware.DEFAULT_CONFIG, ...config };
    this.auditLogger = new AuditLogger();
  }

  /**
   * Main security validation middleware
   */
  public validateSecurity = (req: Request, res: Response, next: NextFunction): void => {
    const threats: SecurityThreat[] = [];
    const clientIP = this.getClientIP(req);

    try {
      // Rate limiting check
      if (!this.checkRateLimit(clientIP)) {
        threats.push({
          type: 'rate_limit',
          severity: 'medium',
          description: 'Rate limit exceeded',
          blocked: true
        });
      }

      // Request size validation
      const contentLength = parseInt(req.get('content-length') || '0', 10);
      if (contentLength > this.config.maxRequestSize) {
        threats.push({
          type: 'malformed_data',
          severity: 'medium',
          description: 'Request size exceeds maximum allowed',
          blocked: true
        });
      }

      // Content type validation
      const contentType = req.get('content-type') || '';
      if (req.method !== 'GET' && !this.isAllowedContentType(contentType)) {
        threats.push({
          type: 'unauthorized_content',
          severity: 'medium',
          description: 'Unsupported content type',
          payload: contentType,
          blocked: true
        });
      }

      // XSS protection
      if (this.config.enableXSSProtection) {
        const xssThreats = this.detectXSS(req);
        threats.push(...xssThreats);
      }

      // SQL injection protection
      if (this.config.enableSQLInjectionProtection) {
        const sqlThreats = this.detectSQLInjection(req);
        threats.push(...sqlThreats);
      }

      // CSRF protection for state-changing requests
      if (this.config.enableCSRFProtection && ['POST', 'PUT', 'DELETE'].includes(req.method)) {
        const csrfThreat = this.validateCSRFToken(req);
        if (csrfThreat) {
          threats.push(csrfThreat);
        }
      }

      // Check for blocked threats
      const blockedThreats = threats.filter(t => t.blocked);
      if (blockedThreats.length > 0) {
        this.handleSecurityThreat(req, blockedThreats);
        res.status(400).json({
          error: 'Security violation detected',
          threats: blockedThreats.map(t => ({
            type: t.type,
            description: t.description
          }))
        });
        return;
      }

      // Log non-blocked threats for monitoring
      if (threats.length > 0) {
        this.auditLogger.logSecurityIncident({
          type: 'suspicious_activity',
          severity: 'low',
          description: 'Potential security threats detected but not blocked',
          affectedData: threats.map(t => t.type)
        });
      }

      next();

    } catch (error) {
      this.auditLogger.logSecurityIncident({
        type: 'policy_violation',
        severity: 'high',
        description: 'Security middleware error',
        mitigationActions: ['Request blocked', 'Error logged']
      });

      res.status(500).json({ error: 'Security validation failed' });
    }
  };

  /**
   * Validate and sanitize UK legal data input
   */
  public validateLegalData = (req: Request, res: Response, next: NextFunction): void => {
    try {
      const validationResults: { field: string; errors: string[] }[] = [];

      SecurityMiddleware.LEGAL_VALIDATION_RULES.forEach(rule => {
        const value = req.body[rule.field];
        const fieldErrors: string[] = [];

        // Required field check
        if (rule.required && (value === undefined || value === null || value === '')) {
          fieldErrors.push(`${rule.field} is required`);
          return;
        }

        if (value !== undefined && value !== null) {
          // Type validation
          if (!this.validateDataType(value, rule.type)) {
            fieldErrors.push(`${rule.field} must be of type ${rule.type}`);
          }

          // Length validation
          if (rule.maxLength && value.toString().length > rule.maxLength) {
            fieldErrors.push(`${rule.field} exceeds maximum length of ${rule.maxLength}`);
          }

          if (rule.minLength && value.toString().length < rule.minLength) {
            fieldErrors.push(`${rule.field} is below minimum length of ${rule.minLength}`);
          }

          // Pattern validation
          if (rule.pattern && !rule.pattern.test(value.toString())) {
            fieldErrors.push(`${rule.field} format is invalid`);
          }

          // Sanitization
          if (rule.sanitize && typeof value === 'string') {
            req.body[rule.field] = this.sanitizeInput(value, rule.allowHTML);
          }
        }

        if (fieldErrors.length > 0) {
          validationResults.push({ field: rule.field, errors: fieldErrors });
        }
      });

      if (validationResults.length > 0) {
        this.auditLogger.logSecurityIncident({
          type: 'policy_violation',
          severity: 'low',
          description: 'Legal data validation failed',
          affectedData: validationResults.map(v => v.field)
        });

        res.status(400).json({
          error: 'Validation failed',
          details: validationResults
        });
        return;
      }

      this.auditLogger.logDataProcessing({
        action: 'legal_data_validation',
        purpose: 'data_integrity',
        timestamp: new Date(),
        fieldsProcessed: SecurityMiddleware.LEGAL_VALIDATION_RULES.map(r => r.field),
        result: 'success'
      });

      next();

    } catch (error) {
      this.auditLogger.logSecurityIncident({
        type: 'policy_violation',
        severity: 'medium',
        description: 'Legal data validation error'
      });

      res.status(500).json({ error: 'Validation processing failed' });
    }
  };

  /**
   * Detect XSS attempts in request data
   */
  private detectXSS(req: Request): SecurityThreat[] {
    const threats: SecurityThreat[] = [];
    const searchData = JSON.stringify(req.body) + JSON.stringify(req.query) + JSON.stringify(req.params);

    SecurityMiddleware.SECURITY_PATTERNS.xss.forEach(pattern => {
      const matches = searchData.match(pattern);
      if (matches) {
        threats.push({
          type: 'xss',
          severity: 'high',
          description: 'Potential XSS attack detected',
          payload: matches[0],
          blocked: true
        });
      }
    });

    return threats;
  }

  /**
   * Detect SQL injection attempts
   */
  private detectSQLInjection(req: Request): SecurityThreat[] {
    const threats: SecurityThreat[] = [];
    const searchData = JSON.stringify(req.body) + JSON.stringify(req.query) + JSON.stringify(req.params);

    SecurityMiddleware.SECURITY_PATTERNS.sqlInjection.forEach(pattern => {
      const matches = searchData.match(pattern);
      if (matches) {
        threats.push({
          type: 'sql_injection',
          severity: 'critical',
          description: 'Potential SQL injection attack detected',
          payload: matches[0],
          blocked: true
        });
      }
    });

    return threats;
  }

  /**
   * Validate CSRF token
   */
  private validateCSRFToken(req: Request): SecurityThreat | null {
    const token = req.get('X-CSRF-Token') || req.body._csrf;
    const sessionId = req.get('X-Session-ID');

    if (!sessionId) {
      return {
        type: 'csrf',
        severity: 'medium',
        description: 'Missing session ID for CSRF validation',
        blocked: true
      };
    }

    const storedToken = this.csrfTokens.get(sessionId);
    
    if (!storedToken || storedToken.token !== token || new Date() > storedToken.expires) {
      return {
        type: 'csrf',
        severity: 'high',
        description: 'Invalid or expired CSRF token',
        blocked: true
      };
    }

    return null;
  }

  /**
   * Generate CSRF token for session
   */
  public generateCSRFToken(sessionId: string): string {
    const token = createHash('sha256')
      .update(sessionId + Date.now() + Math.random())
      .digest('hex');

    const expires = new Date();
    expires.setHours(expires.getHours() + 2); // 2-hour expiry

    this.csrfTokens.set(sessionId, { token, expires });

    return token;
  }

  /**
   * Sanitize input data
   */
  private sanitizeInput(input: string, allowHTML: boolean = false): string {
    let sanitized = input;

    // Remove null bytes
    sanitized = sanitized.replace(/\0/g, '');

    // Normalize line endings
    sanitized = sanitized.replace(/\r\n|\r/g, '\n');

    if (!allowHTML) {
      // HTML encoding for special characters
      sanitized = sanitized
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;')
        .replace(/\//g, '&#x2F;');
    } else {
      // If HTML is allowed, sanitize dangerous tags only
      SecurityMiddleware.SECURITY_PATTERNS.xss.forEach(pattern => {
        sanitized = sanitized.replace(pattern, '');
      });
    }

    // Remove potential command injection patterns
    SecurityMiddleware.SECURITY_PATTERNS.commandInjection.forEach(pattern => {
      sanitized = sanitized.replace(pattern, '');
    });

    // Remove path traversal patterns
    SecurityMiddleware.SECURITY_PATTERNS.pathTraversal.forEach(pattern => {
      sanitized = sanitized.replace(pattern, '');
    });

    return sanitized.trim();
  }

  /**
   * Validate data types for UK legal context
   */
  private validateDataType(value: any, type: string): boolean {
    switch (type) {
      case 'string':
        return typeof value === 'string';
      
      case 'number':
        return typeof value === 'number' && !isNaN(value);
      
      case 'email':
        const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
        return typeof value === 'string' && emailRegex.test(value);
      
      case 'phone':
        const phoneRegex = /^(?:(?:\+44\s?|0044\s?|0)(?:1|2|3|7|8|9)\d{8,9})$/;
        return typeof value === 'string' && phoneRegex.test(value);
      
      case 'postcode':
        const postcodeRegex = /^[A-Z]{1,2}[0-9R][0-9A-Z]?\s*[0-9][A-Z]{2}$/i;
        return typeof value === 'string' && postcodeRegex.test(value);
      
      case 'case_reference':
        const caseRefRegex = /^\[[0-9]{4}\]\s+(UKSC|EWCA|EWHC|UKUT|UKFTT)\s+(Civ|Crim|Admin|Ch|Fam|QB)\s+\d+$/;
        return typeof value === 'string' && caseRefRegex.test(value);
      
      case 'uuid':
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        return typeof value === 'string' && uuidRegex.test(value);
      
      case 'date':
        return !isNaN(Date.parse(value));
      
      default:
        return true;
    }
  }

  /**
   * Check rate limiting
   */
  private checkRateLimit(clientIP: string): boolean {
    const now = new Date();
    const windowStart = new Date(now.getTime() - (this.config.rateLimitWindow * 60 * 1000));

    const limitData = this.rateLimitStore.get(clientIP);

    if (!limitData || limitData.resetTime < now) {
      const resetTime = new Date(now.getTime() + (this.config.rateLimitWindow * 60 * 1000));
      this.rateLimitStore.set(clientIP, { count: 1, resetTime });
      return true;
    }

    if (limitData.count >= this.config.rateLimitMax) {
      return false;
    }

    limitData.count++;
    return true;
  }

  /**
   * Check if content type is allowed
   */
  private isAllowedContentType(contentType: string): boolean {
    const baseType = contentType.split(';')[0].toLowerCase();
    return this.config.allowedContentTypes.includes(baseType);
  }

  /**
   * Handle detected security threats
   */
  private handleSecurityThreat(req: Request, threats: SecurityThreat[]): void {
    const criticalThreats = threats.filter(t => t.severity === 'critical');
    const highThreats = threats.filter(t => t.severity === 'high');

    if (criticalThreats.length > 0 || highThreats.length > 0) {
      this.auditLogger.logSecurityIncident({
        type: 'unauthorized_access',
        severity: 'critical',
        description: 'High severity security threats detected',
        affectedData: threats.map(t => t.type),
        mitigationActions: ['Request blocked', 'IP logged', 'Admin notified']
      });
    }

    this.auditLogger.logAccessAttempt({
      action: 'security_threat_blocked',
      resource: req.path,
      timestamp: new Date(),
      ipAddress: this.getClientIP(req),
      userAgent: req.get('User-Agent'),
      success: false,
      reason: threats.map(t => `${t.type}: ${t.description}`).join('; ')
    });
  }

  /**
   * Get client IP address
   */
  private getClientIP(req: Request): string {
    const forwarded = req.get('X-Forwarded-For');
    if (forwarded) {
      return forwarded.split(',')[0].trim();
    }
    return req.connection.remoteAddress || 'unknown';
  }

  /**
   * Security headers middleware
   */
  public setSecurityHeaders = (req: Request, res: Response, next: NextFunction): void => {
    // HSTS (HTTP Strict Transport Security)
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    
    // Prevent MIME type sniffing
    res.set('X-Content-Type-Options', 'nosniff');
    
    // XSS protection
    res.set('X-XSS-Protection', '1; mode=block');
    
    // Prevent clickjacking
    res.set('X-Frame-Options', 'DENY');
    
    // Content Security Policy for legal applications
    res.set('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'", // Needed for some legal document viewers
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https:",
      "font-src 'self'",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; '));
    
    // Referrer policy
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    
    // Permissions policy
    res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    
    next();
  };

  /**
   * File upload validation middleware
   */
  public validateFileUpload = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.config.enableFileUploadValidation) {
      return next();
    }

    // This would be used with multer or similar file upload middleware
    // Implementation depends on the specific file upload solution used
    
    next();
  };

  /**
   * Clean up expired tokens and rate limit entries
   */
  public cleanup(): void {
    const now = new Date();
    
    // Clean up expired CSRF tokens
    for (const [sessionId, tokenData] of this.csrfTokens.entries()) {
      if (now > tokenData.expires) {
        this.csrfTokens.delete(sessionId);
      }
    }

    // Clean up expired rate limit entries
    for (const [ip, limitData] of this.rateLimitStore.entries()) {
      if (now > limitData.resetTime) {
        this.rateLimitStore.delete(ip);
      }
    }
  }
}

export default SecurityMiddleware;