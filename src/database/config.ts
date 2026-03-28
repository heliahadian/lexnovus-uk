import { DataSource } from 'typeorm';
import { UKCourtDecision, UKJudge, UKCourtInfo } from './entities/uk-case.entity';
import dotenv from 'dotenv';

dotenv.config({ path: 'config/.env' });

// Production-optimized database configuration for 60+ concurrent scrapers
export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432'),
  username: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'lexnovus_uk',
  synchronize: process.env.NODE_ENV !== 'production', // Auto-sync in dev
  logging: process.env.NODE_ENV === 'development',
  
  // Connection Pool Configuration for High Concurrency
  extra: {
    // Connection Pool Settings
    max: parseInt(process.env.DB_POOL_MAX || '200'),           // Maximum connections (system requirement)
    min: parseInt(process.env.DB_POOL_MIN || '10'),            // Minimum connections
    idle: parseInt(process.env.DB_POOL_IDLE_TIMEOUT || '30000'), // 30 seconds
    acquire: parseInt(process.env.DB_POOL_ACQUIRE_TIMEOUT || '60000'), // 60 seconds
    evict: parseInt(process.env.DB_POOL_EVICTION_RUN || '10000'), // 10 seconds
    
    // PostgreSQL-specific optimizations
    application_name: 'lexnovus_batch_processor',
    statement_timeout: parseInt(process.env.DB_STATEMENT_TIMEOUT || '300000'), // 5 minutes
    idle_in_transaction_session_timeout: parseInt(process.env.DB_IDLE_TIMEOUT || '60000'), // 1 minute
    
    // Performance tuning for batch operations
    tcp_keepalives_idle: '600',
    tcp_keepalives_interval: '30',
    tcp_keepalives_count: '3',
    
    // Memory and caching optimizations
    work_mem: process.env.DB_WORK_MEM || '128MB',
    shared_buffers: process.env.DB_SHARED_BUFFERS || '4GB',
    effective_cache_size: process.env.DB_CACHE_SIZE || '12GB',
    
    // WAL and checkpointing for high-volume writes
    wal_buffers: process.env.DB_WAL_BUFFERS || '64MB',
    checkpoint_completion_target: '0.9',
    checkpoint_timeout: '15min',
    max_wal_size: '4GB',
    min_wal_size: '1GB',
    
    // Logging for monitoring
    log_min_duration_statement: process.env.DB_LOG_SLOW_QUERIES || '5000', // Log queries > 5s
    log_checkpoints: 'on',
    log_connections: process.env.NODE_ENV === 'development' ? 'on' : 'off',
    log_disconnections: process.env.NODE_ENV === 'development' ? 'on' : 'off'
  },
  
  // Connection timeout and retry configuration
  connectTimeoutMS: parseInt(process.env.DB_CONNECT_TIMEOUT || '30000'),
  
  entities: [
    UKCourtDecision,
    UKJudge,
    UKCourtInfo
  ],
  migrations: ['src/database/migrations/*.ts'],
  subscribers: ['src/database/subscribers/*.ts'],
  
  // Cache configuration for improved read performance
  cache: {
    type: 'redis',
    options: {
      host: process.env.REDIS_HOST || 'localhost',
      port: parseInt(process.env.REDIS_PORT || '6379'),
      password: process.env.REDIS_PASSWORD,
      db: parseInt(process.env.REDIS_CACHE_DB || '1'),
      ttl: parseInt(process.env.DB_CACHE_TTL || '3600'), // 1 hour
    },
    duration: parseInt(process.env.DB_CACHE_DURATION || '30000'), // 30 seconds
  },
});

// Enhanced database initialization with health monitoring
export async function initDatabase(): Promise<void> {
  try {
    await AppDataSource.initialize();
    console.log('✓ Database connected successfully');
    
    // Optimize database settings for batch processing
    await optimizeDatabaseSettings();
    
    // Insert default court data if tables are empty
    await seedDefaultData();
    
    // Start connection monitoring
    startConnectionMonitoring();
    
    console.log('✓ Database initialization complete');
    
  } catch (error) {
    console.error('✗ Database connection failed:', error);
    throw error;
  }
}

// Optimize PostgreSQL settings for high-volume batch processing
async function optimizeDatabaseSettings(): Promise<void> {
  try {
    const runner = AppDataSource.createQueryRunner();
    
    // Set session-level optimizations for batch operations
    await runner.query(`
      SET session_replication_role = replica;  -- Disable triggers temporarily if needed
      SET synchronous_commit = off;            -- Async commit for better throughput
      SET checkpoint_completion_target = 0.9;  -- Spread checkpoints
    `);
    
    console.log('✓ Database optimizations applied');
    
  } catch (error) {
    console.warn('⚠ Database optimization settings could not be applied:', error instanceof Error ? error.message : String(error));
    // Non-critical, continue initialization
  }
}

// Connection pool monitoring and health checking
export function startConnectionMonitoring(): void {
  const monitorInterval = setInterval(async () => {
    try {
      const manager = AppDataSource.manager;
      
      // Get connection pool statistics
      const poolStats = await getConnectionPoolStats();
      
      // Log warnings if pool utilization is high
      if (poolStats.utilizationPercent > 80) {
        console.warn(`⚠ High connection pool utilization: ${poolStats.utilizationPercent}%`);
      }
      
      // Check for long-running queries
      const longQueries = await getLongRunningQueries();
      if (longQueries.length > 0) {
        console.warn(`⚠ ${longQueries.length} long-running queries detected`);
      }
      
    } catch (error) {
      console.error('Connection monitoring error:', error);
    }
  }, 30000); // Check every 30 seconds
  
  // Clean up monitoring on process exit
  process.on('SIGTERM', () => {
    clearInterval(monitorInterval);
  });
}

export async function getConnectionPoolStats(): Promise<{
  activeConnections: number;
  idleConnections: number;
  totalConnections: number;
  utilizationPercent: number;
  waitingClients: number;
}> {
  try {
    const result = await AppDataSource.query(`
      SELECT 
        count(*) FILTER (WHERE state = 'active') as active_connections,
        count(*) FILTER (WHERE state = 'idle') as idle_connections,
        count(*) as total_connections
      FROM pg_stat_activity 
      WHERE datname = current_database() 
      AND application_name = 'lexnovus_batch_processor'
    `);
    
    const stats = result[0] || { active_connections: 0, idle_connections: 0, total_connections: 0 };
    const maxConnections = parseInt(process.env.DB_POOL_MAX || '200');
    
    return {
      activeConnections: parseInt(stats.active_connections),
      idleConnections: parseInt(stats.idle_connections),
      totalConnections: parseInt(stats.total_connections),
      utilizationPercent: Math.round((stats.total_connections / maxConnections) * 100),
      waitingClients: 0 // Would need additional pool monitoring for this
    };
  } catch (error) {
    console.error('Error getting pool stats:', error);
    return {
      activeConnections: 0,
      idleConnections: 0,
      totalConnections: 0,
      utilizationPercent: 0,
      waitingClients: 0
    };
  }
}

export async function getLongRunningQueries(thresholdMinutes: number = 5): Promise<any[]> {
  try {
    return await AppDataSource.query(`
      SELECT 
        pid,
        now() - pg_stat_activity.query_start AS duration,
        query,
        state
      FROM pg_stat_activity 
      WHERE 
        (now() - pg_stat_activity.query_start) > interval '${thresholdMinutes} minutes'
        AND state = 'active'
        AND datname = current_database()
      ORDER BY duration DESC
    `);
  } catch (error) {
    console.error('Error checking long-running queries:', error);
    return [];
  }
}

// Graceful database shutdown with connection cleanup
export async function shutdownDatabase(): Promise<void> {
  try {
    console.log('🔄 Shutting down database connections...');
    
    // Wait for active operations to complete
    const maxWaitTime = 30000; // 30 seconds
    const startTime = Date.now();
    
    while (Date.now() - startTime < maxWaitTime) {
      const stats = await getConnectionPoolStats();
      if (stats.activeConnections === 0) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    
    await AppDataSource.destroy();
    console.log('✓ Database connections closed successfully');
    
  } catch (error) {
    console.error('✗ Error during database shutdown:', error);
    throw error;
  }
}

// Database health check for monitoring systems
export async function performDatabaseHealthCheck(): Promise<{
  status: 'healthy' | 'degraded' | 'unhealthy';
  connectionPool: object;
  performance: object;
  issues: string[];
}> {
  const issues: string[] = [];
  let status: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';
  
  try {
    // Test basic connectivity
    const startTime = Date.now();
    await AppDataSource.query('SELECT 1');
    const responseTime = Date.now() - startTime;
    
    // Check connection pool
    const poolStats = await getConnectionPoolStats();
    
    // Check for performance issues
    const longQueries = await getLongRunningQueries(2); // 2+ minute queries
    
    // Analyze health status
    if (responseTime > 5000) {
      issues.push('High database response time');
      status = 'degraded';
    }
    
    if (poolStats.utilizationPercent > 90) {
      issues.push('Connection pool near capacity');
      status = 'degraded';
    }
    
    if (longQueries.length > 5) {
      issues.push('Multiple long-running queries detected');
      status = 'degraded';
    }
    
    if (issues.length > 3 || responseTime > 15000) {
      status = 'unhealthy';
    }
    
    return {
      status,
      connectionPool: poolStats,
      performance: {
        responseTime,
        longRunningQueries: longQueries.length
      },
      issues
    };
    
  } catch (error) {
    return {
      status: 'unhealthy',
      connectionPool: {},
      performance: {},
      issues: [`Database connectivity error: ${error instanceof Error ? error.message : String(error)}`]
    };
  }
}

// Seed default court information
async function seedDefaultData() {
  const courtRepo = AppDataSource.getRepository(UKCourtInfo);
  
  const courtCount = await courtRepo.count();
  if (courtCount > 0) return; // Already seeded

  const defaultCourts = [
    {
      code: 'UKSC',
      fullName: 'Supreme Court',
      level: 1,
      jurisdiction: 'Final Appeal',
      citationFormat: {
        pattern: '[YYYY] UKSC N',
        example: '[2024] UKSC 1'
      },
      active: true
    },
    {
      code: 'EWCA_CIV',
      fullName: 'Court of Appeal (Civil Division)',
      level: 2,
      jurisdiction: 'Civil',
      citationFormat: {
        pattern: '[YYYY] EWCA Civ N',
        example: '[2024] EWCA Civ 123'
      },
      active: true
    },
    {
      code: 'EWCA_CRIM',
      fullName: 'Court of Appeal (Criminal Division)',
      level: 2,
      jurisdiction: 'Criminal',
      citationFormat: {
        pattern: '[YYYY] EWCA Crim N',
        example: '[2024] EWCA Crim 456'
      },
      active: true
    },
    {
      code: 'EWHC_KB',
      fullName: 'High Court (King\'s Bench Division)',
      level: 3,
      jurisdiction: 'Civil/Administrative',
      citationFormat: {
        pattern: '[YYYY] EWHC N (KB)',
        example: '[2024] EWHC 789 (KB)'
      },
      active: true
    },
    {
      code: 'EWHC_CH',
      fullName: 'High Court (Chancery Division)',
      level: 3,
      jurisdiction: 'Commercial/Equity',
      citationFormat: {
        pattern: '[YYYY] EWHC N (Ch)',
        example: '[2024] EWHC 101 (Ch)'
      },
      active: true
    },
    {
      code: 'EWHC_FAM',
      fullName: 'High Court (Family Division)',
      level: 3,
      jurisdiction: 'Family',
      citationFormat: {
        pattern: '[YYYY] EWHC N (Fam)',
        example: '[2024] EWHC 202 (Fam)'
      },
      active: true
    }
  ];

  await courtRepo.save(defaultCourts);
  console.log('✓ Default court data seeded');
}