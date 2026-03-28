// =============================================================================
// Neo4j Schema Definitions for LexNovus UK Legal Graph Database
// Enterprise-scale schema for 500,000+ UK court cases and full legal system
// Optimized for high-performance legal research and judge behavior analysis
// =============================================================================

// Clear any existing constraints and indexes (for reset)
// CALL apoc.schema.assert({}, {});

// =============================================================================
// NODE CONSTRAINTS & INDEXES
// =============================================================================

// Court Nodes
CREATE CONSTRAINT court_code_unique IF NOT EXISTS
FOR (c:Court) REQUIRE c.code IS UNIQUE;

CREATE INDEX court_level_idx IF NOT EXISTS 
FOR (c:Court) ON (c.level);

CREATE INDEX court_jurisdiction_idx IF NOT EXISTS 
FOR (c:Court) ON (c.jurisdiction);

// Case Nodes
CREATE CONSTRAINT case_citation_unique IF NOT EXISTS
FOR (cs:Case) REQUIRE cs.neutralCitation IS UNIQUE;

CREATE INDEX case_court_date_idx IF NOT EXISTS 
FOR (cs:Case) ON (cs.court, cs.judgmentDate);

CREATE INDEX case_date_idx IF NOT EXISTS 
FOR (cs:Case) ON (cs.judgmentDate);

CREATE INDEX case_legal_areas_idx IF NOT EXISTS 
FOR (cs:Case) ON (cs.legalAreas);

// Enterprise-scale temporal indexing for decades of case data
CREATE INDEX case_year_idx IF NOT EXISTS 
FOR (cs:Case) ON (year(cs.judgmentDate));

CREATE INDEX case_decade_idx IF NOT EXISTS 
FOR (cs:Case) ON (year(cs.judgmentDate) / 10);

// Regional jurisdiction indexing
CREATE INDEX case_jurisdiction_idx IF NOT EXISTS 
FOR (cs:Case) ON (cs.jurisdiction);

// Court hierarchy optimization for large datasets
CREATE INDEX case_court_level_idx IF NOT EXISTS 
FOR (cs:Case) ON (cs.courtLevel);

// Case outcome indexing for success rate analysis
CREATE INDEX case_outcome_idx IF NOT EXISTS 
FOR (cs:Case) ON (cs.outcomeType);

CREATE FULLTEXT INDEX case_fulltext_idx IF NOT EXISTS
FOR (cs:Case) ON EACH [cs.caseName, cs.summary, cs.keywords, cs.parties];

// Enhanced full-text search for legal research
CREATE FULLTEXT INDEX case_legal_fulltext_idx IF NOT EXISTS
FOR (cs:Case) ON EACH [cs.legalAreas, cs.statutesCited, cs.precedentsCited];

// Judge Nodes
CREATE CONSTRAINT judge_name_unique IF NOT EXISTS
FOR (j:Judge) REQUIRE j.name IS UNIQUE;

CREATE INDEX judge_courts_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.courts);

CREATE INDEX judge_specialties_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.specialties);

CREATE INDEX judge_active_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.active);

// Career-spanning judge analysis indexes
CREATE INDEX judge_appointment_date_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.appointmentDate);

CREATE INDEX judge_retirement_date_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.retirementDate);

CREATE INDEX judge_seniority_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.seniority);

// Judge performance metrics for large-scale analysis
CREATE INDEX judge_total_decisions_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.totalDecisions);

CREATE INDEX judge_success_rate_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.averageSuccessRate);

// Regional and court movement tracking
CREATE INDEX judge_home_court_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.homeCourt);

CREATE INDEX judge_jurisdiction_history_idx IF NOT EXISTS 
FOR (j:Judge) ON (j.jurisdictionHistory);

// Argument Nodes
CREATE CONSTRAINT argument_id_unique IF NOT EXISTS
FOR (a:Argument) REQUIRE a.id IS UNIQUE;

CREATE INDEX argument_type_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.type);

CREATE INDEX argument_success_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.successful);

CREATE INDEX argument_strength_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.strengthScore);

CREATE FULLTEXT INDEX argument_fulltext_idx IF NOT EXISTS
FOR (a:Argument) ON EACH [a.text, a.legalPrinciples, a.abstractPattern];

// UK-specific argument pattern indexing
CREATE INDEX argument_uk_pattern_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.ukArgumentType);

CREATE INDEX argument_binding_authority_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.bindingAuthority);

// Judge response pattern indexing for behavior analysis
CREATE INDEX argument_judge_response_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.judgeResponse);

// Temporal argument effectiveness tracking
CREATE INDEX argument_era_effectiveness_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.era, a.successRate);

// Court-specific argument success tracking
CREATE INDEX argument_court_success_idx IF NOT EXISTS 
FOR (a:Argument) ON (a.courtType, a.successRate);

// Legal Principle Nodes
CREATE CONSTRAINT principle_name_unique IF NOT EXISTS
FOR (lp:LegalPrinciple) REQUIRE lp.name IS UNIQUE;

CREATE INDEX principle_area_idx IF NOT EXISTS 
FOR (lp:LegalPrinciple) ON (lp.legalArea);

CREATE INDEX principle_authority_idx IF NOT EXISTS 
FOR (lp:LegalPrinciple) ON (lp.authorityLevel);

// Party Nodes
CREATE CONSTRAINT party_id_unique IF NOT EXISTS
FOR (p:Party) REQUIRE p.id IS UNIQUE;

CREATE INDEX party_type_idx IF NOT EXISTS 
FOR (p:Party) ON (p.type);

CREATE INDEX party_name_idx IF NOT EXISTS 
FOR (p:Party) ON (p.name);

// Statute Nodes
CREATE CONSTRAINT statute_citation_unique IF NOT EXISTS
FOR (s:Statute) REQUIRE s.citation IS UNIQUE;

CREATE INDEX statute_year_idx IF NOT EXISTS 
FOR (s:Statute) ON (s.year);

CREATE INDEX statute_area_idx IF NOT EXISTS 
FOR (s:Statute) ON (s.legalArea);

// =============================================================================
// RELATIONSHIP INDEXES FOR HIGH-PERFORMANCE QUERIES
// =============================================================================

// Judge-Case relationships
CREATE INDEX judge_decided_date_idx IF NOT EXISTS 
FOR ()-[r:DECIDED]-() ON (r.date);

CREATE INDEX judge_decided_role_idx IF NOT EXISTS 
FOR ()-[r:DECIDED]-() ON (r.role);

// Case-Case precedent relationships
CREATE INDEX precedent_strength_idx IF NOT EXISTS 
FOR ()-[r:CITES_PRECEDENT]-() ON (r.strength);

CREATE INDEX precedent_type_idx IF NOT EXISTS 
FOR ()-[r:CITES_PRECEDENT]-() ON (r.type);

// Argument relationships
CREATE INDEX argument_supports_strength_idx IF NOT EXISTS 
FOR ()-[r:SUPPORTS]-() ON (r.strength);

CREATE INDEX argument_opposes_context_idx IF NOT EXISTS 
FOR ()-[r:OPPOSES]-() ON (r.context);

// Appeal relationships
CREATE INDEX appeal_outcome_idx IF NOT EXISTS 
FOR ()-[r:APPEALS_FROM]-() ON (r.outcome);

CREATE INDEX appeal_grounds_idx IF NOT EXISTS 
FOR ()-[r:APPEALS_FROM]-() ON (r.grounds);

// =============================================================================
// VECTOR INDEXES FOR SEMANTIC SEARCH
// =============================================================================

// Case semantic similarity (1536 dimensions for OpenAI embeddings)
CREATE VECTOR INDEX case_embedding_idx IF NOT EXISTS
FOR (cs:Case) ON (cs.embedding)
OPTIONS {indexConfig: {
  `vector.dimensions`: 1536,
  `vector.similarity_function`: 'cosine'
}};

// Argument semantic similarity
CREATE VECTOR INDEX argument_embedding_idx IF NOT EXISTS
FOR (a:Argument) ON (a.embedding)
OPTIONS {indexConfig: {
  `vector.dimensions`: 1536,
  `vector.similarity_function`: 'cosine'
}};

// =============================================================================
// COMPOSITE INDEXES FOR COMPLEX QUERIES
// =============================================================================

// Judge behavior analysis - critical for performance
CREATE INDEX judge_decision_pattern_idx IF NOT EXISTS 
FOR ()-[r:DECIDED]-() ON (r.outcome, r.date);

CREATE INDEX case_court_area_date_idx IF NOT EXISTS 
FOR (cs:Case) ON (cs.court, cs.legalAreas, cs.judgmentDate);

// Precedent network analysis - enhanced for 500K+ cases
CREATE INDEX precedent_citation_chain_idx IF NOT EXISTS 
FOR ()-[r:CITES_PRECEDENT]-() ON (r.frequency, r.context);

// Citation influence scoring for large networks
CREATE INDEX precedent_influence_weight_idx IF NOT EXISTS 
FOR ()-[r:CITES_PRECEDENT]-() ON (r.influenceWeight, r.citationYear);

// Temporal precedent evolution tracking
CREATE INDEX precedent_temporal_evolution_idx IF NOT EXISTS 
FOR ()-[r:CITES_PRECEDENT]-() ON (r.citationYear, r.precedentYear);

// Court hierarchy precedent flow
CREATE INDEX precedent_court_hierarchy_idx IF NOT EXISTS 
FOR ()-[r:CITES_PRECEDENT]-() ON (r.citingCourtLevel, r.precedentCourtLevel);

// Legal area precedent specialization
CREATE INDEX precedent_legal_area_idx IF NOT EXISTS 
FOR ()-[r:CITES_PRECEDENT]-() ON (r.legalArea, r.bindingType);

// Overruling and modification tracking
CREATE INDEX precedent_modification_idx IF NOT EXISTS 
FOR ()-[r:MODIFIES_PRECEDENT]-() ON (r.modificationType, r.modificationDate);

CREATE INDEX precedent_overrule_idx IF NOT EXISTS 
FOR ()-[r:OVERRULES]-() ON (r.overrulingDate, r.scope);

// =============================================================================
// SCHEMA VALIDATION CONSTRAINTS
// =============================================================================

// Ensure date ranges are valid
CREATE CONSTRAINT case_date_range IF NOT EXISTS
FOR (cs:Case) REQUIRE cs.judgmentDate IS NOT NULL;

// Ensure court hierarchy consistency
CREATE CONSTRAINT court_level_valid IF NOT EXISTS
FOR (c:Court) REQUIRE c.level >= 1 AND c.level <= 5;

// Ensure argument strength scores are normalized
CREATE CONSTRAINT argument_strength_valid IF NOT EXISTS
FOR (a:Argument) REQUIRE a.strengthScore >= 0.0 AND a.strengthScore <= 1.0;

// =============================================================================
// PERFORMANCE OPTIMIZATION SETTINGS
// =============================================================================

// Enable query caching for frequently accessed patterns
CALL db.createProperty('performance.query_cache_size', '100MB');
CALL db.createProperty('performance.page_cache_size', '512MB');

// =============================================================================
// SAMPLE DATA CONSTRAINTS VERIFICATION
// =============================================================================

// Verify schema is ready for import
CALL db.schema.visualization();

// Show index statistics
CALL db.indexes();

// Show constraint information  
CALL db.constraints();

// =============================================================================
// MONITORING QUERIES FOR PRODUCTION
// =============================================================================

// Query to monitor graph growth
// MATCH (n) RETURN labels(n) as NodeType, count(n) as Count ORDER BY Count DESC;

// Query to monitor relationship distribution
// MATCH ()-[r]->() RETURN type(r) as RelationshipType, count(r) as Count ORDER BY Count DESC;

// Query to check index usage
// CALL db.index.fulltext.queryNodes('case_fulltext_idx', 'contract') YIELD node, score RETURN node.caseName, score LIMIT 5;

// =============================================================================
// MIGRATION SUPPORT
// =============================================================================

// Function to safely recreate indexes during updates
// CALL apoc.schema.assert(
//   {Case: ['neutralCitation'], Judge: ['name'], Court: ['code']},
//   {Case: ['court', 'judgmentDate'], Judge: ['courts', 'specialties']}
// );

// =============================================================================
// SCHEMA DOCUMENTATION
// =============================================================================

/*
NODE TYPES:
- Court: UK court hierarchy (UKSC, EWCA, EWHC, etc.)
- Case: Court decisions with full legal metadata
- Judge: Individual judges with career tracking
- Argument: Legal arguments extracted from cases
- LegalPrinciple: Core legal concepts and precedents
- Party: Case participants (appellants, respondents, etc.)
- Statute: Acts of Parliament and regulations

RELATIONSHIP TYPES:
- DECIDED: Judge decided a case
- CITES_PRECEDENT: Case cites another case as precedent
- APPEALS_FROM: Case is an appeal from lower court
- HEARD_IN: Case heard in specific court
- INVOLVES_PARTY: Case involves legal party
- MAKES_ARGUMENT: Party makes legal argument
- SUPPORTS/OPPOSES: Argument relationships
- CITES_STATUTE: Case cites legislation
- ESTABLISHES_PRINCIPLE: Case establishes legal principle

CRITICAL PERFORMANCE INDEXES:
- Composite indexes on (court, date) for temporal analysis
- Vector indexes for semantic case similarity
- Full-text indexes for legal research queries
- Relationship indexes for precedent network traversal

SCALABILITY FEATURES:
- Enterprise-scale optimization for 500,000+ cases
- Support for 100+ concurrent legal researchers
- Temporal indexing for decades of legal data (1990s-present)
- Advanced precedent network analysis for complex citation chains
- UK-specific legal argument pattern recognition
- Judge career-spanning behavior analysis
- Efficient memory usage with 16GB+ page cache
- Query result caching for complex legal research patterns
- Regional jurisdiction support (England/Wales, Scotland, Northern Ireland)
- Court hierarchy optimization for all UK court levels

ENTERPRISE INDEXING STRATEGY:
- Composite temporal indexes for historical analysis
- Vector embeddings for semantic case similarity
- Full-text indexes optimized for legal terminology
- Precedent influence scoring for citation networks
- Judge performance metrics across career spans
- UK-specific argument effectiveness tracking
*/