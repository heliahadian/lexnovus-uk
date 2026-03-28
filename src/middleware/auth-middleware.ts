import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { createHash, timingSafeEqual } from 'crypto';
import { AuditLogger } from '../security/audit-logger';

export interface UserSession {
  userId: string;
  email: string;
  role: 'solicitor' | 'barrister' | 'judge' | 'clerk' | 'admin' | 'researcher' | 'public';
  permissions: string[];
  organizationId?: string;
  barNumber?: string; // For barristers
  solicitorNumber?: string; // For solicitors
  chambers?: string; // For barristers
  lawFirm?: string; // For solicitors
  specializations?: string[]; // Legal specializations
  clearanceLevel: 'public' | 'authenticated' | 'legal_professional' | 'admin_only';
  sessionId: string;
  issuedAt: Date;
  expiresAt: Date;
  ipAddress?: string;
  userAgent?: string;
  mfaVerified: boolean;
}

export interface ApiKey {
  keyId: string;
  hashedKey: string;
  userId: string;
  permissions: string[];
  organizationId?: string;
  rateLimit: number; // requests per hour
  isActive: boolean;
  createdAt: Date;
  lastUsed?: Date;
  expiresAt?: Date;
  description: string;
}

export interface ResourcePermission {
  resource: string;
  action: 'read' | 'write' | 'delete' | 'admin';
  requiredRole: string[];
  requiredPermissions: string[];
  clearanceLevel: 'public' | 'authenticated' | 'legal_professional' | 'admin_only';
  specialRequirements?: {
    mfaRequired?: boolean;
    ipWhitelist?: string[];
    timeRestrictions?: { start: string; end: string }[];
    organizationRequired?: boolean;
    legalProfessionalRequired?: boolean;
  };
}

export interface AuthRequest extends Request {
  user?: UserSession;
  apiKey?: ApiKey;
}

/**
 * Comprehensive authentication and authorization middleware for UK legal professionals
 * Implements role-based access control with legal professional privilege protection
 */
export class AuthMiddleware {
  private auditLogger: AuditLogger;
  private jwtSecret: string;
  private apiKeys: Map<string, ApiKey> = new Map();
  private rateLimits: Map<string, { count: number; resetTime: Date }> = new Map();

  // Legal professional role hierarchy
  private static readonly ROLE_HIERARCHY: { [key: string]: number } = {
    'public': 0,
    'researcher': 1,
    'clerk': 2,
    'solicitor': 3,
    'barrister': 3,
    'judge': 4,
    'admin': 5
  };

  // UK legal system resource permissions
  private static readonly RESOURCE_PERMISSIONS: ResourcePermission[] = [
    {
      resource: 'uk_court_decisions',
      action: 'read',
      requiredRole: ['public', 'researcher', 'clerk', 'solicitor', 'barrister', 'judge', 'admin'],
      requiredPermissions: ['read_court_decisions'],
      clearanceLevel: 'public'
    },
    {
      resource: 'case_full_text',
      action: 'read',
      requiredRole: ['clerk', 'solicitor', 'barrister', 'judge', 'admin'],
      requiredPermissions: ['read_case_details'],
      clearanceLevel: 'authenticated',
      specialRequirements: {
        legalProfessionalRequired: true
      }
    },
    {
      resource: 'privileged_communications',
      action: 'read',
      requiredRole: ['solicitor', 'barrister'],
      requiredPermissions: ['access_privileged_communications'],
      clearanceLevel: 'legal_professional',
      specialRequirements: {
        mfaRequired: true,
        legalProfessionalRequired: true
      }
    },
    {
      resource: 'case_parties_personal_data',
      action: 'read',
      requiredRole: ['solicitor', 'barrister', 'judge'],
      requiredPermissions: ['access_personal_data'],
      clearanceLevel: 'legal_professional',
      specialRequirements: {
        mfaRequired: true,
        organizationRequired: true
      }
    },
    {
      resource: 'judge_notes',
      action: 'read',
      requiredRole: ['judge', 'admin'],
      requiredPermissions: ['access_judicial_notes'],
      clearanceLevel: 'admin_only',
      specialRequirements: {
        mfaRequired: true
      }
    },
    {
      resource: 'audit_logs',
      action: 'read',
      requiredRole: ['admin'],
      requiredPermissions: ['read_audit_logs'],
      clearanceLevel: 'admin_only',
      specialRequirements: {
        mfaRequired: true,
        ipWhitelist: ['10.0.0.0/8', '192.168.0.0/16'] // Admin network only
      }
    }
  ];

  constructor() {
    this.auditLogger = new AuditLogger();
    this.jwtSecret = process.env.JWT_SECRET || 'lexnovus-uk-jwt-secret-2024';
    this.initializeApiKeys();
  }

  private initializeApiKeys(): void {
    // Initialize with sample API keys for system integration
    // In production, these would be stored in a secure database
    const systemApiKey: ApiKey = {
      keyId: 'system-scraper-001',
      hashedKey: this.hashApiKey('lex-uk-scraper-key-2024'),
      userId: 'system',
      permissions: ['read_court_decisions', 'write_case_data'],
      rateLimit: 1000,
      isActive: true,
      createdAt: new Date(),
      description: 'System scraper for court decisions'
    };

    this.apiKeys.set(systemApiKey.keyId, systemApiKey);
  }

  /**
   * JWT token authentication middleware
   */
  public authenticateJWT = (req: AuthRequest, res: Response, next: NextFunction): void => {
    const token = this.extractToken(req);

    if (!token) {
      this.auditLogger.logAccessAttempt({
        action: 'jwt_authentication',
        resource: req.path,
        timestamp: new Date(),
        ipAddress: this.getClientIp(req),
        userAgent: req.get('User-Agent'),
        success: false,
        reason: 'No token provided'
      });

      res.status(401).json({ error: 'Access denied. No token provided.' });
      return;
    }

    try {
      const decoded = jwt.verify(token, this.jwtSecret) as any;
      const userSession: UserSession = {
        ...decoded,
        ipAddress: this.getClientIp(req),
        userAgent: req.get('User-Agent')
      };

      // Verify session hasn't expired
      if (new Date() > new Date(userSession.expiresAt)) {
        throw new Error('Token expired');
      }

      req.user = userSession;

      this.auditLogger.logAccessAttempt({
        userId: userSession.userId,
        action: 'jwt_authentication',
        resource: req.path,
        timestamp: new Date(),
        ipAddress: this.getClientIp(req),
        userAgent: req.get('User-Agent'),
        success: true,
        sessionId: userSession.sessionId,
        role: userSession.role
      });

      next();

    } catch (error) {
      this.auditLogger.logAccessAttempt({
        action: 'jwt_authentication',
        resource: req.path,
        timestamp: new Date(),
        ipAddress: this.getClientIp(req),
        userAgent: req.get('User-Agent'),
        success: false,
        reason: error instanceof Error ? error.message : String(error) : 'Invalid token'
      });

      res.status(403).json({ error: 'Access denied. Invalid token.' });
    }
  };

  /**
   * API key authentication middleware for system integrations
   */
  public authenticateApiKey = (req: AuthRequest, res: Response, next: NextFunction): void => {
    const apiKey = req.get('X-API-Key');

    if (!apiKey) {
      this.auditLogger.logAccessAttempt({
        action: 'api_key_authentication',
        resource: req.path,
        timestamp: new Date(),
        ipAddress: this.getClientIp(req),
        userAgent: req.get('User-Agent'),
        success: false,
        reason: 'No API key provided'
      });

      res.status(401).json({ error: 'Access denied. API key required.' });
      return;
    }

    try {
      const keyData = this.validateApiKey(apiKey);
      
      if (!keyData) {
        throw new Error('Invalid API key');
      }

      // Check rate limiting
      if (!this.checkRateLimit(keyData.keyId, keyData.rateLimit)) {
        throw new Error('Rate limit exceeded');
      }

      req.apiKey = keyData;
      keyData.lastUsed = new Date();

      this.auditLogger.logAccessAttempt({
        userId: keyData.userId,
        action: 'api_key_authentication',
        resource: req.path,
        timestamp: new Date(),
        ipAddress: this.getClientIp(req),
        userAgent: req.get('User-Agent'),
        success: true
      });

      next();

    } catch (error) {
      this.auditLogger.logAccessAttempt({
        action: 'api_key_authentication',
        resource: req.path,
        timestamp: new Date(),
        ipAddress: this.getClientIp(req),
        userAgent: req.get('User-Agent'),
        success: false,
        reason: error instanceof Error ? error.message : String(error) : 'Invalid API key'
      });

      res.status(403).json({ error: 'Access denied. Invalid or expired API key.' });
    }
  };

  /**
   * Role-based authorization middleware
   */
  public authorize = (
    resource: string, 
    action: 'read' | 'write' | 'delete' | 'admin'
  ) => {
    return (req: AuthRequest, res: Response, next: NextFunction): void => {
      const user = req.user;
      const apiKey = req.apiKey;

      if (!user && !apiKey) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      try {
        const permission = AuthMiddleware.RESOURCE_PERMISSIONS.find(
          p => p.resource === resource && p.action === action
        );

        if (!permission) {
          throw new Error(`No permission defined for resource: ${resource}, action: ${action}`);
        }

        let authorized = false;
        let authContext = '';

        if (user) {
          authorized = this.checkUserAuthorization(user, permission, req);
          authContext = `user:${user.role}`;
        } else if (apiKey) {
          authorized = this.checkApiKeyAuthorization(apiKey, permission);
          authContext = `apiKey:${apiKey.keyId}`;
        }

        if (!authorized) {
          throw new Error('Insufficient permissions');
        }

        this.auditLogger.logAccessAttempt({
          userId: user?.userId || apiKey?.userId,
          action: 'authorization_check',
          resource: `${resource}:${action}`,
          timestamp: new Date(),
          ipAddress: this.getClientIp(req),
          userAgent: req.get('User-Agent'),
          success: true,
          role: user?.role
        });

        next();

      } catch (error) {
        this.auditLogger.logAccessAttempt({
          userId: user?.userId || apiKey?.userId,
          action: 'authorization_check',
          resource: `${resource}:${action}`,
          timestamp: new Date(),
          ipAddress: this.getClientIp(req),
          userAgent: req.get('User-Agent'),
          success: false,
          reason: error instanceof Error ? error.message : String(error) : 'Authorization failed',
          role: user?.role
        });

        res.status(403).json({ 
          error: 'Access denied. Insufficient permissions for this resource.',
          required: permission.requiredRole,
          resource,
          action
        });
      }
    };
  };

  /**
   * Legal professional privilege middleware
   * Ensures only qualified legal professionals can access privileged communications
   */
  public requireLegalProfessional = (req: AuthRequest, res: Response, next: NextFunction): void => {
    const user = req.user;

    if (!user) {
      res.status(401).json({ error: 'Authentication required for legal professional access' });
      return;
    }

    const legalProfessionalRoles = ['solicitor', 'barrister', 'judge'];
    
    if (!legalProfessionalRoles.includes(user.role)) {
      this.auditLogger.logSecurityIncident({
        type: 'unauthorized_access',
        severity: 'high',
        description: 'Attempt to access legal professional privilege without proper role',
        userId: user.userId,
        ipAddress: this.getClientIp(req)
      });

      res.status(403).json({ 
        error: 'Access denied. Legal professional status required.',
        requiredRoles: legalProfessionalRoles
      });
      return;
    }

    // Verify professional credentials are present
    if (user.role === 'solicitor' && !user.solicitorNumber) {
      res.status(403).json({ error: 'Valid solicitor registration number required' });
      return;
    }

    if (user.role === 'barrister' && !user.barNumber) {
      res.status(403).json({ error: 'Valid bar number required' });
      return;
    }

    this.auditLogger.logAccessAttempt({
      userId: user.userId,
      action: 'legal_professional_verification',
      resource: req.path,
      timestamp: new Date(),
      ipAddress: this.getClientIp(req),
      userAgent: req.get('User-Agent'),
      success: true,
      role: user.role
    });

    next();
  };

  /**
   * Multi-factor authentication requirement middleware
   */
  public requireMFA = (req: AuthRequest, res: Response, next: NextFunction): void => {
    const user = req.user;

    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!user.mfaVerified) {
      this.auditLogger.logSecurityIncident({
        type: 'policy_violation',
        severity: 'medium',
        description: 'Access attempt to MFA-required resource without MFA verification',
        userId: user.userId,
        ipAddress: this.getClientIp(req)
      });

      res.status(403).json({ 
        error: 'Multi-factor authentication required for this resource',
        mfaRequired: true
      });
      return;
    }

    next();
  };

  private checkUserAuthorization(user: UserSession, permission: ResourcePermission, req: Request): boolean {
    // Check role hierarchy
    const userLevel = AuthMiddleware.ROLE_HIERARCHY[user.role] || 0;
    const requiredLevels = permission.requiredRole.map(role => AuthMiddleware.ROLE_HIERARCHY[role] || 0);
    const minRequiredLevel = Math.min(...requiredLevels);

    if (userLevel < minRequiredLevel) {
      return false;
    }

    // Check specific permissions
    const hasRequiredPermissions = permission.requiredPermissions.every(
      perm => user.permissions.includes(perm)
    );

    if (!hasRequiredPermissions) {
      return false;
    }

    // Check clearance level
    const clearanceLevels = ['public', 'authenticated', 'legal_professional', 'admin_only'];
    const userClearanceLevel = clearanceLevels.indexOf(user.clearanceLevel);
    const requiredClearanceLevel = clearanceLevels.indexOf(permission.clearanceLevel);

    if (userClearanceLevel < requiredClearanceLevel) {
      return false;
    }

    // Check special requirements
    if (permission.specialRequirements) {
      const { specialRequirements } = permission;

      if (specialRequirements.mfaRequired && !user.mfaVerified) {
        return false;
      }

      if (specialRequirements.organizationRequired && !user.organizationId) {
        return false;
      }

      if (specialRequirements.legalProfessionalRequired) {
        const legalProfessionalRoles = ['solicitor', 'barrister', 'judge'];
        if (!legalProfessionalRoles.includes(user.role)) {
          return false;
        }
      }

      if (specialRequirements.ipWhitelist) {
        const clientIp = this.getClientIp(req);
        if (!this.isIpWhitelisted(clientIp, specialRequirements.ipWhitelist)) {
          return false;
        }
      }

      if (specialRequirements.timeRestrictions) {
        const currentTime = new Date();
        const allowed = specialRequirements.timeRestrictions.some(restriction => {
          const start = new Date(`1970-01-01T${restriction.start}`);
          const end = new Date(`1970-01-01T${restriction.end}`);
          const current = new Date(`1970-01-01T${currentTime.toTimeString().split(' ')[0]}`);
          return current >= start && current <= end;
        });

        if (!allowed) {
          return false;
        }
      }
    }

    return true;
  }

  private checkApiKeyAuthorization(apiKey: ApiKey, permission: ResourcePermission): boolean {
    // API keys have limited permissions compared to user sessions
    return permission.requiredPermissions.every(perm => apiKey.permissions.includes(perm));
  }

  private validateApiKey(key: string): ApiKey | null {
    for (const apiKey of this.apiKeys.values()) {
      if (!apiKey.isActive) continue;
      
      if (apiKey.expiresAt && new Date() > apiKey.expiresAt) {
        apiKey.isActive = false;
        continue;
      }

      const hashedProvided = this.hashApiKey(key);
      if (this.compareApiKeys(hashedProvided, apiKey.hashedKey)) {
        return apiKey;
      }
    }

    return null;
  }

  private hashApiKey(key: string): string {
    return createHash('sha256').update(key + 'lexnovus-salt').digest('hex');
  }

  private compareApiKeys(provided: string, stored: string): boolean {
    const providedBuffer = Buffer.from(provided, 'hex');
    const storedBuffer = Buffer.from(stored, 'hex');
    
    if (providedBuffer.length !== storedBuffer.length) {
      return false;
    }

    return timingSafeEqual(providedBuffer, storedBuffer);
  }

  private checkRateLimit(keyId: string, hourlyLimit: number): boolean {
    const now = new Date();
    const limitData = this.rateLimits.get(keyId);

    if (!limitData || now > limitData.resetTime) {
      const resetTime = new Date(now);
      resetTime.setHours(resetTime.getHours() + 1);
      
      this.rateLimits.set(keyId, { count: 1, resetTime });
      return true;
    }

    if (limitData.count >= hourlyLimit) {
      return false;
    }

    limitData.count++;
    return true;
  }

  private extractToken(req: Request): string | null {
    const authHeader = req.get('Authorization');
    
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.substring(7);
    }

    return null;
  }

  private getClientIp(req: Request): string {
    return (req.get('X-Forwarded-For') || req.connection.remoteAddress || 'unknown').split(',')[0];
  }

  private isIpWhitelisted(ip: string, whitelist: string[]): boolean {
    // Simple IP whitelist check - in production, use a proper CIDR library
    return whitelist.some(range => {
      if (range.includes('/')) {
        // CIDR notation - simplified check
        const [network] = range.split('/');
        return ip.startsWith(network.substring(0, network.lastIndexOf('.')));
      }
      return ip === range;
    });
  }

  /**
   * Generate JWT token for authenticated users
   */
  public generateToken(user: Omit<UserSession, 'sessionId' | 'issuedAt' | 'expiresAt'>): string {
    const sessionId = createHash('sha256')
      .update(`${user.userId}-${Date.now()}-${Math.random()}`)
      .digest('hex');

    const issuedAt = new Date();
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 8); // 8-hour sessions

    const tokenData: UserSession = {
      ...user,
      sessionId,
      issuedAt,
      expiresAt
    };

    return jwt.sign(tokenData, this.jwtSecret, { expiresIn: '8h' });
  }

  /**
   * Create new API key for system integration
   */
  public createApiKey(userId: string, permissions: string[], description: string, expiresInDays?: number): { keyId: string; apiKey: string } {
    const keyId = `api-${Date.now()}-${Math.random().toString(36).substring(2)}`;
    const rawKey = `lex-uk-${keyId}-${Math.random().toString(36)}`;
    const hashedKey = this.hashApiKey(rawKey);

    const expiresAt = expiresInDays ? new Date() : undefined;
    if (expiresAt) {
      expiresAt.setDate(expiresAt.getDate() + expiresInDays);
    }

    const apiKey: ApiKey = {
      keyId,
      hashedKey,
      userId,
      permissions,
      rateLimit: 100, // Default rate limit
      isActive: true,
      createdAt: new Date(),
      expiresAt,
      description
    };

    this.apiKeys.set(keyId, apiKey);

    this.auditLogger.logSecurityEvent({
      action: 'api_key_created',
      timestamp: new Date(),
      keyVersion: 1
    });

    return { keyId, apiKey: rawKey };
  }

  /**
   * Get current user permissions for debugging/admin purposes
   */
  public getUserPermissions(req: AuthRequest): { user?: UserSession; apiKey?: ApiKey; permissions: string[] } {
    if (req.user) {
      return { user: req.user, permissions: req.user.permissions };
    }
    
    if (req.apiKey) {
      return { apiKey: req.apiKey, permissions: req.apiKey.permissions };
    }

    return { permissions: [] };
  }
}

export default AuthMiddleware;