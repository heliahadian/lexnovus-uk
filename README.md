# LexNovus UK - UK Case Law Integration

This project extends the LexNovus legal research platform to support UK case law from The National Archives.

## Overview

- **Data Source**: UK National Archives Case Law (https://caselaw.nationalarchives.gov.uk/)
- **Goal**: Replicate Dutch Rechtspraak functionality for UK courts
- **Features**: 
  - Scrape UK court rulings
  - Extract arguments using AI
  - Track judge behavior patterns
  - Predict case outcomes

## Project Structure

```
lexnovus-uk/
├── src/
│   ├── scraper/          # UK case law web scraper
│   ├── database/         # PostgreSQL schemas and entities
│   ├── services/         # API clients and business logic
│   ├── extraction/       # AI-powered argument extraction
│   ├── analysis/         # Judge behavior analysis
│   └── scripts/          # Import and utility scripts
├── config/               # Environment and configuration
├── docs/                 # Documentation and specifications
└── tests/                # Test suites
```

## Quick Start

1. Install dependencies: `npm install`
2. Set up environment: `cp config/.env.example config/.env`
3. Run scraper: `npm run scrape`
4. Import to database: `npm run import`

## UK Court System

- **Supreme Court** (UKSC) - Highest authority
- **Court of Appeal** - Civil (EWCA Civ) and Criminal (EWCA Crim)
- **High Court** - King's Bench (EWHC KB), Chancery (EWHC Ch), Family (EWHC Fam)
- **Lower Courts** - Crown, County, Magistrates

## Citation Format

UK uses Neutral Citation: `[YEAR] COURT NUMBER`
- `[2024] UKSC 1` (Supreme Court)
- `[2024] EWCA Civ 123` (Court of Appeal Civil)
- `[2024] EWHC 456 (KB)` (High Court King's Bench)