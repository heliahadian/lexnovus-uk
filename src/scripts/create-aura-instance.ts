#!/usr/bin/env ts-node

/**
 * Neo4j Aura Instance Creator for LexNovus UK
 * Creates a new optimized database instance via Neo4j Management API
 */

import * as dotenv from 'dotenv';
import axios from 'axios';
import { Logger } from '../utils/logger';

dotenv.config();

interface AuraInstanceConfig {
  name: string;
  version: string;
  region: string;
  memory: string;
  storage: string;
  type: string;
}

interface AuraCredentials {
  clientId: string;
  clientSecret: string;
}

class AuraInstanceCreator {
  private logger: Logger;
  private apiBaseUrl = 'https://api.neo4j.io';
  private accessToken?: string;

  constructor() {
    this.logger = new Logger('AuraInstanceCreator');
  }

  /**
   * Authenticate with Neo4j Aura API
   */
  async authenticate(credentials: AuraCredentials): Promise<void> {
    this.logger.info('🔐 Authenticating with Neo4j Aura API...');

    try {
      // Neo4j API uses form-encoded data
      const params = new URLSearchParams();
      params.append('grant_type', 'client_credentials');
      params.append('client_id', credentials.clientId);
      params.append('client_secret', credentials.clientSecret);

      const response = await axios.post(`${this.apiBaseUrl}/oauth/token`, params, {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        }
      });

      this.accessToken = response.data.access_token;
      this.logger.info('✅ Authentication successful');
    } catch (error: any) {
      this.logger.error(`❌ Authentication failed: ${error.response?.status} - ${error.response?.data || error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  /**
   * Create a new Aura instance optimized for LexNovus UK
   */
  async createInstance(config: AuraInstanceConfig): Promise<any> {
    if (!this.accessToken) {
      throw new Error('Not authenticated. Call authenticate() first.');
    }

    this.logger.info('🚀 Creating new Neo4j Aura instance...');
    this.logger.info(`   Name: ${config.name}`);
    this.logger.info(`   Version: ${config.version}`);
    this.logger.info(`   Region: ${config.region}`);
    this.logger.info(`   Memory: ${config.memory}`);

    try {
      const response = await axios.post(`${this.apiBaseUrl}/v1/instances`, {
        name: config.name,
        version: config.version,
        region: config.region,
        memory: config.memory,
        storage: config.storage,
        type: config.type,
        tenant_id: 'default',
        cloud_provider: 'azure'
      }, {
        headers: {
          'Authorization': `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json'
        }
      });

      const instance = response.data;
      this.logger.info('✅ Instance created successfully!');
      this.logger.info(`   Instance ID: ${instance.id}`);
      this.logger.info(`   Connection URI: ${instance.connection_url}`);
      this.logger.info(`   Username: ${instance.username || 'neo4j'}`);
      this.logger.info(`   Password: ${instance.password}`);

      return instance;
    } catch (error: any) {
      this.logger.error(`❌ Instance creation failed: ${error.response?.data || error instanceof Error ? error.message : String(error) || 'Unknown error'}`);
      throw error;
    }
  }

  /**
   * Wait for instance to be ready
   */
  async waitForInstanceReady(instanceId: string): Promise<void> {
    this.logger.info('⏳ Waiting for instance to be ready...');
    
    const maxAttempts = 30; // 5 minutes max
    let attempts = 0;

    while (attempts < maxAttempts) {
      try {
        const response = await axios.get(`${this.apiBaseUrl}/v1/instances/${instanceId}`, {
          headers: {
            'Authorization': `Bearer ${this.accessToken}`
          }
        });

        const status = response.data.status;
        this.logger.info(`   Status: ${status}`);

        if (status === 'running') {
          this.logger.info('✅ Instance is ready!');
          return;
        }

        await new Promise(resolve => setTimeout(resolve, 10000)); // Wait 10 seconds
        attempts++;
      } catch (error) {
        this.logger.warn(`   Check failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
        attempts++;
      }
    }

    throw new Error('Instance failed to become ready within timeout');
  }

  /**
   * Update environment configuration with new instance details
   */
  async updateConfig(instance: any): Promise<void> {
    this.logger.info('📝 Updating environment configuration...');

    const envConfig = `
# Neo4j Configuration - LexNovus UK Legal Database
NEO4J_URI=${instance.connection_url}
NEO4J_USERNAME=${instance.username || 'neo4j'}
NEO4J_PASSWORD=${instance.password}
NEO4J_DATABASE=neo4j

# Instance Details
NEO4J_INSTANCE_ID=${instance.id}
NEO4J_INSTANCE_NAME=${instance.name}
NEO4J_REGION=${instance.region}
`;

    // Save to .env file
    const fs = require('fs');
    const envPath = '.env';
    
    // Read existing .env
    let existingEnv = '';
    if (fs.existsSync(envPath)) {
      existingEnv = fs.readFileSync(envPath, 'utf8');
    }

    // Remove old Neo4j config
    const envLines = existingEnv.split('\n');
    const filteredLines = envLines.filter(line => 
      !line.startsWith('NEO4J_') && line.trim() !== ''
    );

    // Add new config
    const newEnvContent = filteredLines.join('\n') + '\n' + envConfig;
    
    fs.writeFileSync(envPath, newEnvContent);
    this.logger.info('✅ Configuration updated');
  }
}

/**
 * Interactive setup for Neo4j Aura credentials
 */
async function getAuraCredentials(): Promise<AuraCredentials> {
  const logger = new Logger('Setup');
  
  logger.info('🔧 Neo4j Aura API Setup Required');
  logger.info('');
  logger.info('To create a new instance, you need API credentials from:');
  logger.info('https://console.neo4j.io/ → Settings → API Keys');
  logger.info('');
  logger.info('Please create an API key and provide:');
  logger.info('1. Client ID');
  logger.info('2. Client Secret');
  logger.info('');

  // For now, return placeholder - in real implementation you'd prompt for input
  return {
    clientId: process.env.NEO4J_CLIENT_ID || '',
    clientSecret: process.env.NEO4J_CLIENT_SECRET || ''
  };
}

async function main() {
  const logger = new Logger('AuraSetup');
  
  try {
    logger.info('🚀 LexNovus UK - Neo4j Aura Instance Creation');
    logger.info('================================================');

    // Get credentials
    const credentials = await getAuraCredentials();
    
    if (!credentials.clientId || !credentials.clientSecret) {
      logger.error('❌ API credentials required. Please set:');
      logger.error('   NEO4J_CLIENT_ID=your_client_id');
      logger.error('   NEO4J_CLIENT_SECRET=your_client_secret');
      logger.error('');
      logger.error('Get them from: https://console.neo4j.io/ → Settings → API Keys');
      process.exit(1);
    }

    // Create instance creator
    const creator = new AuraInstanceCreator();

    // Authenticate
    await creator.authenticate(credentials);

    // Configure optimized instance for legal data
    const config: AuraInstanceConfig = {
      name: 'LexNovus-UK-Legal-DB',
      version: '5', // Latest Neo4j version
      region: 'europe-west1', // Netherlands region
      memory: '8GB', // For 500K+ cases
      storage: '32GB', // Adequate storage
      type: 'professional' // Professional tier
    };

    // Create instance
    const instance = await creator.createInstance(config);

    // Wait for it to be ready
    await creator.waitForInstanceReady(instance.id);

    // Update configuration
    await creator.updateConfig(instance);

    logger.info('');
    logger.info('🎉 SUCCESS! Your LexNovus UK database is ready');
    logger.info('============================================');
    logger.info(`Connection URI: ${instance.connection_url}`);
    logger.info(`Username: ${instance.username || 'neo4j'}`);
    logger.info(`Password: ${instance.password}`);
    logger.info('');
    logger.info('Next steps:');
    logger.info('1. npm run test-neo4j (test connection)');
    logger.info('2. npm run enterprise-import (import your 40K cases)');

  } catch (error) {
    logger.error(`❌ Setup failed: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(console.error);
}

export { AuraInstanceCreator };