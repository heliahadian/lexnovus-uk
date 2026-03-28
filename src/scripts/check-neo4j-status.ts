#!/usr/bin/env ts-node

/**
 * Quick Neo4j Status Checker for LexNovus UK
 * Checks if Neo4j is running and accessible
 */

import * as dotenv from 'dotenv';
import { exec } from 'child_process';
import { promisify } from 'util';
import { Logger } from '../utils/logger';

// Load environment variables
dotenv.config();

const execAsync = promisify(exec);

class Neo4jStatusChecker {
  private logger: Logger;

  constructor() {
    this.logger = new Logger('Neo4jStatusChecker');
  }

  async checkStatus(): Promise<void> {
    this.logger.info('🔍 Checking Neo4j Status for LexNovus UK...');
    this.logger.info(`📊 Database ID: ${process.env.NEO4J_DATABASE || 'default'}`);
    this.logger.info(`🔗 Connection URI: ${process.env.NEO4J_URI || 'bolt://localhost:7687'}`);

    // Check if port 7687 is open (Neo4j Bolt protocol)
    await this.checkPort(7687, 'Neo4j Bolt Protocol');
    
    // Check if port 7474 is open (Neo4j HTTP)
    await this.checkPort(7474, 'Neo4j HTTP Interface');

    // Check for Neo4j processes
    await this.checkNeo4jProcesses();

    // Give recommendations
    await this.provideRecommendations();
  }

  private async checkPort(port: number, description: string): Promise<void> {
    try {
      const { stdout } = await execAsync(`lsof -i :${port}`);
      if (stdout.trim()) {
        this.logger.info(`✅ ${description} (port ${port}) is ACTIVE`);
        
        // Parse the process info
        const lines = stdout.trim().split('\n');
        if (lines.length > 1) {
          const processLine = lines[1];
          const parts = processLine.split(/\s+/);
          const process = parts[0];
          const pid = parts[1];
          this.logger.info(`   Process: ${process} (PID: ${pid})`);
        }
      }
    } catch (error) {
      this.logger.warn(`❌ ${description} (port ${port}) is NOT running`);
    }
  }

  private async checkNeo4jProcesses(): Promise<void> {
    try {
      const { stdout } = await execAsync(`ps aux | grep -i neo4j | grep -v grep`);
      if (stdout.trim()) {
        this.logger.info('✅ Neo4j processes found:');
        const lines = stdout.trim().split('\n');
        lines.forEach((line, index) => {
          const parts = line.split(/\s+/);
          const user = parts[0];
          const pid = parts[1];
          const command = parts.slice(10).join(' ');
          this.logger.info(`   ${index + 1}. PID ${pid} (${user}): ${command.substring(0, 80)}...`);
        });
      } else {
        this.logger.warn('❌ No Neo4j processes found');
      }
    } catch (error) {
      this.logger.warn('❌ Could not check for Neo4j processes');
    }
  }

  private async provideRecommendations(): Promise<void> {
    this.logger.info('');
    this.logger.info('💡 Recommendations:');

    // Check if Neo4j Desktop might be installed
    try {
      await execAsync('ls /Applications/Neo4j\\ Desktop.app 2>/dev/null');
      this.logger.info('   📱 Neo4j Desktop detected - Start your LexNovus UK database (ID: 0f8ad885)');
      this.logger.info('   🎯 Make sure the database is STARTED in Neo4j Desktop');
      this.logger.info('   🔑 Verify the password matches your .env configuration');
    } catch (error) {
      // Neo4j Desktop not found, suggest other options
      this.logger.info('   📦 Install Neo4j:');
      this.logger.info('      Option 1: Neo4j Desktop (recommended) - https://neo4j.com/download/');
      this.logger.info('      Option 2: Homebrew - brew install neo4j && brew services start neo4j');
      this.logger.info('      Option 3: Docker - see SETUP_GUIDE.md for docker command');
    }

    this.logger.info('');
    this.logger.info('🔧 Once Neo4j is running:');
    this.logger.info('   1. npm run test-neo4j (test connection)');
    this.logger.info('   2. npm run enterprise-import-dry (test import)');
    this.logger.info('   3. npm run enterprise-import (full import)');
    
    this.logger.info('');
    this.logger.info(`📋 Your Configuration:`);
    this.logger.info(`   Database ID: ${process.env.NEO4J_DATABASE || 'default'}`);
    this.logger.info(`   URI: ${process.env.NEO4J_URI || 'bolt://localhost:7687'}`);
    this.logger.info(`   Username: ${process.env.NEO4J_USERNAME || 'neo4j'}`);
    this.logger.info(`   Password: ${process.env.NEO4J_PASSWORD ? '***configured***' : 'NOT SET'}`);
  }
}

async function main() {
  const checker = new Neo4jStatusChecker();
  await checker.checkStatus();
}

if (require.main === module) {
  main().catch(console.error);
}

export { Neo4jStatusChecker };