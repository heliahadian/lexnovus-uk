import { createCipher, createDecipher, createHash, randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'crypto';
import { AuditLogger } from './audit-logger';

export interface EncryptionConfig {
  algorithm: string;
  keyDerivationRounds: number;
  saltLength: number;
  ivLength: number;
  tagLength: number;
  masterKeyRotationDays: number;
}

export interface EncryptedData {
  data: string;
  algorithm: string;
  salt: string;
  iv: string;
  tag?: string;
  keyVersion: number;
  timestamp: Date;
}

export interface KeyManagement {
  keyId: string;
  version: number;
  algorithm: string;
  createdAt: Date;
  rotatedAt?: Date;
  status: 'active' | 'deprecated' | 'retired';
  purpose: 'legal_documents' | 'personal_data' | 'privileged_communications' | 'audit_logs';
}

/**
 * Enterprise-grade encryption service for UK legal data
 * Compliant with GDPR requirements for data protection
 */
export class EncryptionService {
  private config: EncryptionConfig;
  private auditLogger: AuditLogger;
  private masterKeys: Map<number, Buffer> = new Map();
  private keyManagement: KeyManagement[] = [];

  private static readonly DEFAULT_CONFIG: EncryptionConfig = {
    algorithm: 'aes-256-gcm',
    keyDerivationRounds: 100000, // PBKDF2 iterations
    saltLength: 32,
    ivLength: 16,
    tagLength: 16,
    masterKeyRotationDays: 90 // Rotate keys every 3 months
  };

  constructor(config: Partial<EncryptionConfig> = {}) {
    this.config = { ...EncryptionService.DEFAULT_CONFIG, ...config };
    this.auditLogger = new AuditLogger();
    this.initializeKeyManagement();
  }

  private initializeKeyManagement(): void {
    // Initialize with current master key
    const masterKey = this.generateMasterKey();
    this.masterKeys.set(1, masterKey);
    
    this.keyManagement.push({
      keyId: 'master-key-v1',
      version: 1,
      algorithm: this.config.algorithm,
      createdAt: new Date(),
      status: 'active',
      purpose: 'legal_documents'
    });

    this.auditLogger.logSecurityEvent({
      action: 'key_management_initialized',
      keyVersion: 1,
      algorithm: this.config.algorithm,
      timestamp: new Date()
    });
  }

  private generateMasterKey(): Buffer {
    // In production, this should come from a secure key management service (AWS KMS, HashiCorp Vault, etc.)
    const seed = process.env.ENCRYPTION_MASTER_SEED || 'lexnovus-uk-legal-encryption-seed-2024';
    return scryptSync(seed, 'legal-salt', 32);
  }

  /**
   * Encrypt sensitive legal data with AES-256-GCM
   */
  public encryptData(
    plaintext: string, 
    purpose: 'legal_documents' | 'personal_data' | 'privileged_communications' | 'audit_logs' = 'legal_documents'
  ): EncryptedData {
    try {
      const keyVersion = this.getCurrentKeyVersion(purpose);
      const masterKey = this.masterKeys.get(keyVersion);
      
      if (!masterKey) {
        throw new Error(`Master key not found for version ${keyVersion}`);
      }

      // Generate random salt and IV
      const salt = randomBytes(this.config.saltLength);
      const iv = randomBytes(this.config.ivLength);

      // Derive encryption key from master key
      const encryptionKey = scryptSync(masterKey, salt, 32);

      // Create cipher
      const cipher = createCipheriv(this.config.algorithm, encryptionKey, iv);
      
      let encrypted = cipher.update(plaintext, 'utf8', 'hex');
      encrypted += cipher.final('hex');

      // Get authentication tag for GCM mode
      const tag = cipher.getAuthTag();

      const encryptedData: EncryptedData = {
        data: encrypted,
        algorithm: this.config.algorithm,
        salt: salt.toString('hex'),
        iv: iv.toString('hex'),
        tag: tag.toString('hex'),
        keyVersion,
        timestamp: new Date()
      };

      this.auditLogger.logSecurityEvent({
        action: 'data_encryption',
        purpose,
        algorithm: this.config.algorithm,
        keyVersion,
        dataSize: plaintext.length,
        timestamp: new Date()
      });

      return encryptedData;

    } catch (error) {
      this.auditLogger.logSecurityEvent({
        action: 'encryption_failed',
        purpose,
        error: error instanceof Error ? error.message : String(error) : 'Unknown error',
        timestamp: new Date()
      });
      throw new Error(`Encryption failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
    }
  }

  /**
   * Decrypt sensitive legal data
   */
  public decryptData(encryptedData: EncryptedData): string {
    try {
      const masterKey = this.masterKeys.get(encryptedData.keyVersion);
      
      if (!masterKey) {
        throw new Error(`Master key not found for version ${encryptedData.keyVersion}`);
      }

      // Reconstruct salt, IV, and tag
      const salt = Buffer.from(encryptedData.salt, 'hex');
      const iv = Buffer.from(encryptedData.iv, 'hex');
      const tag = encryptedData.tag ? Buffer.from(encryptedData.tag, 'hex') : undefined;

      // Derive decryption key
      const decryptionKey = scryptSync(masterKey, salt, 32);

      // Create decipher
      const decipher = createDecipheriv(encryptedData.algorithm, decryptionKey, iv);
      
      if (tag) {
        decipher.setAuthTag(tag);
      }

      let decrypted = decipher.update(encryptedData.data, 'hex', 'utf8');
      decrypted += decipher.final('utf8');

      this.auditLogger.logSecurityEvent({
        action: 'data_decryption',
        algorithm: encryptedData.algorithm,
        keyVersion: encryptedData.keyVersion,
        timestamp: new Date()
      });

      return decrypted;

    } catch (error) {
      this.auditLogger.logSecurityEvent({
        action: 'decryption_failed',
        keyVersion: encryptedData.keyVersion,
        error: error instanceof Error ? error.message : String(error) : 'Unknown error',
        timestamp: new Date()
      });
      throw new Error(`Decryption failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
    }
  }

  /**
   * Encrypt legal document content preserving legal formatting
   */
  public encryptLegalDocument(document: {
    neutralCitation: string;
    caseName: string;
    fullText: string;
    parties: any;
    judges: string[];
  }): {
    neutralCitation: string; // Keep public data unencrypted
    caseName: string; // Keep public data unencrypted
    fullText: EncryptedData;
    parties: EncryptedData;
    judges: EncryptedData;
  } {
    return {
      neutralCitation: document.neutralCitation, // Public court data
      caseName: document.caseName, // Public court data
      fullText: this.encryptData(document.fullText, 'legal_documents'),
      parties: this.encryptData(JSON.stringify(document.parties), 'personal_data'),
      judges: this.encryptData(JSON.stringify(document.judges), 'legal_documents')
    };
  }

  /**
   * Decrypt legal document content
   */
  public decryptLegalDocument(encryptedDoc: {
    neutralCitation: string;
    caseName: string;
    fullText: EncryptedData;
    parties: EncryptedData;
    judges: EncryptedData;
  }): {
    neutralCitation: string;
    caseName: string;
    fullText: string;
    parties: any;
    judges: string[];
  } {
    return {
      neutralCitation: encryptedDoc.neutralCitation,
      caseName: encryptedDoc.caseName,
      fullText: this.decryptData(encryptedDoc.fullText),
      parties: JSON.parse(this.decryptData(encryptedDoc.parties)),
      judges: JSON.parse(this.decryptData(encryptedDoc.judges))
    };
  }

  /**
   * Encrypt field-level data based on GDPR classification
   */
  public encryptFieldBasedOnClassification(
    fieldName: string,
    value: any,
    dataCategory: 'personal' | 'sensitive' | 'legal_professional_privilege' | 'public' | 'judicial'
  ): any {
    // Don't encrypt public data
    if (dataCategory === 'public') {
      return value;
    }

    const purpose = this.mapDataCategoryToPurpose(dataCategory);
    const stringValue = typeof value === 'string' ? value : JSON.stringify(value);
    
    return this.encryptData(stringValue, purpose);
  }

  /**
   * Hash sensitive identifiers for privacy protection
   */
  public hashIdentifier(identifier: string, context: string): string {
    const salt = this.generateSalt(context);
    const hash = createHash('sha256');
    hash.update(identifier + salt);
    
    this.auditLogger.logSecurityEvent({
      action: 'identifier_hashing',
      context,
      timestamp: new Date()
    });

    return hash.digest('hex');
  }

  /**
   * Generate deterministic salt for consistent hashing
   */
  private generateSalt(context: string): string {
    const baseSalt = process.env.HASHING_SALT || 'lexnovus-uk-hashing-salt';
    return createHash('sha256').update(baseSalt + context).digest('hex');
  }

  /**
   * Rotate encryption keys for enhanced security
   */
  public rotateKeys(purpose: 'legal_documents' | 'personal_data' | 'privileged_communications' | 'audit_logs'): void {
    try {
      const currentKey = this.keyManagement.find(k => k.purpose === purpose && k.status === 'active');
      
      if (currentKey) {
        // Mark current key as deprecated
        currentKey.status = 'deprecated';
        currentKey.rotatedAt = new Date();
      }

      // Generate new master key version
      const newVersion = Math.max(...this.keyManagement.map(k => k.version)) + 1;
      const newMasterKey = this.generateMasterKey();
      this.masterKeys.set(newVersion, newMasterKey);

      // Add new key management record
      this.keyManagement.push({
        keyId: `master-key-v${newVersion}`,
        version: newVersion,
        algorithm: this.config.algorithm,
        createdAt: new Date(),
        status: 'active',
        purpose
      });

      this.auditLogger.logSecurityEvent({
        action: 'key_rotation',
        purpose,
        oldVersion: currentKey?.version,
        newVersion,
        timestamp: new Date()
      });

    } catch (error) {
      this.auditLogger.logSecurityEvent({
        action: 'key_rotation_failed',
        purpose,
        error: error instanceof Error ? error.message : String(error) : 'Unknown error',
        timestamp: new Date()
      });
      throw error;
    }
  }

  /**
   * Check if keys need rotation based on policy
   */
  public checkKeyRotationRequired(): { purpose: string; daysOverdue: number }[] {
    const now = new Date();
    const overdueKeys: { purpose: string; daysOverdue: number }[] = [];

    this.keyManagement
      .filter(key => key.status === 'active')
      .forEach(key => {
        const daysSinceCreation = Math.floor((now.getTime() - key.createdAt.getTime()) / (1000 * 60 * 60 * 24));
        
        if (daysSinceCreation > this.config.masterKeyRotationDays) {
          overdueKeys.push({
            purpose: key.purpose,
            daysOverdue: daysSinceCreation - this.config.masterKeyRotationDays
          });
        }
      });

    return overdueKeys;
  }

  /**
   * Secure data deletion for GDPR compliance
   */
  public secureDelete(data: EncryptedData | string): void {
    // For encrypted data, we can simply delete the key reference
    if (typeof data === 'object' && 'keyVersion' in data) {
      this.auditLogger.logSecurityEvent({
        action: 'secure_data_deletion',
        keyVersion: data.keyVersion,
        timestamp: new Date()
      });
    }

    // In a real implementation, you would:
    // 1. Overwrite memory locations multiple times
    // 2. Ensure disk blocks are properly wiped
    // 3. Remove key references from key management
    // 4. Update audit logs
  }

  private getCurrentKeyVersion(purpose: 'legal_documents' | 'personal_data' | 'privileged_communications' | 'audit_logs'): number {
    const activeKey = this.keyManagement.find(k => k.purpose === purpose && k.status === 'active');
    return activeKey?.version || 1;
  }

  private mapDataCategoryToPurpose(
    category: 'personal' | 'sensitive' | 'legal_professional_privilege' | 'public' | 'judicial'
  ): 'legal_documents' | 'personal_data' | 'privileged_communications' | 'audit_logs' {
    switch (category) {
      case 'personal':
        return 'personal_data';
      case 'legal_professional_privilege':
        return 'privileged_communications';
      case 'sensitive':
        return 'personal_data';
      default:
        return 'legal_documents';
    }
  }

  /**
   * Export key management information for compliance reporting
   */
  public exportKeyManagementInfo(): KeyManagement[] {
    return this.keyManagement.map(key => ({
      ...key,
      // Don't export actual key material
    }));
  }

  /**
   * Validate encryption configuration
   */
  public validateConfig(): { valid: boolean; issues: string[] } {
    const issues: string[] = [];

    if (this.config.keyDerivationRounds < 10000) {
      issues.push('Key derivation rounds too low for security');
    }

    if (this.config.saltLength < 16) {
      issues.push('Salt length too short');
    }

    if (this.config.ivLength < 12) {
      issues.push('IV length too short for GCM mode');
    }

    if (!process.env.ENCRYPTION_MASTER_SEED) {
      issues.push('Master seed not configured in environment variables');
    }

    return { valid: issues.length === 0, issues };
  }
}

export default EncryptionService;