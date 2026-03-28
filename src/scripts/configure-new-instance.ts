#!/usr/bin/env ts-node

/**
 * Configure New Neo4j Instance for LexNovus UK
 * Helper script to quickly configure a manually created Aura instance
 */

import * as dotenv from 'dotenv';
import { Logger } from '../utils/logger';
import * as fs from 'fs';

dotenv.config();

class InstanceConfigurator {
  private logger: Logger;

  constructor() {
    this.logger = new Logger('InstanceConfigurator');
  }

  async configure(connectionUri: string, username: string, password: string): Promise<void> {
    this.logger.info('🔧 Configuring LexNovus UK Neo4j Instance...');
    this.logger.info(`   URI: ${connectionUri}`);
    this.logger.info(`   Username: ${username}`);
    this.logger.info(`   Password: ${'*'.repeat(password.length)}`);

    // Update .env file
    await this.updateEnvironmentConfig(connectionUri, username, password);

    // Test connection
    await this.testConnection();

    this.logger.info('');
    this.logger.info('✅ Configuration complete!');
    this.logger.info('');
    this.logger.info('🚀 Ready to import your 40,000 UK cases:');
    this.logger.info('   1. npm run test-neo4j (verify connection)');
    this.logger.info('   2. npm run enterprise-import-dry (test run)');
    this.logger.info('   3. npm run enterprise-import (full import)');
  }

  private async updateEnvironmentConfig(uri: string, username: string, password: string): Promise<void> {
    this.logger.info('📝 Updating .env configuration...');

    const envPath = '.env';
    let existingEnv = '';
    
    if (fs.existsSync(envPath)) {
      existingEnv = fs.readFileSync(envPath, 'utf8');
    }

    // Remove old Neo4j config lines
    const envLines = existingEnv.split('\n');
    const filteredLines = envLines.filter(line => 
      !line.startsWith('NEO4J_URI=') && 
      !line.startsWith('NEO4J_USERNAME=') && 
      !line.startsWith('NEO4J_PASSWORD=') &&
      !line.startsWith('# NEO4J_DATABASE=')
    );

    // Add new Neo4j config
    const newConfig = [
      '',
      '# Neo4j Configuration - LexNovus UK Legal Database',
      `NEO4J_URI=${uri}`,
      `NEO4J_USERNAME=${username}`,
      `NEO4J_PASSWORD=${password}`,
      '# NEO4J_DATABASE=neo4j',
      ''
    ];

    const finalConfig = filteredLines.join('\n') + '\n' + newConfig.join('\n');
    
    fs.writeFileSync(envPath, finalConfig);
    this.logger.info('   ✅ Environment updated');
  }

  private async testConnection(): Promise<void> {
    this.logger.info('🔍 Testing connection...');
    
    try {
      // Reload environment
      delete require.cache[require.resolve('dotenv')];
      require('dotenv').config();
      
      // Import and test
      const { Neo4jConnectionTester } = require('./test-neo4j-connection');
      const tester = new Neo4jConnectionTester();
      
      // Just test basic connection, not full suite
      await tester.testBasicConnection();
      this.logger.info('   ✅ Connection successful');
      
    } catch (error) {
      this.logger.warn('   ⚠️  Connection test failed - please verify credentials');
      this.logger.warn(`   Error: ${error instanceof Error ? error.message : String(error) : 'Unknown error'}`);
    }
  }
}

async function main() {
  const logger = new Logger('LexNovus-Setup');
  
  // Get connection details from command line args or prompt
  const args = process.argv.slice(2);
  
  if (args.length < 3) {
    logger.info('🚀 LexNovus UK Neo4j Instance Configuration');
    logger.info('=========================================');
    logger.info('');
    logger.info('Usage: npm run configure-instance <uri> <username> <password>');
    logger.info('');
    logger.info('Example:');
    logger.info('  npm run configure-instance "neo4j+s://abc123.databases.neo4j.io" "neo4j" "your-password"');
    logger.info('');
    logger.info('Or provide the details when prompted...');
    logger.info('');
    
    // Interactive mode would go here
    logger.error('❌ Please provide connection details');
    process.exit(1);
  }

  const [uri, username, password] = args;
  
  const configurator = new InstanceConfigurator();
  await configurator.configure(uri, username, password);
}

if (require.main === module) {
  main().catch(console.error);
}

export { InstanceConfigurator };