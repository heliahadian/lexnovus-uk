#!/usr/bin/env ts-node

import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '../utils/logger';

/**
 * Real-time Download Progress Monitor
 * 
 * Provides live progress bars and statistics for all smart parallel download jobs
 */

interface JobProgress {
  id: string;
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  currentCases: number;
  totalCases: number;
  currentPage?: number;
  totalPages?: number;
  rate?: number; // cases per minute
  eta?: string;
  filesDownloaded: number;
  startTime?: Date;
  completedTime?: Date;
  errors: number;
}

interface OverallProgress {
  totalJobs: number;
  completedJobs: number;
  runningJobs: number;
  totalCasesExpected: number;
  totalCasesDownloaded: number;
  totalFilesCreated: number;
  overallRate: number;
  estimatedCompletion: string;
  elapsedTime: string;
}

class DownloadProgressMonitor {
  private logger = new Logger('ProgressMonitor');
  private baseDir = path.join(process.cwd(), 'rulings', 'smart-parallel-download');
  private refreshInterval = 5000; // 5 seconds
  private startTime = new Date();
  
  private jobDefinitions = [
    { id: 'uksc', name: 'Supreme Court', expectedCases: 1500, strategy: 'court-filter' },
    { id: 'ukpc', name: 'Privy Council', expectedCases: 3450, strategy: 'court-filter' },
    { id: 'pages-1-1789', name: 'Pages 1-1789', expectedCases: 89450, strategy: 'page-range' },
    { id: 'pages-1790-3578', name: 'Pages 1790-3578', expectedCases: 89450, strategy: 'page-range' },
    { id: 'pages-3579-5367', name: 'Pages 3579-5367', expectedCases: 89450, strategy: 'page-range' },
    { id: 'pages-5368-7153', name: 'Pages 5368-7153', expectedCases: 89300, strategy: 'page-range' }
  ];

  async start(): Promise<void> {
    console.clear();
    console.log('🚀 SMART PARALLEL DOWNLOAD PROGRESS MONITOR');
    console.log('==========================================\n');
    
    // Start monitoring loop
    while (true) {
      try {
        await this.updateProgress();
        await new Promise(resolve => setTimeout(resolve, this.refreshInterval));
      } catch (error) {
        this.logger.error('Monitor error:', error);
        await new Promise(resolve => setTimeout(resolve, this.refreshInterval));
      }
    }
  }

  private async updateProgress(): Promise<void> {
    const jobs = await this.analyzeJobs();
    const overall = this.calculateOverall(jobs);
    
    // Clear screen and redraw
    process.stdout.write('\x1B[2J\x1B[0f');
    
    this.drawHeader(overall);
    this.drawJobProgress(jobs);
    this.drawOverallStats(overall);
    this.drawFooter();
  }

  private async analyzeJobs(): Promise<JobProgress[]> {
    const jobs: JobProgress[] = [];
    
    for (const jobDef of this.jobDefinitions) {
      const jobDir = path.join(this.baseDir, jobDef.id);
      const job: JobProgress = {
        id: jobDef.id,
        name: jobDef.name,
        status: 'pending',
        currentCases: 0,
        totalCases: jobDef.expectedCases,
        filesDownloaded: 0,
        errors: 0
      };
      
      // Check if directory exists
      if (await this.directoryExists(jobDir)) {
        const files = await this.getFiles(jobDir);
        job.filesDownloaded = files.length;
        job.currentCases = Math.floor(files.length / 2); // XML + metadata per case
        
        if (job.currentCases > 0) {
          job.status = job.currentCases >= jobDef.expectedCases ? 'completed' : 'running';
          
          // Estimate rates and ETA for running jobs
          if (job.status === 'running') {
            const elapsedMinutes = this.getElapsedMinutes();
            if (elapsedMinutes > 0) {
              job.rate = job.currentCases / elapsedMinutes;
              const remaining = job.totalCases - job.currentCases;
              const etaMinutes = job.rate > 0 ? remaining / job.rate : 0;
              job.eta = this.formatETA(etaMinutes);
            }
          }
        }
      }
      
      jobs.push(job);
    }
    
    return jobs;
  }

  private calculateOverall(jobs: JobProgress[]): OverallProgress {
    const completed = jobs.filter(j => j.status === 'completed').length;
    const running = jobs.filter(j => j.status === 'running').length;
    const totalCasesDownloaded = jobs.reduce((sum, j) => sum + j.currentCases, 0);
    const totalFilesCreated = jobs.reduce((sum, j) => sum + j.filesDownloaded, 0);
    const totalCasesExpected = jobs.reduce((sum, j) => sum + j.totalCases, 0);
    
    const elapsedMinutes = this.getElapsedMinutes();
    const overallRate = elapsedMinutes > 0 ? totalCasesDownloaded / elapsedMinutes : 0;
    
    const remaining = totalCasesExpected - totalCasesDownloaded;
    const etaMinutes = overallRate > 0 ? remaining / overallRate : 0;
    
    return {
      totalJobs: jobs.length,
      completedJobs: completed,
      runningJobs: running,
      totalCasesExpected,
      totalCasesDownloaded,
      totalFilesCreated,
      overallRate,
      estimatedCompletion: this.formatETA(etaMinutes),
      elapsedTime: this.formatDuration(elapsedMinutes)
    };
  }

  private drawHeader(overall: OverallProgress): void {
    console.log('🚀 SMART PARALLEL DOWNLOAD PROGRESS MONITOR');
    console.log('==========================================');
    console.log(`📊 Overall Progress: ${overall.totalCasesDownloaded.toLocaleString()} / ${overall.totalCasesExpected.toLocaleString()} cases (${((overall.totalCasesDownloaded / overall.totalCasesExpected) * 100).toFixed(1)}%)`);
    console.log(`⏱️  Elapsed: ${overall.elapsedTime} | Rate: ${overall.overallRate.toFixed(1)} cases/min | ETA: ${overall.estimatedCompletion}`);
    console.log(`📁 Files Created: ${overall.totalFilesCreated.toLocaleString()} | Jobs: ${overall.completedJobs}✅ ${overall.runningJobs}🔄 ${overall.totalJobs - overall.completedJobs - overall.runningJobs}⏳`);
    console.log();
  }

  private drawJobProgress(jobs: JobProgress[]): void {
    console.log('📋 JOB PROGRESS:');
    console.log('================');
    
    for (const job of jobs) {
      const percentage = job.totalCases > 0 ? (job.currentCases / job.totalCases) * 100 : 0;
      const progressBar = this.createProgressBar(percentage, 40);
      const statusIcon = this.getStatusIcon(job.status);
      
      console.log(`${statusIcon} ${job.name.padEnd(20)} ${progressBar} ${percentage.toFixed(1)}%`);
      console.log(`   📊 ${job.currentCases.toLocaleString().padStart(7)} / ${job.totalCases.toLocaleString().padEnd(7)} cases | 📁 ${job.filesDownloaded.toLocaleString().padEnd(7)} files`);
      
      if (job.status === 'running' && job.rate && job.eta) {
        console.log(`   ⏱️  Rate: ${job.rate.toFixed(1)} cases/min | ETA: ${job.eta}`);
      }
      
      console.log();
    }
  }

  private drawOverallStats(overall: OverallProgress): void {
    const overallPercentage = (overall.totalCasesDownloaded / overall.totalCasesExpected) * 100;
    const overallProgressBar = this.createProgressBar(overallPercentage, 60);
    
    console.log('🎯 OVERALL PROGRESS:');
    console.log('===================');
    console.log(`${overallProgressBar} ${overallPercentage.toFixed(2)}%`);
    console.log();
    
    console.log('📈 STATISTICS:');
    console.log('==============');
    console.log(`📊 Total Cases: ${overall.totalCasesDownloaded.toLocaleString()} / ${overall.totalCasesExpected.toLocaleString()}`);
    console.log(`📁 Total Files: ${overall.totalFilesCreated.toLocaleString()}`);
    console.log(`⚡ Download Rate: ${overall.overallRate.toFixed(1)} cases/minute`);
    console.log(`⏱️  Elapsed Time: ${overall.elapsedTime}`);
    console.log(`🏁 Estimated Completion: ${overall.estimatedCompletion}`);
    console.log();
  }

  private drawFooter(): void {
    const timestamp = new Date().toLocaleString();
    console.log('📋 SYSTEM STATUS:');
    console.log('================');
    console.log(`🔄 Auto-refresh every ${this.refreshInterval / 1000}s | Last updated: ${timestamp}`);
    console.log(`📂 Download Directory: ${this.baseDir}`);
    console.log('💡 Press Ctrl+C to exit monitor');
  }

  private createProgressBar(percentage: number, width: number): string {
    const filled = Math.round((percentage / 100) * width);
    const empty = width - filled;
    const bar = '█'.repeat(filled) + '░'.repeat(empty);
    return `[${bar}]`;
  }

  private getStatusIcon(status: string): string {
    switch (status) {
      case 'completed': return '✅';
      case 'running': return '🔄';
      case 'failed': return '❌';
      default: return '⏳';
    }
  }

  private getElapsedMinutes(): number {
    return (Date.now() - this.startTime.getTime()) / 60000;
  }

  private formatDuration(minutes: number): string {
    if (minutes < 60) {
      return `${Math.round(minutes)}m`;
    }
    const hours = Math.floor(minutes / 60);
    const mins = Math.round(minutes % 60);
    return `${hours}h ${mins}m`;
  }

  private formatETA(minutes: number): string {
    if (minutes < 1) return 'Soon';
    if (minutes < 60) return `${Math.round(minutes)}m`;
    
    const hours = Math.floor(minutes / 60);
    const mins = Math.round(minutes % 60);
    
    if (hours < 24) {
      return `${hours}h ${mins}m`;
    }
    
    const days = Math.floor(hours / 24);
    const remainingHours = hours % 24;
    return `${days}d ${remainingHours}h`;
  }

  private async directoryExists(dirPath: string): Promise<boolean> {
    try {
      const stats = await fs.promises.stat(dirPath);
      return stats.isDirectory();
    } catch {
      return false;
    }
  }

  private async getFiles(dirPath: string): Promise<string[]> {
    try {
      const files = await fs.promises.readdir(dirPath);
      return files.filter(f => f.endsWith('.xml') || f.endsWith('.json'));
    } catch {
      return [];
    }
  }
}

// Main execution
async function main() {
  const monitor = new DownloadProgressMonitor();
  
  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n\n🛑 Progress monitor stopped by user');
    process.exit(0);
  });
  
  process.on('SIGTERM', () => {
    console.log('\n\n🛑 Progress monitor terminated');
    process.exit(0);
  });
  
  try {
    await monitor.start();
  } catch (error) {
    console.error('❌ Monitor failed:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(console.error);
}