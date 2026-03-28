/**
 * Advanced Rate Limiter for UK National Archives Scraping
 * 
 * Implements court-specific rate limiting with burst capacity, backoff mechanisms,
 * and intelligent traffic shaping to maintain >98% success rate.
 */

import { EventEmitter } from 'events';
import { UKCourt } from '../scraper/types';
import { Logger } from './logger';

interface RateLimiterConfig {
  defaultRequestsPerSecond: number;
  courtSpecificLimits?: Map<string, number>;
  burstCapacity: number;
  backoffOnLimit: boolean;
  backoffMultiplier?: number;
  maxBackoffTime?: number;
  slidingWindowSize?: number;
}

interface CourtLimitConfig {
  requestsPerSecond: number;
  burstCapacity: number;
  currentTokens: number;
  lastRefill: number;
  requestHistory: number[];
  backoffUntil?: number;
  violationCount: number;
}

interface RateLimitStats {
  courtLimits: Map<string, CourtLimitConfig>;
  totalRequestsAllowed: number;
  totalRequestsBlocked: number;
  totalBackoffEvents: number;
  averageWaitTime: number;
  peakRequestsPerSecond: number;
  uptime: number;
  lastStatsReset: Date;
}

interface AcquisitionResult {
  allowed: boolean;
  waitTime?: number;
  tokensRemaining?: number;
  resetTime?: number;
  reason?: string;
}

export class RateLimiter extends EventEmitter {
  private readonly logger: Logger;
  private readonly config: RateLimiterConfig;
  private readonly courtLimits = new Map<string, CourtLimitConfig>();
  private readonly globalStats: RateLimitStats;
  private readonly requestQueue = new Map<string, Array<() => void>>();
  
  private isRunning = false;
  private refillInterval?: NodeJS.Timeout;

  constructor(config: RateLimiterConfig) {
    super();
    this.config = {
      backoffMultiplier: 2.0,
      maxBackoffTime: 30000, // 30 seconds max backoff
      slidingWindowSize: 60000, // 1 minute window
      ...config
    };
    
    this.logger = new Logger('RateLimiter');
    
    // Initialize global stats
    this.globalStats = {
      courtLimits: new Map(),
      totalRequestsAllowed: 0,
      totalRequestsBlocked: 0,
      totalBackoffEvents: 0,
      averageWaitTime: 0,
      peakRequestsPerSecond: 0,
      uptime: 0,
      lastStatsReset: new Date()
    };

    this.initializeCourtLimits();
    this.start();
  }

  /**
   * Initialize court-specific rate limits
   */
  private initializeCourtLimits(): void {
    // Set up default limit
    this.setCourtLimitInternal('default', this.config.defaultRequestsPerSecond);

    // Set up court-specific limits
    if (this.config.courtSpecificLimits) {
      for (const [court, limit] of this.config.courtSpecificLimits) {
        this.setCourtLimitInternal(court, limit);
      }
    }

    this.logger.info(`Initialized rate limits for ${this.courtLimits.size} court configurations`);
  }

  /**
   * Set court-specific rate limit
   */
  async setCourtLimit(court: UKCourt | string, requestsPerSecond: number): Promise<void> {
    const courtKey = typeof court === 'string' ? court : court.toString();
    this.setCourtLimitInternal(courtKey, requestsPerSecond);
    
    this.logger.info(`Updated rate limit for ${courtKey}: ${requestsPerSecond} requests/second`);
    this.emit('courtLimitUpdated', { court: courtKey, limit: requestsPerSecond });
  }

  /**
   * Internal method to set court limit
   */
  private setCourtLimitInternal(court: string, requestsPerSecond: number): void {
    const now = Date.now();
    
    const limitConfig: CourtLimitConfig = {
      requestsPerSecond,
      burstCapacity: this.config.burstCapacity,
      currentTokens: this.config.burstCapacity,
      lastRefill: now,
      requestHistory: [],
      violationCount: 0
    };

    this.courtLimits.set(court, limitConfig);
    this.globalStats.courtLimits.set(court, limitConfig);
  }

  /**
   * Acquire permission to make a request
   */
  async acquire(court?: UKCourt | string): Promise<void> {
    if (!this.isRunning) {
      throw new Error('Rate limiter is not running');
    }

    const courtKey = court ? 
      (typeof court === 'string' ? court : court.toString()) : 
      'default';

    const result = await this.tryAcquire(courtKey);
    
    if (result.allowed) {
      this.globalStats.totalRequestsAllowed++;
      this.emit('requestAllowed', { court: courtKey, tokensRemaining: result.tokensRemaining });
      return;
    }

    // Handle rate limiting
    this.globalStats.totalRequestsBlocked++;
    
    if (result.waitTime && result.waitTime > 0) {
      this.logger.debug(`Rate limited for ${courtKey}, waiting ${result.waitTime}ms`);
      this.emit('requestLimited', { 
        court: courtKey, 
        waitTime: result.waitTime,
        reason: result.reason 
      });

      await this.waitForTokens(courtKey, result.waitTime);
      return this.acquire(court); // Retry after waiting
    }

    throw new Error(`Rate limit exceeded for ${courtKey}: ${result.reason}`);
  }

  /**
   * Try to acquire a token without waiting
   */
  private async tryAcquire(court: string): Promise<AcquisitionResult> {
    let limitConfig = this.courtLimits.get(court);
    
    if (!limitConfig) {
      // Use default if court not configured
      limitConfig = this.courtLimits.get('default');
      if (!limitConfig) {
        throw new Error('No rate limit configuration available');
      }
    }

    const now = Date.now();

    // Check if in backoff period
    if (limitConfig.backoffUntil && now < limitConfig.backoffUntil) {
      const waitTime = limitConfig.backoffUntil - now;
      return {
        allowed: false,
        waitTime,
        reason: 'In backoff period'
      };
    }

    // Refill tokens based on time passed
    this.refillTokens(limitConfig, now);

    // Check sliding window for additional protection
    if (!this.checkSlidingWindow(limitConfig, now)) {
      const waitTime = this.calculateSlidingWindowWait(limitConfig, now);
      return {
        allowed: false,
        waitTime,
        reason: 'Sliding window limit exceeded'
      };
    }

    // Check if tokens available
    if (limitConfig.currentTokens < 1) {
      const waitTime = this.calculateTokenWaitTime(limitConfig);
      return {
        allowed: false,
        waitTime,
        reason: 'No tokens available'
      };
    }

    // Consume token
    limitConfig.currentTokens -= 1;
    limitConfig.requestHistory.push(now);
    
    // Cleanup old history
    this.cleanupRequestHistory(limitConfig, now);

    return {
      allowed: true,
      tokensRemaining: limitConfig.currentTokens,
      resetTime: this.calculateResetTime(limitConfig)
    };
  }

  /**
   * Refill tokens based on elapsed time
   */
  private refillTokens(limitConfig: CourtLimitConfig, now: number): void {
    const timePassed = now - limitConfig.lastRefill;
    const tokensToAdd = Math.floor((timePassed / 1000) * limitConfig.requestsPerSecond);
    
    if (tokensToAdd > 0) {
      limitConfig.currentTokens = Math.min(
        limitConfig.burstCapacity,
        limitConfig.currentTokens + tokensToAdd
      );
      limitConfig.lastRefill = now;
    }
  }

  /**
   * Check sliding window constraints
   */
  private checkSlidingWindow(limitConfig: CourtLimitConfig, now: number): boolean {
    const windowStart = now - (this.config.slidingWindowSize || 60000);
    const recentRequests = limitConfig.requestHistory.filter(time => time > windowStart);
    
    const allowedInWindow = (limitConfig.requestsPerSecond * (this.config.slidingWindowSize || 60000)) / 1000;
    
    return recentRequests.length < allowedInWindow;
  }

  /**
   * Calculate wait time for sliding window
   */
  private calculateSlidingWindowWait(limitConfig: CourtLimitConfig, now: number): number {
    const windowStart = now - (this.config.slidingWindowSize || 60000);
    const oldestRequest = limitConfig.requestHistory.find(time => time > windowStart);
    
    if (oldestRequest) {
      return (this.config.slidingWindowSize || 60000) - (now - oldestRequest) + 100;
    }
    
    return 1000; // Default 1 second wait
  }

  /**
   * Calculate token wait time
   */
  private calculateTokenWaitTime(limitConfig: CourtLimitConfig): number {
    const tokensNeeded = 1 - limitConfig.currentTokens;
    const timePerToken = 1000 / limitConfig.requestsPerSecond;
    return Math.ceil(tokensNeeded * timePerToken);
  }

  /**
   * Calculate token bucket reset time
   */
  private calculateResetTime(limitConfig: CourtLimitConfig): number {
    const tokensToFull = limitConfig.burstCapacity - limitConfig.currentTokens;
    const timePerToken = 1000 / limitConfig.requestsPerSecond;
    return Date.now() + (tokensToFull * timePerToken);
  }

  /**
   * Wait for tokens to become available
   */
  private async waitForTokens(court: string, waitTime: number): Promise<void> {
    const adjustedWaitTime = Math.min(waitTime, this.config.maxBackoffTime || 30000);
    
    this.logger.debug(`Waiting ${adjustedWaitTime}ms for rate limit reset (${court})`);
    
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve();
      }, adjustedWaitTime);
    });
  }

  /**
   * Cleanup old request history
   */
  private cleanupRequestHistory(limitConfig: CourtLimitConfig, now: number): void {
    const cutoff = now - (this.config.slidingWindowSize || 60000);
    limitConfig.requestHistory = limitConfig.requestHistory.filter(time => time > cutoff);
  }

  /**
   * Start rate limiter operations
   */
  private start(): void {
    if (this.isRunning) return;
    
    this.isRunning = true;
    
    // Start token refill interval
    this.refillInterval = setInterval(() => {
      this.refillAllBuckets();
    }, 1000); // Refill every second

    this.logger.info('Rate limiter started');
    this.emit('started');
  }

  /**
   * Stop rate limiter operations
   */
  stop(): void {
    if (!this.isRunning) return;
    
    this.isRunning = false;
    
    if (this.refillInterval) {
      clearInterval(this.refillInterval);
      this.refillInterval = undefined;
    }

    this.logger.info('Rate limiter stopped');
    this.emit('stopped');
  }

  /**
   * Refill all token buckets
   */
  private refillAllBuckets(): void {
    const now = Date.now();
    
    for (const limitConfig of this.courtLimits.values()) {
      this.refillTokens(limitConfig, now);
    }
  }

  /**
   * Trigger backoff for a court due to violations
   */
  async triggerBackoff(court: UKCourt | string, reason?: string): Promise<void> {
    const courtKey = typeof court === 'string' ? court : court.toString();
    const limitConfig = this.courtLimits.get(courtKey);
    
    if (!limitConfig) return;

    limitConfig.violationCount++;
    
    const backoffTime = Math.min(
      1000 * Math.pow(this.config.backoffMultiplier || 2, limitConfig.violationCount),
      this.config.maxBackoffTime || 30000
    );
    
    limitConfig.backoffUntil = Date.now() + backoffTime;
    this.globalStats.totalBackoffEvents++;

    this.logger.warn(`Triggered backoff for ${courtKey}: ${backoffTime}ms (reason: ${reason || 'violation'})`);
    this.emit('backoffTriggered', { 
      court: courtKey, 
      backoffTime, 
      violationCount: limitConfig.violationCount,
      reason 
    });
  }

  /**
   * Reset backoff for a court
   */
  async resetBackoff(court: UKCourt | string): Promise<void> {
    const courtKey = typeof court === 'string' ? court : court.toString();
    const limitConfig = this.courtLimits.get(courtKey);
    
    if (!limitConfig) return;

    limitConfig.violationCount = 0;
    limitConfig.backoffUntil = undefined;

    this.logger.info(`Reset backoff for ${courtKey}`);
    this.emit('backoffReset', { court: courtKey });
  }

  /**
   * Check if court is currently in backoff
   */
  isInBackoff(court: UKCourt | string): boolean {
    const courtKey = typeof court === 'string' ? court : court.toString();
    const limitConfig = this.courtLimits.get(courtKey);
    
    if (!limitConfig || !limitConfig.backoffUntil) return false;
    
    return Date.now() < limitConfig.backoffUntil;
  }

  /**
   * Get current rate limit status for a court
   */
  getCourtStatus(court: UKCourt | string): {
    requestsPerSecond: number;
    currentTokens: number;
    burstCapacity: number;
    isInBackoff: boolean;
    backoffTimeRemaining?: number;
    violationCount: number;
    recentRequestRate: number;
  } | null {
    
    const courtKey = typeof court === 'string' ? court : court.toString();
    const limitConfig = this.courtLimits.get(courtKey);
    
    if (!limitConfig) return null;

    const now = Date.now();
    const recentRequests = limitConfig.requestHistory.filter(
      time => time > now - 10000 // Last 10 seconds
    );
    
    return {
      requestsPerSecond: limitConfig.requestsPerSecond,
      currentTokens: limitConfig.currentTokens,
      burstCapacity: limitConfig.burstCapacity,
      isInBackoff: this.isInBackoff(courtKey),
      backoffTimeRemaining: limitConfig.backoffUntil ? 
        Math.max(0, limitConfig.backoffUntil - now) : undefined,
      violationCount: limitConfig.violationCount,
      recentRequestRate: recentRequests.length / 10 // requests per second in last 10 seconds
    };
  }

  /**
   * Get comprehensive rate limiter statistics
   */
  getStats(): RateLimitStats & {
    activeQueues: number;
    courtStatusMap: { [court: string]: any };
    systemHealth: {
      overallSuccessRate: number;
      averageTokensAvailable: number;
      totalCourtsInBackoff: number;
    };
  } {
    
    const now = Date.now();
    const uptime = now - this.globalStats.lastStatsReset.getTime();
    
    const courtStatusMap: { [court: string]: any } = {};
    let totalTokens = 0;
    let totalCapacity = 0;
    let courtsInBackoff = 0;

    for (const [court, limitConfig] of this.courtLimits) {
      courtStatusMap[court] = this.getCourtStatus(court);
      totalTokens += limitConfig.currentTokens;
      totalCapacity += limitConfig.burstCapacity;
      
      if (this.isInBackoff(court)) {
        courtsInBackoff++;
      }
    }

    const totalRequests = this.globalStats.totalRequestsAllowed + this.globalStats.totalRequestsBlocked;
    const overallSuccessRate = totalRequests > 0 ? 
      this.globalStats.totalRequestsAllowed / totalRequests : 1;

    return {
      ...this.globalStats,
      uptime,
      activeQueues: this.requestQueue.size,
      courtStatusMap,
      systemHealth: {
        overallSuccessRate,
        averageTokensAvailable: totalCapacity > 0 ? totalTokens / totalCapacity : 0,
        totalCourtsInBackoff: courtsInBackoff
      }
    };
  }

  /**
   * Reset all statistics
   */
  resetStats(): void {
    this.globalStats.totalRequestsAllowed = 0;
    this.globalStats.totalRequestsBlocked = 0;
    this.globalStats.totalBackoffEvents = 0;
    this.globalStats.averageWaitTime = 0;
    this.globalStats.peakRequestsPerSecond = 0;
    this.globalStats.lastStatsReset = new Date();
    
    // Reset violation counts but keep limits
    for (const limitConfig of this.courtLimits.values()) {
      limitConfig.violationCount = 0;
      limitConfig.backoffUntil = undefined;
      limitConfig.requestHistory = [];
    }

    this.logger.info('Rate limiter statistics reset');
    this.emit('statsReset');
  }

  /**
   * Update rate limits dynamically based on performance
   */
  async adaptiveLimitAdjustment(
    court: UKCourt | string,
    successRate: number,
    responseTime: number
  ): Promise<void> {
    
    const courtKey = typeof court === 'string' ? court : court.toString();
    const limitConfig = this.courtLimits.get(courtKey);
    
    if (!limitConfig) return;

    const currentLimit = limitConfig.requestsPerSecond;
    let newLimit = currentLimit;

    // Increase limit if performing well
    if (successRate > 0.95 && responseTime < 1000) {
      newLimit = Math.min(currentLimit * 1.1, 10); // Max 10 requests/second
      
    // Decrease limit if performing poorly
    } else if (successRate < 0.85 || responseTime > 3000) {
      newLimit = Math.max(currentLimit * 0.8, 0.5); // Min 0.5 requests/second
    }

    if (Math.abs(newLimit - currentLimit) > 0.1) {
      await this.setCourtLimit(courtKey, newLimit);
      this.logger.info(`Adaptive adjustment for ${courtKey}: ${currentLimit} → ${newLimit} req/s`);
      this.emit('adaptiveAdjustment', { 
        court: courtKey, 
        oldLimit: currentLimit, 
        newLimit,
        successRate,
        responseTime 
      });
    }
  }
}