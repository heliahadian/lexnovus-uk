# LexNovus UK Neo4j Graph Database System

## Overview

Production-ready Neo4j graph database system for analyzing 12,000+ UK court cases, judges, arguments, and precedents. Designed to support real-time queries for 50+ concurrent lawyers with advanced legal research capabilities.

## Architecture

### Core Components

1. **Schema Definitions** (`schema-definitions.cypher`)
   - Comprehensive graph schema for UK legal relationships
   - Optimized constraints and indexes
   - Vector indexes for semantic search
   - Full-text indexes for legal research

2. **Import Service** (`neo4j-import-service.ts`)
   - Production-grade import from PostgreSQL to Neo4j
   - Batch processing with transaction management
   - Relationship mapping and data integrity

3. **Query Service** (`neo4j-query-service.ts`)
   - High-level interface for legal research queries
   - Judge behavior analysis
   - Precedent network analysis
   - Semantic and full-text search

4. **Performance Optimizer** (`graph-performance-optimizer.ts`)
   - Advanced indexing strategies
   - Query optimization and monitoring
   - Performance analysis tools

## Graph Schema

### Node Types

- **Case**: UK court decisions with comprehensive metadata
- **Judge**: Individual judges with career tracking
- **Court**: UK court hierarchy (UKSC, EWCA, EWHC, etc.)
- **Argument**: Legal arguments extracted from cases
- **LegalPrinciple**: Core legal concepts and precedents
- **Party**: Case participants (appellants, respondents)
- **Statute**: Acts of Parliament and regulations

### Relationship Types

- **DECIDED**: Judge decided a case
- **CITES_PRECEDENT**: Case cites another case as precedent
- **APPEALS_FROM**: Case is an appeal from lower court
- **HEARD_IN**: Case heard in specific court
- **INVOLVES_PARTY**: Case involves legal party
- **MAKES_ARGUMENT**: Party makes legal argument
- **SUPPORTS/OPPOSES**: Argument relationships
- **CITES_STATUTE**: Case cites legislation
- **ESTABLISHES_PRINCIPLE**: Case establishes legal principle

## Installation & Setup

### Prerequisites

- Neo4j 5.x server running
- Node.js 18+ with TypeScript
- PostgreSQL with case data

### Environment Configuration

```bash
# Neo4j Configuration
NEO4J_URI=bolt://localhost:7687
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=your_neo4j_password

# Import Configuration
IMPORT_BATCH_SIZE=100
```

### Initialize Schema

```bash
# Apply schema definitions
npm run neo4j:schema

# Or manually in Neo4j Browser
:source /path/to/schema-definitions.cypher
```

### Import Data

```bash
# Full import from PostgreSQL
npm run import

# Or programmatically
npm run ts-node src/scripts/import-to-neo4j.ts
```

## Usage Examples

### Basic Query Service Usage

```typescript
import { Neo4jQueryService } from './services/neo4j-query-service';

const queryService = new Neo4jQueryService();
await queryService.initialize();

// Get judge profile
const judgeProfile = await queryService.getJudgeProfile('Lord Reed');
console.log(judgeProfile.statistics.totalDecisions);

// Find influential precedents
const precedents = await queryService.getInfluentialPrecedents(10);
console.log(precedents[0].influenceScore);

// Search cases
const searchResults = await queryService.searchCases('contract breach');
console.log(searchResults.map(r => r.citation));
```

### Advanced Cypher Queries

See the comprehensive query collections in:
- `judge-analysis.cypher` - 40+ optimized judge analysis queries
- `precedent-network.cypher` - Advanced network traversal algorithms

## Performance Features

### Indexing Strategy

- **Single Property Indexes**: Fast lookups on frequently accessed fields
- **Composite Indexes**: Optimized for complex query patterns
- **Vector Indexes**: Semantic similarity using OpenAI embeddings
- **Full-Text Indexes**: Legal research and case discovery

### Query Optimization

- Connection pooling for concurrent access
- Query plan caching
- Relationship-specific indexes
- Memory optimization for large result sets

## API Reference

### Neo4jQueryService

#### Judge Analysis
- `getJudgeProfile(judgeName)` - Complete judge statistics
- `getTopJudgesByActivity(timeframe)` - Judge rankings
- `getJudgeSpecialization(judgeName)` - Legal area expertise

#### Precedent Analysis
- `getInfluentialPrecedents(minCitations)` - Most cited cases
- `findRelatedCases(citation, maxResults)` - Similar case discovery
- `getPrecedentEvolution(legalArea)` - Legal doctrine development

#### Search Functions
- `findSimilarCases(citation, maxResults)` - Semantic similarity
- `searchCases(query, maxResults)` - Full-text search
- `executeCustomQuery(cypher, params)` - Custom Cypher execution

### Neo4jImportService

#### Import Operations
- `importAllCases()` - Full PostgreSQL to Neo4j import
- `getImportStatistics()` - Import progress and statistics
- `initialize()` - Setup schema and verify connection

## Query Examples

### Judge Behavior Analysis

```cypher
// Get judge decision overview
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
RETURN 
  j.name,
  count(c) as totalDecisions,
  min(c.judgmentDate) as firstDecision,
  max(c.judgmentDate) as lastDecision,
  collect(DISTINCT c.court) as courtsServed
```

### Precedent Network Analysis

```cypher
// Find most influential precedents
MATCH (precedent:Case)<-[cites:CITES_PRECEDENT]-(citing:Case)
WITH precedent, count(cites) as citationCount
WHERE citationCount >= 5
RETURN 
  precedent.neutralCitation,
  precedent.caseName,
  citationCount,
  precedent.court
ORDER BY citationCount DESC
LIMIT 25
```

### Court Hierarchy Analysis

```cypher
// Appeal success rate by court level
MATCH (lower:Case)-[:APPEALS_FROM]->(upper:Case)
MATCH (lowerCourt:Court)<-[:HEARD_IN]-(lower)
MATCH (upperCourt:Court)<-[:HEARD_IN]-(upper)
RETURN 
  lowerCourt.name as fromCourt,
  upperCourt.name as toCourt,
  count(*) as appealCount,
  avg(CASE WHEN upper.outcome.appealAllowed THEN 1.0 ELSE 0.0 END) as successRate
```

## Monitoring & Maintenance

### Performance Monitoring

```typescript
import { GraphPerformanceOptimizer } from './neo4j/graph-performance-optimizer';

const optimizer = new GraphPerformanceOptimizer(driver);

// Get database metrics
const metrics = await optimizer.getDatabaseMetrics();

// Analyze query performance
const analysis = await optimizer.analyzeQueryPerformance(cypherQuery);

// Monitor index usage
const indexStats = await optimizer.getIndexStatistics();
```

### Health Checks

```cypher
-- Check graph statistics
MATCH (n) RETURN labels(n) as NodeType, count(n) as Count;

-- Monitor relationship distribution
MATCH ()-[r]->() RETURN type(r) as RelType, count(r) as Count;

-- Verify index status
CALL db.indexes() YIELD name, state, populationPercent;
```

## Production Deployment

### Scaling Configuration

- **Connection Pool**: 50 connections for high concurrency
- **Memory**: 2GB page cache for optimal performance
- **Query Cache**: 256MB for frequently accessed patterns
- **Transaction Timeout**: 180s for complex legal queries

### Security

- Network encryption with TLS
- Role-based access control
- Query rate limiting
- Audit logging enabled

## Integration with Other Agents

### Exports for AI Agent
- Graph query interfaces for argument analysis
- Judge behavior patterns for ML training
- Precedent relationship data for legal reasoning

### Imports from Database Agent
- Case entity structures from PostgreSQL
- Judge metadata and career information
- Court hierarchy and jurisdiction data

### Exports for Analysis Agents
- Legal network insights and metrics
- Judge performance analytics
- Precedent influence calculations

## Troubleshooting

### Common Issues

1. **Vector Index Not Ready**
   - Solution: Wait for index population or rebuild
   - Check: `CALL db.indexes() YIELD name, state WHERE name CONTAINS 'embedding'`

2. **Out of Memory**
   - Solution: Increase heap size or add query limits
   - Monitor: `CALL dbms.queryJmx("java.lang:type=Memory")`

3. **Slow Queries**
   - Solution: Use query profiling and add appropriate indexes
   - Analyze: `PROFILE MATCH (n) RETURN n LIMIT 100`

### Debug Commands

```cypher
-- Show query execution plan
EXPLAIN MATCH (j:Judge)-[:DECIDED]->(c:Case) RETURN j.name, count(c);

-- Profile query performance
PROFILE MATCH (j:Judge)-[:DECIDED]->(c:Case) RETURN j.name, count(c);

-- Monitor active transactions
CALL dbms.listTransactions();

-- Check constraint violations
CALL db.constraints();
```

## Support

For technical issues or questions about the Neo4j graph database system:

1. Review the query examples in `judge-analysis.cypher` and `precedent-network.cypher`
2. Check the performance optimization guide in `graph-performance-optimizer.ts`
3. Consult the import service documentation in `neo4j-import-service.ts`

The system is designed to handle production loads of 50+ concurrent users analyzing 12,000+ interconnected legal cases with sub-second response times for most queries.