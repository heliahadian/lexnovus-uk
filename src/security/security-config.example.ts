/**
 * Example Security Configuration for LexNovus UK
 * 
 * This file demonstrates how to configure the security suite
 * for production deployment with UK legal data requirements.
 */

import { SecuritySuiteConfig } from './index';

export const productionSecurityConfig: SecuritySuiteConfig = {
  // GDPR Compliance Configuration
  gdpr: {
    dataRetentionDays: 2555, // 7 years for UK legal data
    anonymizationThreshold: 1000, // Records requiring anonymization
    consentRequired: true, // Explicit consent for non-essential processing
    rightToErasure: true // Enable right to be forgotten with legal exemptions
  },

  // Encryption Configuration
  encryption: {
    algorithm: 'aes-256-gcm', // Military-grade encryption
    keyDerivationRounds: 100000, // PBKDF2 iterations
    saltLength: 32, // 256-bit salt
    ivLength: 16, // 128-bit IV for AES-GCM
    tagLength: 16, // 128-bit authentication tag
    masterKeyRotationDays: 90 // Quarterly key rotation
  },

  // Data Anonymization Configuration
  anonymization: {
    preserveFormat: true, // Maintain legal document structure
    hashingSalt: process.env.ANONYMIZATION_SALT || 'lexnovus-uk-salt-2024',
    pseudonymSeed: process.env.PSEUDONYM_SEED || 'uk-legal-pseudonym',
    retainPartialData: true, // For legal utility
    consistentMapping: true // Consistent pseudonyms across documents
  },

  // Token Management Configuration
  tokens: {
    jwtSecret: process.env.JWT_SECRET || 'lexnovus-uk-jwt-secret-2024',
    jwtIssuer: 'lexnovus-uk-api',
    jwtAudience: 'lexnovus-uk-clients',
    accessTokenTTL: 3600, // 1 hour access tokens
    refreshTokenTTL: 604800, // 7 days refresh tokens
    apiKeyTTL: 31536000, // 1 year API keys
    maxTokensPerUser: 5, // Limit concurrent sessions
    enableTokenRotation: true, // Enhanced security
    enableJWTBlacklist: true, // Token revocation support
    tokenSecretRotationDays: 90 // Quarterly secret rotation
  },

  // Security Middleware Configuration
  security: {
    maxRequestSize: 100 * 1024 * 1024, // 100MB for legal documents
    allowedContentTypes: [
      'application/json',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    ],
    rateLimitWindow: 15, // 15 minutes
    rateLimitMax: 1000, // 1000 requests per window
    enableCSRFProtection: true,
    enableXSSProtection: true,
    enableSQLInjectionProtection: true,
    enableFileUploadValidation: true,
    trustedProxies: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']
  }
};

export const developmentSecurityConfig: SecuritySuiteConfig = {
  gdpr: {
    dataRetentionDays: 365, // Shorter retention for development
    anonymizationThreshold: 100,
    consentRequired: false, // Relaxed for testing
    rightToErasure: true
  },

  encryption: {
    algorithm: 'aes-256-gcm',
    keyDerivationRounds: 10000, // Faster for development
    saltLength: 16,
    ivLength: 16,
    tagLength: 16,
    masterKeyRotationDays: 30 // Monthly rotation for testing
  },

  anonymization: {
    preserveFormat: true,
    retainPartialData: true,
    consistentMapping: true
  },

  tokens: {
    accessTokenTTL: 7200, // 2 hours for development
    refreshTokenTTL: 1209600, // 14 days
    apiKeyTTL: 2592000, // 30 days
    maxTokensPerUser: 10, // More concurrent sessions for testing
    enableTokenRotation: false, // Simpler for development
    enableJWTBlacklist: true
  },

  security: {
    maxRequestSize: 50 * 1024 * 1024, // 50MB
    rateLimitWindow: 15,
    rateLimitMax: 2000, // Higher limit for development
    enableCSRFProtection: false, // Disabled for easier testing
    enableXSSProtection: true,
    enableSQLInjectionProtection: true,
    enableFileUploadValidation: false
  }
};

/**
 * Environment-specific configuration loader
 */
export function getSecurityConfig(): SecuritySuiteConfig {
  const env = process.env.NODE_ENV || 'development';
  
  switch (env) {
    case 'production':
      return productionSecurityConfig;
    case 'staging':
      return productionSecurityConfig; // Use production config for staging
    case 'test':
      return developmentSecurityConfig;
    default:
      return developmentSecurityConfig;
  }
}

/**
 * Required Environment Variables for Production
 */
export const requiredEnvironmentVariables = [
  'JWT_SECRET', // JWT signing secret (minimum 256 bits)
  'ENCRYPTION_MASTER_SEED', // Master encryption seed
  'ANONYMIZATION_SALT', // Salt for data anonymization
  'PSEUDONYM_SEED', // Seed for pseudonym generation
  'DATABASE_ENCRYPTION_KEY', // Database encryption key
  'API_KEY_SECRET', // API key signing secret
  'HASHING_SALT' // General purpose hashing salt
];

/**
 * Security Environment Validation
 */
export function validateEnvironment(): { valid: boolean; missing: string[]; warnings: string[] } {
  const missing: string[] = [];
  const warnings: string[] = [];

  // Check required variables
  requiredEnvironmentVariables.forEach(variable => {
    if (!process.env[variable]) {
      missing.push(variable);
    }
  });

  // Check for weak configurations
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 32) {
    warnings.push('JWT_SECRET is too short (minimum 32 characters recommended)');
  }

  if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL?.includes('ssl=true')) {
    warnings.push('Database connection should use SSL in production');
  }

  return {
    valid: missing.length === 0,
    missing,
    warnings
  };
}

/**
 * Security Headers Configuration for Express.js
 */
export const securityHeaders = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), payment=(), usb=(), magnetometer=(), gyroscope=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'", // Needed for legal document viewers
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'"
  ].join('; ')
};

/**
 * CORS Configuration for Legal API
 */
export const corsConfig = {
  origin: function (origin: string, callback: Function) {
    // Allow requests with no origin (mobile apps, etc.)
    if (!origin) return callback(null, true);
    
    const allowedOrigins = [
      'https://app.lexnovus.co.uk',
      'https://portal.lexnovus.co.uk',
      'https://admin.lexnovus.co.uk'
    ];

    if (process.env.NODE_ENV === 'development') {
      allowedOrigins.push('http://localhost:3000', 'http://localhost:3001');
    }

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  optionsSuccessStatus: 200,
  maxAge: 86400 // 24 hours
};

export default {
  getSecurityConfig,
  validateEnvironment,
  securityHeaders,
  corsConfig,
  productionSecurityConfig,
  developmentSecurityConfig
};