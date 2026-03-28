/**
 * Circuit Breaker Pattern Implementation
 * 
 * Provides fault tolerance and resilience for UK National Archives scraping
 * with intelligent failure detection, recovery mechanisms, and adaptive thresholds.
 */

import { EventEmitter } from 'events';
import { Logger } from './logger';

export enum CircuitBreakerState {
  CLOSED = 'closed',      // Normal operation
  OPEN = 'open',          // Failing, requests blocked
  HALF_OPEN = 'half_open' // Testing recovery
}

interface CircuitBreakerConfig {
  failureThreshold: number;     // Number of failures to trip breaker
  recoveryTimeout: number;      // Time before attempting recovery (ms)
  monitoringWindow: number;     // Window to track failures (ms)
  halfOpenMaxCalls: number;     // Max calls to allow in half-open state
  successThreshold?: number;    // Successes needed to close from half-open
  timeoutThreshold?: number;    // Request timeout threshold (ms)
  adaptiveThresholds?: boolean; // Enable adaptive threshold adjustment
  onStateChange?: (state: string) => void; // State change callback
}

interface FailureRecord {
  timestamp: number;
  error: string;
  duration?: number;
  url?: string;
}

interface SuccessRecord {
  timestamp: number;
  duration: number;
  url?: string;
}

interface CircuitBreakerMetrics {
  state: CircuitBreakerState;
  failureCount: number;
  successCount: number;
  totalRequests: number;
  failureRate: number;
  averageResponseTime: number;
  lastFailureTime?: number;
  lastSuccessTime?: number;
  tripCount: number;
  recoveryCount: number;
  uptime: number;
  stateHistory: Array<{
    state: CircuitBreakerState;
    timestamp: number;
    reason?: string;
  }>;
}

interface RequestResult {
  allowed: boolean;
  reason?: string;
  retryAfter?: number;
  currentState: CircuitBreakerState;
}

export class CircuitBreaker extends EventEmitter {
  private readonly logger: Logger;
  private readonly config: CircuitBreakerConfig;
  
  private state: CircuitBreakerState = CircuitBreakerState.CLOSED;
  private failureHistory: FailureRecord[] = [];
  private successHistory: SuccessRecord[] = [];
  private halfOpenCallCount = 0;
  private halfOpenSuccessCount = 0;
  private lastStateChange = Date.now();
  private tripCount = 0;
  private recoveryCount = 0;
  private readonly startTime = Date.now();
  
  private stateHistory: Array<{
    state: CircuitBreakerState;
    timestamp: number;
    reason?: string;
  }> = [];

  private recoveryTimer?: NodeJS.Timeout;

  constructor(config: CircuitBreakerConfig) {
    super();
    
    this.config = {
      successThreshold: 3,
      timeoutThreshold: 10000,
      adaptiveThresholds: true,
      ...config
    };
    
    this.logger = new Logger('CircuitBreaker');
    
    // Record initial state
    this.recordStateChange(this.state, 'Initialized');
    
    this.logger.info(`Circuit breaker initialized in ${this.state} state`);
    this.logger.info(`Config: failure threshold=${config.failureThreshold}, recovery timeout=${config.recoveryTimeout}ms`);
  }

  /**
   * Check if a request should be allowed through
   */
  shouldAllowRequest(): RequestResult {
    this.cleanupOldRecords();

    switch (this.state) {
      case CircuitBreakerState.CLOSED:
        return this.handleClosedState();
        
      case CircuitBreakerState.OPEN:
        return this.handleOpenState();
        
      case CircuitBreakerState.HALF_OPEN:
        return this.handleHalfOpenState();
        
      default:
        return {
          allowed: false,
          reason: 'Unknown circuit breaker state',
          currentState: this.state
        };
    }
  }

  /**
   * Record a successful request
   */
  recordSuccess(duration?: number, url?: string): void {
    const now = Date.now();
    
    const successRecord: SuccessRecord = {
      timestamp: now,
      duration: duration || 0,
      url
    };
    
    this.successHistory.push(successRecord);
    
    this.logger.debug(`Success recorded: ${url || 'unknown'} (${duration}ms)`);

    // Handle state transitions based on success
    switch (this.state) {
      case CircuitBreakerState.HALF_OPEN:
        this.handleHalfOpenSuccess();
        break;
        
      case CircuitBreakerState.CLOSED:
        // Remain closed, but maybe adjust thresholds
        if (this.config.adaptiveThresholds) {
          this.adjustThresholds();
        }
        break;
    }

    this.emit('success', { duration, url, state: this.state });
  }

  /**
   * Record a failed request
   */
  recordFailure(error: string, duration?: number, url?: string): void {
    const now = Date.now();
    
    const failureRecord: FailureRecord = {
      timestamp: now,
      error,
      duration,
      url
    };
    
    this.failureHistory.push(failureRecord);
    
    this.logger.debug(`Failure recorded: ${error} for ${url || 'unknown'}`);

    // Check if we should trip the breaker
    this.evaluateFailureThreshold();

    this.emit('failure', { error, duration, url, state: this.state });
  }

  /**
   * Handle requests when circuit is closed (normal operation)
   */
  private handleClosedState(): RequestResult {
    const recentFailures = this.getRecentFailures();
    
    if (recentFailures.length >= this.config.failureThreshold) {
      this.tripBreaker('Failure threshold exceeded');
      return {
        allowed: false,
        reason: 'Circuit breaker tripped - too many failures',
        retryAfter: this.config.recoveryTimeout,
        currentState: this.state
      };
    }

    return {
      allowed: true,
      currentState: this.state
    };
  }

  /**
   * Handle requests when circuit is open (failing)
   */
  private handleOpenState(): RequestResult {
    const now = Date.now();
    const timeSinceTrip = now - this.lastStateChange;
    
    if (timeSinceTrip >= this.config.recoveryTimeout) {
      this.transitionToHalfOpen('Recovery timeout reached');
      return this.handleHalfOpenState();
    }

    const retryAfter = this.config.recoveryTimeout - timeSinceTrip;
    
    return {
      allowed: false,
      reason: 'Circuit breaker is open',
      retryAfter,
      currentState: this.state
    };
  }

  /**
   * Handle requests when circuit is half-open (testing)
   */
  private handleHalfOpenState(): RequestResult {
    if (this.halfOpenCallCount >= this.config.halfOpenMaxCalls) {
      return {
        allowed: false,
        reason: 'Half-open call limit reached',
        retryAfter: 1000, // Short retry delay
        currentState: this.state
      };
    }

    this.halfOpenCallCount++;
    
    return {
      allowed: true,
      currentState: this.state
    };
  }

  /**
   * Handle success in half-open state
   */
  private handleHalfOpenSuccess(): void {
    this.halfOpenSuccessCount++;
    
    const successThreshold = this.config.successThreshold || 3;
    
    if (this.halfOpenSuccessCount >= successThreshold) {
      this.closeBreaker('Sufficient successes in half-open state');
    }
  }

  /**
   * Evaluate if failure threshold is met
   */
  private evaluateFailureThreshold(): void {
    if (this.state !== CircuitBreakerState.CLOSED) {
      // If in half-open and we get a failure, open immediately
      if (this.state === CircuitBreakerState.HALF_OPEN) {
        this.tripBreaker('Failure in half-open state');
      }
      return;
    }

    const recentFailures = this.getRecentFailures();
    
    if (recentFailures.length >= this.config.failureThreshold) {
      this.tripBreaker('Failure threshold exceeded');
    }
  }

  /**
   * Trip the circuit breaker to open state
   */
  private tripBreaker(reason: string): void {
    this.state = CircuitBreakerState.OPEN;
    this.lastStateChange = Date.now();
    this.tripCount++;
    
    this.recordStateChange(this.state, reason);
    
    // Schedule recovery attempt
    this.scheduleRecovery();
    
    this.logger.warn(`Circuit breaker tripped: ${reason}`);
    this.emit('circuitBreakerTripped', { reason, tripCount: this.tripCount });
  }

  /**
   * Close the circuit breaker (normal operation)
   */
  private closeBreaker(reason: string): void {
    this.state = CircuitBreakerState.CLOSED;
    this.lastStateChange = Date.now();
    this.halfOpenCallCount = 0;
    this.halfOpenSuccessCount = 0;
    this.recoveryCount++;
    
    this.recordStateChange(this.state, reason);
    
    this.clearRecoveryTimer();
    
    this.logger.info(`Circuit breaker closed: ${reason}`);
    this.emit('circuitBreakerClosed', { reason, recoveryCount: this.recoveryCount });
  }

  /**
   * Transition to half-open state
   */
  private transitionToHalfOpen(reason: string): void {
    this.state = CircuitBreakerState.HALF_OPEN;
    this.lastStateChange = Date.now();
    this.halfOpenCallCount = 0;
    this.halfOpenSuccessCount = 0;
    
    this.recordStateChange(this.state, reason);
    
    this.logger.info(`Circuit breaker half-open: ${reason}`);
    this.emit('circuitBreakerHalfOpen', { reason });
  }

  /**
   * Schedule recovery attempt
   */
  private scheduleRecovery(): void {
    this.clearRecoveryTimer();
    
    this.recoveryTimer = setTimeout(() => {
      if (this.state === CircuitBreakerState.OPEN) {
        this.transitionToHalfOpen('Scheduled recovery');
      }
    }, this.config.recoveryTimeout);
  }

  /**
   * Clear recovery timer
   */
  private clearRecoveryTimer(): void {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = undefined;
    }
  }

  /**
   * Get recent failures within monitoring window
   */
  private getRecentFailures(): FailureRecord[] {
    const now = Date.now();
    const windowStart = now - this.config.monitoringWindow;
    
    return this.failureHistory.filter(record => record.timestamp > windowStart);
  }

  /**
   * Get recent successes within monitoring window
   */
  private getRecentSuccesses(): SuccessRecord[] {
    const now = Date.now();
    const windowStart = now - this.config.monitoringWindow;
    
    return this.successHistory.filter(record => record.timestamp > windowStart);
  }

  /**
   * Clean up old records outside monitoring window
   */
  private cleanupOldRecords(): void {
    const now = Date.now();
    const cutoff = now - (this.config.monitoringWindow * 2); // Keep extra history for metrics
    
    this.failureHistory = this.failureHistory.filter(record => record.timestamp > cutoff);
    this.successHistory = this.successHistory.filter(record => record.timestamp > cutoff);
    
    // Cleanup state history (keep last 100 entries)
    if (this.stateHistory.length > 100) {
      this.stateHistory = this.stateHistory.slice(-100);
    }
  }

  /**
   * Record state change in history
   */
  private recordStateChange(state: CircuitBreakerState, reason?: string): void {
    this.stateHistory.push({
      state,
      timestamp: Date.now(),
      reason
    });

    // Emit state change event with config callback
    if (this.config.onStateChange) {
      this.config.onStateChange(state);
    }
  }

  /**
   * Adjust thresholds based on recent performance
   */
  private adjustThresholds(): void {
    if (!this.config.adaptiveThresholds) return;

    const recentFailures = this.getRecentFailures();
    const recentSuccesses = this.getRecentSuccesses();
    const totalRecent = recentFailures.length + recentSuccesses.length;
    
    if (totalRecent < 10) return; // Need enough data

    const failureRate = recentFailures.length / totalRecent;
    const avgResponseTime = this.calculateAverageResponseTime();

    // Adjust failure threshold based on performance
    if (failureRate < 0.1 && avgResponseTime < 2000) {
      // System performing well, can be more tolerant
      // Note: Would need to modify config to allow dynamic adjustment
      this.logger.debug('System performing well - could increase failure tolerance');
    } else if (failureRate > 0.3 || avgResponseTime > 5000) {
      // System struggling, be more strict
      this.logger.debug('System struggling - should decrease failure tolerance');
    }
  }

  /**
   * Calculate average response time from recent records
   */
  private calculateAverageResponseTime(): number {
    const recentSuccesses = this.getRecentSuccesses();
    const recentFailures = this.getRecentFailures().filter(f => f.duration !== undefined);
    
    const allDurations = [
      ...recentSuccesses.map(s => s.duration),
      ...recentFailures.map(f => f.duration || 0)
    ];
    
    if (allDurations.length === 0) return 0;
    
    return allDurations.reduce((sum, duration) => sum + duration, 0) / allDurations.length;
  }

  /**
   * Get current circuit breaker state
   */
  getState(): CircuitBreakerState {
    return this.state;
  }

  /**
   * Check if circuit breaker is healthy
   */
  isHealthy(): boolean {
    this.cleanupOldRecords();
    
    const recentFailures = this.getRecentFailures();
    const recentSuccesses = this.getRecentSuccesses();
    const totalRecent = recentFailures.length + recentSuccesses.length;
    
    if (totalRecent === 0) return true; // No recent activity
    
    const failureRate = recentFailures.length / totalRecent;
    return failureRate < 0.5 && this.state !== CircuitBreakerState.OPEN;
  }

  /**
   * Get comprehensive metrics
   */
  getMetrics(): CircuitBreakerMetrics {
    this.cleanupOldRecords();
    
    const recentFailures = this.getRecentFailures();
    const recentSuccesses = this.getRecentSuccesses();
    const totalRecent = recentFailures.length + recentSuccesses.length;
    
    const failureRate = totalRecent > 0 ? recentFailures.length / totalRecent : 0;
    const averageResponseTime = this.calculateAverageResponseTime();
    
    const lastFailure = this.failureHistory.length > 0 ? 
      Math.max(...this.failureHistory.map(f => f.timestamp)) : undefined;
    const lastSuccess = this.successHistory.length > 0 ? 
      Math.max(...this.successHistory.map(s => s.timestamp)) : undefined;

    return {
      state: this.state,
      failureCount: recentFailures.length,
      successCount: recentSuccesses.length,
      totalRequests: totalRecent,
      failureRate,
      averageResponseTime,
      lastFailureTime: lastFailure,
      lastSuccessTime: lastSuccess,
      tripCount: this.tripCount,
      recoveryCount: this.recoveryCount,
      uptime: Date.now() - this.startTime,
      stateHistory: [...this.stateHistory]
    };
  }

  /**
   * Reset circuit breaker to initial state
   */
  reset(): void {
    this.state = CircuitBreakerState.CLOSED;
    this.lastStateChange = Date.now();
    this.failureHistory = [];
    this.successHistory = [];
    this.halfOpenCallCount = 0;
    this.halfOpenSuccessCount = 0;
    this.tripCount = 0;
    this.recoveryCount = 0;
    
    this.clearRecoveryTimer();
    this.recordStateChange(this.state, 'Manual reset');
    
    this.logger.info('Circuit breaker reset');
    this.emit('circuitBreakerReset');
  }

  /**
   * Force circuit breaker to specific state (for testing)
   */
  forceState(state: CircuitBreakerState, reason = 'Forced state change'): void {
    const previousState = this.state;
    this.state = state;
    this.lastStateChange = Date.now();
    this.halfOpenCallCount = 0;
    this.halfOpenSuccessCount = 0;
    
    this.clearRecoveryTimer();
    
    if (state === CircuitBreakerState.OPEN) {
      this.scheduleRecovery();
    }
    
    this.recordStateChange(state, reason);
    
    this.logger.warn(`Circuit breaker state forced: ${previousState} → ${state}`);
    this.emit('stateForced', { previousState, newState: state, reason });
  }

  /**
   * Get failure analysis
   */
  getFailureAnalysis(): {
    topErrors: Array<{ error: string; count: number; percentage: number }>;
    errorsByTimeOfDay: { [hour: number]: number };
    averageTimeBetweenFailures: number;
    slowestRequests: Array<{ url?: string; duration: number; timestamp: number }>;
  } {
    
    // Analyze error patterns
    const errorCounts = new Map<string, number>();
    this.failureHistory.forEach(failure => {
      const count = errorCounts.get(failure.error) || 0;
      errorCounts.set(failure.error, count + 1);
    });

    const totalErrors = this.failureHistory.length;
    const topErrors = Array.from(errorCounts.entries())
      .map(([error, count]) => ({
        error,
        count,
        percentage: totalErrors > 0 ? (count / totalErrors) * 100 : 0
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    // Analyze errors by time of day
    const errorsByTimeOfDay: { [hour: number]: number } = {};
    this.failureHistory.forEach(failure => {
      const hour = new Date(failure.timestamp).getHours();
      errorsByTimeOfDay[hour] = (errorsByTimeOfDay[hour] || 0) + 1;
    });

    // Calculate average time between failures
    let averageTimeBetweenFailures = 0;
    if (this.failureHistory.length > 1) {
      const timestamps = this.failureHistory
        .map(f => f.timestamp)
        .sort((a, b) => a - b);
      
      let totalGaps = 0;
      for (let i = 1; i < timestamps.length; i++) {
        totalGaps += timestamps[i] - timestamps[i - 1];
      }
      averageTimeBetweenFailures = totalGaps / (timestamps.length - 1);
    }

    // Find slowest requests
    const requestsWithDuration = [
      ...this.failureHistory.filter(f => f.duration !== undefined),
      ...this.successHistory
    ].map(record => ({
      url: 'url' in record ? record.url : undefined,
      duration: 'duration' in record ? record.duration || 0 : record.duration,
      timestamp: record.timestamp
    }));

    const slowestRequests = requestsWithDuration
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 10);

    return {
      topErrors,
      errorsByTimeOfDay,
      averageTimeBetweenFailures,
      slowestRequests
    };
  }

  /**
   * Cleanup and shutdown
   */
  shutdown(): void {
    this.clearRecoveryTimer();
    this.removeAllListeners();
    this.logger.info('Circuit breaker shutdown');
  }
}