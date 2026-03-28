import jwt from 'jsonwebtoken';
import { createHash, randomBytes, createHmac, timingSafeEqual } from 'crypto';
import { AuditLogger } from './audit-logger';

export interface TokenConfig {
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  accessTokenTTL: number; // seconds
  refreshTokenTTL: number; // seconds
  apiKeyTTL: number; // seconds
  maxTokensPerUser: number;
  enableTokenRotation: boolean;
  enableJWTBlacklist: boolean;
  tokenSecretRotationDays: number;
}

export interface JWTPayload {
  sub: string; // Subject (user ID)
  iss: string; // Issuer
  aud: string; // Audience
  iat: number; // Issued at
  exp: number; // Expiration
  jti: string; // JWT ID
  typ: 'access' | 'refresh';
  role: string;
  permissions: string[];
  organizationId?: string;
  sessionId: string;
  ipAddress?: string;
  userAgent?: string;
  mfaVerified: boolean;
  legalProfessional: boolean;
  clearanceLevel: string;
}

export interface ApiKeyData {
  keyId: string;
  userId: string;
  keyHash: string;
  permissions: string[];
  organizationId?: string;
  description: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsed?: Date;
  usageCount: number;
  rateLimit: number; // requests per hour
  isActive: boolean;
  ipWhitelist?: string[];
  allowedOrigins?: string[];
  scopes: string[];
}

export interface RefreshToken {
  tokenId: string;
  userId: string;
  tokenHash: string;
  familyId: string; // Token family for rotation detection
  issuedAt: Date;
  expiresAt: Date;
  lastUsed?: Date;
  deviceFingerprint?: string;
  ipAddress?: string;
  userAgent?: string;
  isRevoked: boolean;
  revokedAt?: Date;
  revokedReason?: string;
}

export interface TokenValidationResult {
  valid: boolean;
  payload?: JWTPayload;
  error?: string;
  expired: boolean;
  blacklisted: boolean;
  requiresMFA?: boolean;
}

export interface ApiKeyValidationResult {
  valid: boolean;
  apiKey?: ApiKeyData;
  error?: string;
  rateLimited: boolean;
  expired: boolean;
}

/**
 * Comprehensive token and API key management for UK legal data access
 * Implements secure JWT handling, API key management, and token rotation
 */
export class TokenManager {
  private config: TokenConfig;
  private auditLogger: AuditLogger;
  private jwtBlacklist: Set<string> = new Set();
  private apiKeys: Map<string, ApiKeyData> = new Map();
  private refreshTokens: Map<string, RefreshToken> = new Map();
  private userTokenCounts: Map<string, number> = new Map();
  private rateLimitStore: Map<string, { count: number; resetTime: Date }> = new Map();

  private static readonly DEFAULT_CONFIG: TokenConfig = {
    jwtSecret: process.env.JWT_SECRET || 'lexnovus-uk-jwt-secret-2024',
    jwtIssuer: 'lexnovus-uk-api',
    jwtAudience: 'lexnovus-uk-clients',
    accessTokenTTL: 3600, // 1 hour
    refreshTokenTTL: 604800, // 7 days
    apiKeyTTL: 31536000, // 1 year
    maxTokensPerUser: 10,
    enableTokenRotation: true,
    enableJWTBlacklist: true,
    tokenSecretRotationDays: 90
  };

  constructor(config?: Partial<TokenConfig>) {
    this.config = { ...TokenManager.DEFAULT_CONFIG, ...config };
    this.auditLogger = new AuditLogger();
    this.initializeSystemKeys();
  }

  private initializeSystemKeys(): void {
    // Initialize system-level API keys for internal services
    const scraperKey = this.createSystemApiKey(
      'system-scraper',
      'system',
      ['read_court_decisions', 'write_case_data'],
      'Automated scraper service for UK court decisions'
    );

    const analyticsKey = this.createSystemApiKey(
      'system-analytics',
      'system',
      ['read_anonymized_data', 'generate_reports'],
      'Analytics service for legal data insights'
    );

    this.auditLogger.logSecurityEvent({
      action: 'system_api_keys_initialized',
      timestamp: new Date()
    });
  }

  /**
   * Generate a new JWT access token
   */
  public generateAccessToken(userData: {
    userId: string;
    role: string;
    permissions: string[];
    organizationId?: string;
    mfaVerified: boolean;
    legalProfessional: boolean;
    clearanceLevel: string;
    sessionId: string;
    ipAddress?: string;
    userAgent?: string;
  }): string {
    const now = Math.floor(Date.now() / 1000);
    const tokenId = this.generateTokenId();

    const payload: JWTPayload = {
      sub: userData.userId,
      iss: this.config.jwtIssuer,
      aud: this.config.jwtAudience,
      iat: now,
      exp: now + this.config.accessTokenTTL,
      jti: tokenId,
      typ: 'access',
      role: userData.role,
      permissions: userData.permissions,
      organizationId: userData.organizationId,
      sessionId: userData.sessionId,
      ipAddress: userData.ipAddress,
      userAgent: userData.userAgent,
      mfaVerified: userData.mfaVerified,
      legalProfessional: userData.legalProfessional,
      clearanceLevel: userData.clearanceLevel
    };

    const token = jwt.sign(payload, this.config.jwtSecret, {
      algorithm: 'HS256',
      keyid: 'lexnovus-uk-2024'
    });

    // Track user token count
    const currentCount = this.userTokenCounts.get(userData.userId) || 0;
    this.userTokenCounts.set(userData.userId, currentCount + 1);

    this.auditLogger.logSecurityEvent({
      action: 'jwt_access_token_generated',
      timestamp: new Date(),
      keyVersion: 1
    });

    return token;
  }

  /**
   * Generate a new refresh token
   */
  public generateRefreshToken(
    userId: string,
    deviceFingerprint: string,
    ipAddress?: string,
    userAgent?: string
  ): { token: string; tokenId: string } {
    const tokenId = this.generateTokenId();
    const familyId = this.generateFamilyId(userId);
    const tokenValue = this.generateSecureToken();
    const tokenHash = this.hashToken(tokenValue);

    const refreshToken: RefreshToken = {
      tokenId,
      userId,
      tokenHash,
      familyId,
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + (this.config.refreshTokenTTL * 1000)),
      deviceFingerprint,
      ipAddress,
      userAgent,
      isRevoked: false
    };

    this.refreshTokens.set(tokenId, refreshToken);

    // Clean up old refresh tokens for this user if exceeding limit
    this.cleanupUserRefreshTokens(userId);

    this.auditLogger.logSecurityEvent({
      action: 'refresh_token_generated',
      timestamp: new Date()
    });

    return { token: tokenValue, tokenId };
  }

  /**
   * Validate and decode JWT token
   */
  public validateJWT(token: string, requiredScopes?: string[]): TokenValidationResult {
    try {
      // Check blacklist first
      if (this.config.enableJWTBlacklist && this.jwtBlacklist.has(token)) {
        return {
          valid: false,
          expired: false,
          blacklisted: true,
          error: 'Token is blacklisted'
        };
      }

      const decoded = jwt.verify(token, this.config.jwtSecret, {
        issuer: this.config.jwtIssuer,
        audience: this.config.jwtAudience,
        algorithms: ['HS256']
      }) as JWTPayload;

      // Check token type
      if (decoded.typ !== 'access') {
        return {
          valid: false,
          expired: false,
          blacklisted: false,
          error: 'Invalid token type'
        };
      }

      // Check required scopes
      if (requiredScopes && !this.hasRequiredScopes(decoded.permissions, requiredScopes)) {
        return {
          valid: false,
          expired: false,
          blacklisted: false,
          error: 'Insufficient permissions'
        };
      }

      // Check MFA requirement for sensitive operations
      const requiresMFA = this.requiresMFA(decoded.permissions);
      if (requiresMFA && !decoded.mfaVerified) {
        return {
          valid: false,
          expired: false,
          blacklisted: false,
          error: 'MFA verification required',
          requiresMFA: true
        };
      }

      this.auditLogger.logSecurityEvent({
        action: 'jwt_token_validated',
        timestamp: new Date()
      });

      return {
        valid: true,
        payload: decoded,
        expired: false,
        blacklisted: false
      };

    } catch (error) {
      let expired = false;
      let errorMessage = 'Token validation failed';

      if (error instanceof jwt.TokenExpiredError) {
        expired = true;
        errorMessage = 'Token expired';
      } else if (error instanceof jwt.JsonWebTokenError) {
        errorMessage = 'Invalid token';
      }

      this.auditLogger.logSecurityEvent({
        action: 'jwt_token_validation_failed',
        error: errorMessage,
        timestamp: new Date()
      });

      return {
        valid: false,
        expired,
        blacklisted: false,
        error: errorMessage
      };
    }
  }

  /**
   * Create new API key
   */
  public createApiKey(
    userId: string,
    description: string,
    permissions: string[],
    options: {
      organizationId?: string;
      expiresInDays?: number;
      rateLimit?: number;
      ipWhitelist?: string[];
      allowedOrigins?: string[];
      scopes?: string[];
    } = {}
  ): { keyId: string; apiKey: string } {
    const keyId = this.generateKeyId();
    const rawKey = this.generateApiKey();
    const keyHash = this.hashApiKey(rawKey);

    const expiresAt = new Date();
    if (options.expiresInDays) {
      expiresAt.setDate(expiresAt.getDate() + options.expiresInDays);
    } else {
      expiresAt.setFullYear(expiresAt.getFullYear() + 1); // Default 1 year
    }

    const apiKeyData: ApiKeyData = {
      keyId,
      userId,
      keyHash,
      permissions,
      organizationId: options.organizationId,
      description,
      createdAt: new Date(),
      expiresAt,
      usageCount: 0,
      rateLimit: options.rateLimit || 1000, // Default 1000 requests/hour
      isActive: true,
      ipWhitelist: options.ipWhitelist,
      allowedOrigins: options.allowedOrigins,
      scopes: options.scopes || ['api:basic']
    };

    this.apiKeys.set(keyId, apiKeyData);

    this.auditLogger.logSecurityEvent({
      action: 'api_key_created',
      timestamp: new Date()
    });

    return { keyId, apiKey: rawKey };
  }

  /**
   * Validate API key
   */
  public validateApiKey(apiKey: string, ipAddress?: string, origin?: string): ApiKeyValidationResult {
    try {
      const keyData = this.findApiKeyByValue(apiKey);
      
      if (!keyData) {
        return {
          valid: false,
          rateLimited: false,
          expired: false,
          error: 'Invalid API key'
        };
      }

      if (!keyData.isActive) {
        return {
          valid: false,
          rateLimited: false,
          expired: false,
          error: 'API key is inactive'
        };
      }

      if (new Date() > keyData.expiresAt) {
        keyData.isActive = false; // Auto-disable expired keys
        return {
          valid: false,
          rateLimited: false,
          expired: true,
          error: 'API key expired'
        };
      }

      // IP whitelist check
      if (keyData.ipWhitelist && ipAddress && !this.isIPWhitelisted(ipAddress, keyData.ipWhitelist)) {
        return {
          valid: false,
          rateLimited: false,
          expired: false,
          error: 'IP address not whitelisted'
        };
      }

      // Origin check
      if (keyData.allowedOrigins && origin && !keyData.allowedOrigins.includes(origin)) {
        return {
          valid: false,
          rateLimited: false,
          expired: false,
          error: 'Origin not allowed'
        };
      }

      // Rate limiting
      if (!this.checkApiKeyRateLimit(keyData.keyId, keyData.rateLimit)) {
        return {
          valid: false,
          rateLimited: true,
          expired: false,
          error: 'Rate limit exceeded'
        };
      }

      // Update usage statistics
      keyData.lastUsed = new Date();
      keyData.usageCount++;

      this.auditLogger.logSecurityEvent({
        action: 'api_key_validated',
        timestamp: new Date()
      });

      return {
        valid: true,
        apiKey: keyData,
        rateLimited: false,
        expired: false
      };

    } catch (error) {
      this.auditLogger.logSecurityEvent({
        action: 'api_key_validation_failed',
        error: error instanceof Error ? error.message : String(error) : 'Unknown error',
        timestamp: new Date()
      });

      return {
        valid: false,
        rateLimited: false,
        expired: false,
        error: 'API key validation failed'
      };
    }
  }

  /**
   * Refresh access token using refresh token
   */
  public refreshAccessToken(refreshToken: string, deviceFingerprint: string): {
    success: boolean;
    accessToken?: string;
    newRefreshToken?: string;
    error?: string;
  } {
    try {
      const tokenData = this.findRefreshToken(refreshToken);
      
      if (!tokenData) {
        return { success: false, error: 'Invalid refresh token' };
      }

      if (tokenData.isRevoked) {
        // Potential token theft - revoke entire family
        this.revokeTokenFamily(tokenData.familyId, 'Token theft detected');
        
        this.auditLogger.logSecurityIncident({
          type: 'unauthorized_access',
          severity: 'high',
          description: 'Attempt to use revoked refresh token - potential token theft',
          userId: tokenData.userId
        });

        return { success: false, error: 'Token family revoked due to security concern' };
      }

      if (new Date() > tokenData.expiresAt) {
        return { success: false, error: 'Refresh token expired' };
      }

      // Device fingerprint check
      if (tokenData.deviceFingerprint !== deviceFingerprint) {
        this.revokeTokenFamily(tokenData.familyId, 'Device fingerprint mismatch');
        
        this.auditLogger.logSecurityIncident({
          type: 'suspicious_activity',
          severity: 'medium',
          description: 'Device fingerprint mismatch during token refresh',
          userId: tokenData.userId
        });

        return { success: false, error: 'Device verification failed' };
      }

      // Get user data for new token (in real implementation, fetch from database)
      const userData = this.getUserDataForToken(tokenData.userId);
      
      if (!userData) {
        return { success: false, error: 'User data not found' };
      }

      // Generate new access token
      const newAccessToken = this.generateAccessToken(userData);

      // If token rotation is enabled, generate new refresh token
      let newRefreshTokenValue: string | undefined;
      if (this.config.enableTokenRotation) {
        const newRefreshToken = this.generateRefreshToken(
          tokenData.userId,
          deviceFingerprint,
          tokenData.ipAddress,
          tokenData.userAgent
        );
        newRefreshTokenValue = newRefreshToken.token;

        // Revoke old refresh token
        tokenData.isRevoked = true;
        tokenData.revokedAt = new Date();
        tokenData.revokedReason = 'Replaced during rotation';
      } else {
        // Update last used time
        tokenData.lastUsed = new Date();
      }

      this.auditLogger.logSecurityEvent({
        action: 'access_token_refreshed',
        timestamp: new Date()
      });

      return {
        success: true,
        accessToken: newAccessToken,
        newRefreshToken: newRefreshTokenValue
      };

    } catch (error) {
      this.auditLogger.logSecurityEvent({
        action: 'token_refresh_failed',
        error: error instanceof Error ? error.message : String(error) : 'Unknown error',
        timestamp: new Date()
      });

      return {
        success: false,
        error: 'Token refresh failed'
      };
    }
  }

  /**
   * Revoke JWT token (add to blacklist)
   */
  public revokeJWT(token: string, reason: string = 'User logout'): void {
    if (this.config.enableJWTBlacklist) {
      this.jwtBlacklist.add(token);
    }

    // Decode to get user info for audit
    try {
      const decoded = jwt.decode(token) as JWTPayload;
      if (decoded) {
        this.auditLogger.logSecurityEvent({
          action: 'jwt_token_revoked',
          timestamp: new Date()
        });
      }
    } catch (error) {
      // Token might be malformed, still add to blacklist for safety
    }
  }

  /**
   * Revoke API key
   */
  public revokeApiKey(keyId: string, reason: string = 'Manual revocation'): boolean {
    const apiKey = this.apiKeys.get(keyId);
    
    if (!apiKey) {
      return false;
    }

    apiKey.isActive = false;

    this.auditLogger.logSecurityEvent({
      action: 'api_key_revoked',
      timestamp: new Date()
    });

    return true;
  }

  /**
   * Revoke all tokens for a user
   */
  public revokeAllUserTokens(userId: string, reason: string = 'Security precaution'): void {
    // Revoke all refresh tokens
    Array.from(this.refreshTokens.values())
      .filter(token => token.userId === userId && !token.isRevoked)
      .forEach(token => {
        token.isRevoked = true;
        token.revokedAt = new Date();
        token.revokedReason = reason;
      });

    // Revoke all API keys
    Array.from(this.apiKeys.values())
      .filter(key => key.userId === userId && key.isActive)
      .forEach(key => {
        key.isActive = false;
      });

    // Reset token count
    this.userTokenCounts.set(userId, 0);

    this.auditLogger.logSecurityIncident({
      type: 'policy_violation',
      severity: 'medium',
      description: `All tokens revoked for user ${userId}`,
      userId
    });
  }

  /**
   * Clean up expired tokens and blacklist entries
   */
  public cleanupExpiredTokens(): void {
    const now = new Date();
    
    // Clean up refresh tokens
    for (const [tokenId, token] of this.refreshTokens.entries()) {
      if (now > token.expiresAt) {
        this.refreshTokens.delete(tokenId);
      }
    }

    // Clean up API keys
    for (const [keyId, key] of this.apiKeys.entries()) {
      if (!key.isActive && now > key.expiresAt) {
        this.apiKeys.delete(keyId);
      }
    }

    // Clean up rate limit store
    for (const [key, data] of this.rateLimitStore.entries()) {
      if (now > data.resetTime) {
        this.rateLimitStore.delete(key);
      }
    }

    this.auditLogger.logSecurityEvent({
      action: 'expired_tokens_cleaned',
      timestamp: new Date()
    });
  }

  // Private helper methods

  private createSystemApiKey(keyId: string, userId: string, permissions: string[], description: string): string {
    const rawKey = this.generateApiKey();
    const keyHash = this.hashApiKey(rawKey);

    const apiKeyData: ApiKeyData = {
      keyId,
      userId,
      keyHash,
      permissions,
      description,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + (this.config.apiKeyTTL * 1000)),
      usageCount: 0,
      rateLimit: 10000, // Higher limit for system keys
      isActive: true,
      scopes: ['api:system']
    };

    this.apiKeys.set(keyId, apiKeyData);
    return rawKey;
  }

  private generateTokenId(): string {
    return 'tok_' + randomBytes(16).toString('hex');
  }

  private generateKeyId(): string {
    return 'key_' + randomBytes(16).toString('hex');
  }

  private generateFamilyId(userId: string): string {
    return createHash('sha256').update(userId + Date.now()).digest('hex');
  }

  private generateSecureToken(): string {
    return randomBytes(32).toString('base64url');
  }

  private generateApiKey(): string {
    return 'lex_uk_' + randomBytes(32).toString('base64url');
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token + 'token_salt').digest('hex');
  }

  private hashApiKey(key: string): string {
    return createHash('sha256').update(key + 'api_salt').digest('hex');
  }

  private findApiKeyByValue(apiKey: string): ApiKeyData | null {
    const keyHash = this.hashApiKey(apiKey);
    
    for (const key of this.apiKeys.values()) {
      if (timingSafeEqual(Buffer.from(key.keyHash, 'hex'), Buffer.from(keyHash, 'hex'))) {
        return key;
      }
    }
    
    return null;
  }

  private findRefreshToken(token: string): RefreshToken | null {
    const tokenHash = this.hashToken(token);
    
    for (const refreshToken of this.refreshTokens.values()) {
      if (timingSafeEqual(Buffer.from(refreshToken.tokenHash, 'hex'), Buffer.from(tokenHash, 'hex'))) {
        return refreshToken;
      }
    }
    
    return null;
  }

  private isIPWhitelisted(ip: string, whitelist: string[]): boolean {
    // Simple IP whitelist check - in production, use proper CIDR matching
    return whitelist.includes(ip) || whitelist.some(range => {
      if (range.includes('/')) {
        // Basic CIDR check
        const [network] = range.split('/');
        return ip.startsWith(network.substring(0, network.lastIndexOf('.')));
      }
      return false;
    });
  }

  private checkApiKeyRateLimit(keyId: string, limit: number): boolean {
    const now = new Date();
    const limitData = this.rateLimitStore.get(keyId);

    if (!limitData || now > limitData.resetTime) {
      const resetTime = new Date(now.getTime() + 3600000); // 1 hour
      this.rateLimitStore.set(keyId, { count: 1, resetTime });
      return true;
    }

    if (limitData.count >= limit) {
      return false;
    }

    limitData.count++;
    return true;
  }

  private hasRequiredScopes(userPermissions: string[], requiredScopes: string[]): boolean {
    return requiredScopes.every(scope => userPermissions.includes(scope));
  }

  private requiresMFA(permissions: string[]): boolean {
    const sensitivePermissions = [
      'access_privileged_communications',
      'access_personal_data',
      'delete_case_data',
      'modify_judicial_notes',
      'access_audit_logs'
    ];
    
    return permissions.some(perm => sensitivePermissions.includes(perm));
  }

  private revokeTokenFamily(familyId: string, reason: string): void {
    Array.from(this.refreshTokens.values())
      .filter(token => token.familyId === familyId && !token.isRevoked)
      .forEach(token => {
        token.isRevoked = true;
        token.revokedAt = new Date();
        token.revokedReason = reason;
      });
  }

  private cleanupUserRefreshTokens(userId: string): void {
    const userTokens = Array.from(this.refreshTokens.values())
      .filter(token => token.userId === userId && !token.isRevoked)
      .sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());

    // Keep only the most recent tokens up to the limit
    const tokensToRevoke = userTokens.slice(this.config.maxTokensPerUser);
    tokensToRevoke.forEach(token => {
      token.isRevoked = true;
      token.revokedAt = new Date();
      token.revokedReason = 'Exceeded maximum tokens per user';
    });
  }

  private getUserDataForToken(userId: string): any {
    // In a real implementation, fetch from user database
    return {
      userId,
      role: 'solicitor',
      permissions: ['read_case_data', 'write_case_data'],
      organizationId: 'org_123',
      mfaVerified: true,
      legalProfessional: true,
      clearanceLevel: 'legal_professional',
      sessionId: this.generateTokenId(),
      ipAddress: '127.0.0.1'
    };
  }

  /**
   * Get token statistics for monitoring
   */
  public getTokenStatistics(): {
    activeTokens: number;
    revokedTokens: number;
    expiredTokens: number;
    blacklistedTokens: number;
    activeApiKeys: number;
    revokedApiKeys: number;
    totalApiKeyUsage: number;
  } {
    const now = new Date();
    
    const refreshTokenStats = Array.from(this.refreshTokens.values()).reduce((acc, token) => {
      if (token.isRevoked) acc.revoked++;
      else if (now > token.expiresAt) acc.expired++;
      else acc.active++;
      return acc;
    }, { active: 0, revoked: 0, expired: 0 });

    const apiKeyStats = Array.from(this.apiKeys.values()).reduce((acc, key) => {
      if (key.isActive) {
        acc.active++;
        acc.totalUsage += key.usageCount;
      } else {
        acc.revoked++;
      }
      return acc;
    }, { active: 0, revoked: 0, totalUsage: 0 });

    return {
      activeTokens: refreshTokenStats.active,
      revokedTokens: refreshTokenStats.revoked,
      expiredTokens: refreshTokenStats.expired,
      blacklistedTokens: this.jwtBlacklist.size,
      activeApiKeys: apiKeyStats.active,
      revokedApiKeys: apiKeyStats.revoked,
      totalApiKeyUsage: apiKeyStats.totalUsage
    };
  }
}

export default TokenManager;