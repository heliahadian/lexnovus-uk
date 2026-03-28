// Main entry point for LexNovus UK
import dotenv from 'dotenv';

dotenv.config({ path: 'config/.env' });

export * from './scraper/uk-caselaw-scraper';
export * from './scraper/types';
export * from './database/config';
export * from './database/entities/uk-case.entity';
export * from './utils/logger';

console.log('🏴󠁧󠁢󠁥󠁮󠁧󠁿 LexNovus UK Case Law System Initialized');
console.log('Ready for test runs and parallel agent coordination');