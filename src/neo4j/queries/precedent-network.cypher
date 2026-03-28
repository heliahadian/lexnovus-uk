// =============================================================================
// Precedent Network Analysis Queries for LexNovus UK
// Advanced graph traversal for analyzing UK legal precedent relationships
// Optimized for complex network analysis across 12,000+ interconnected cases
// =============================================================================

// =============================================================================
// 1. PRECEDENT DISCOVERY & CITATION ANALYSIS
// =============================================================================

// Find Most Influential Precedents - Cases cited by many others
// Performance: Uses index on CITES_PRECEDENT relationships
MATCH (precedent:Case)<-[cites:CITES_PRECEDENT]-(citing:Case)
WITH precedent, count(cites) as citationCount,
     collect(DISTINCT citing.court) as citingCourts,
     collect(DISTINCT citing.legalAreas[0]) as legalAreas,
     min(citing.judgmentDate) as firstCitation,
     max(citing.judgmentDate) as lastCitation
WHERE citationCount >= 5 // Minimum threshold for influence
RETURN 
  precedent.neutralCitation,
  precedent.caseName,
  precedent.judgmentDate,
  precedent.court,
  precedent.legalAreas[0] as primaryArea,
  citationCount,
  size(citingCourts) as courtDiversity,
  citingCourts,
  size(legalAreas) as areaInfluence,
  legalAreas,
  duration.between(precedent.judgmentDate, lastCitation).years as precedentLifespan,
  
  // Calculate influence score based on multiple factors
  round((citationCount * 0.4 + 
         size(citingCourts) * 0.3 + 
         size(legalAreas) * 0.2 + 
         duration.between(precedent.judgmentDate, lastCitation).years * 0.1), 2) as influenceScore
ORDER BY influenceScore DESC
LIMIT 25;

// Citation Network Depth Analysis - How deep citation chains go
// Identifies foundational cases through multi-level citation chains
MATCH path = (leaf:Case)-[:CITES_PRECEDENT*1..5]->(root:Case)
WHERE NOT EXISTS { (root)-[:CITES_PRECEDENT]->(:Case) } // Root has no citations
WITH root, leaf, length(path) as depth, path
RETURN 
  root.neutralCitation as foundationalCase,
  root.caseName as foundationalName,
  root.judgmentDate as foundationalDate,
  root.court as foundationalCourt,
  
  count(DISTINCT leaf) as reachableCases,
  max(depth) as maxDepth,
  avg(depth) as avgCitationDepth,
  count(path) as totalPaths,
  
  // Calculate authority score
  round(count(DISTINCT leaf) / toFloat(max(depth)), 2) as authorityScore
ORDER BY authorityScore DESC
LIMIT 15;

// Precedent Evolution Patterns - How legal principles develop over time
// Tracks evolution of legal thinking through citation patterns
MATCH (earlier:Case)<-[:CITES_PRECEDENT]-(later:Case)
WHERE duration.between(earlier.judgmentDate, later.judgmentDate).years >= 1
WITH earlier, later,
     duration.between(earlier.judgmentDate, later.judgmentDate).years as yearGap
WITH yearGap,
     count(*) as citationCount,
     avg(yearGap) as avgCitationDelay,
     collect(DISTINCT earlier.legalAreas[0]) as evolvedAreas
RETURN 
  yearGap,
  citationCount,
  round(avgCitationDelay, 1) as avgDelay,
  evolvedAreas[0..5] as topEvolvedAreas,
  round(citationCount * 100.0 / sum(citationCount) OVER (), 2) as distributionPercentage
ORDER BY yearGap;

// =============================================================================
// 2. LEGAL AREA PRECEDENT NETWORKS
// =============================================================================

// Contract Law Precedent Network
// Specialized analysis for contract law precedent relationships
MATCH (c:Case)
WHERE 'contract' IN [area IN c.legalAreas | toLower(area)]
OPTIONAL MATCH (c)-[cites:CITES_PRECEDENT]->(precedent:Case)
WHERE 'contract' IN [area IN precedent.legalAreas | toLower(area)]
WITH c, precedent, cites,
     size([area IN c.legalAreas WHERE toLower(area) CONTAINS 'contract']) as contractRelevance
RETURN 
  c.neutralCitation as case,
  c.caseName as caseName,
  c.judgmentDate,
  c.court,
  
  count(precedent) as contractPrecedentsCited,
  collect(precedent.neutralCitation)[0..5] as keyPrecedents,
  
  // Analyze precedent strength in contract context
  avg(cites.strength) as avgPrecedentStrength,
  contractRelevance,
  
  // Network centrality in contract law
  apoc.node.degree(c, 'CITES_PRECEDENT>') as outgoingCitations,
  apoc.node.degree(c, '<CITES_PRECEDENT') as incomingCitations
ORDER BY contractRelevance DESC, incomingCitations DESC
LIMIT 20;

// Criminal Law Precedent Authority Analysis
MATCH (c:Case)
WHERE 'criminal' IN [area IN c.legalAreas | toLower(area)]
OPTIONAL MATCH (citing:Case)-[cites:CITES_PRECEDENT]->(c)
WHERE 'criminal' IN [area IN citing.legalAreas | toLower(area)]
WITH c, count(citing) as criminalCitations,
     collect(DISTINCT citing.court) as citingCourts,
     avg(cites.strength) as avgCitationStrength
WHERE criminalCitations > 0
RETURN 
  c.neutralCitation,
  c.caseName,
  c.court,
  c.judgmentDate,
  criminalCitations,
  size(citingCourts) as courtDiversity,
  round(avgCitationStrength, 3) as avgCitationStrength,
  citingCourts,
  
  // Criminal precedent authority score
  round(criminalCitations * 0.6 + 
        size(citingCourts) * 0.4, 2) as criminalAuthorityScore
ORDER BY criminalAuthorityScore DESC
LIMIT 15;

// =============================================================================
// 3. PRECEDENT NETWORK TRAVERSAL ALGORITHMS
// =============================================================================

// Find Related Cases using Citation Neighborhoods
// Given a case, find similar cases through citation patterns
WITH "UKSC 2023 15" as startingCase // Replace with actual citation
MATCH (start:Case {neutralCitation: startingCase})

// Find cases that cite the same precedents
MATCH (start)-[:CITES_PRECEDENT]->(sharedPrecedent:Case)<-[:CITES_PRECEDENT]-(related:Case)
WHERE related <> start
WITH start, related, count(sharedPrecedent) as sharedPrecedents

// Also find cases cited by the starting case and their neighborhoods
OPTIONAL MATCH (start)-[:CITES_PRECEDENT]->(direct:Case)
OPTIONAL MATCH (direct)<-[:CITES_PRECEDENT]-(indirect:Case)
WHERE indirect <> start AND indirect <> related

// Calculate similarity scores
WITH start, related, sharedPrecedents,
     collect(DISTINCT indirect)[0..10] as indirectlyRelated
RETURN 
  start.neutralCitation as originalCase,
  related.neutralCitation as relatedCase,
  related.caseName,
  related.judgmentDate,
  related.court,
  related.legalAreas[0] as primaryArea,
  sharedPrecedents,
  
  // Similarity calculation
  round(sharedPrecedents / 
    toFloat(apoc.node.degree(start, 'CITES_PRECEDENT>')), 3) as similarityScore,
  
  // Temporal relevance
  abs(duration.between(start.judgmentDate, related.judgmentDate).years) as yearsDifference
ORDER BY similarityScore DESC, yearsDifference ASC
LIMIT 15;

// Precedent Chain Discovery - Find citation paths between any two cases
// Useful for understanding legal reasoning pathways
WITH "UKSC 2020 5" as fromCase, "UKSC 2023 10" as toCase // Replace with actual citations
MATCH (from:Case {neutralCitation: fromCase})
MATCH (to:Case {neutralCitation: toCase})
MATCH path = shortestPath((from)-[:CITES_PRECEDENT*1..6]->(to))
WITH path, length(path) as pathLength,
     [node IN nodes(path) | node.neutralCitation] as citationChain,
     [rel IN relationships(path) | rel.strength] as strengthChain
RETURN 
  fromCase,
  toCase,
  pathLength,
  citationChain,
  round(reduce(total = 0.0, strength IN strengthChain | total + strength) / pathLength, 3) as avgPathStrength,
  
  // Extract intermediate cases for analysis
  citationChain[1..-1] as intermediateCases
LIMIT 5;

// Precedent Island Detection - Find isolated legal concepts
// Identifies cases with few or weak precedent connections
MATCH (c:Case)
OPTIONAL MATCH (c)-[out:CITES_PRECEDENT]->(precedent:Case)
OPTIONAL MATCH (citing:Case)-[in:CITES_PRECEDENT]->(c)
WITH c, count(out) as outgoingCitations, count(in) as incomingCitations,
     avg(out.strength) as avgOutStrength, avg(in.strength) as avgInStrength
WHERE (outgoingCitations + incomingCitations) <= 3 // Threshold for isolation
RETURN 
  c.neutralCitation,
  c.caseName,
  c.judgmentDate,
  c.court,
  c.legalAreas,
  outgoingCitations,
  incomingCitations,
  round(coalesce(avgOutStrength, 0.0), 3) as avgOutStrength,
  round(coalesce(avgInStrength, 0.0), 3) as avgInStrength,
  
  // Isolation score (higher = more isolated)
  round(5.0 / (outgoingCitations + incomingCitations + 1), 3) as isolationScore
ORDER BY isolationScore DESC
LIMIT 20;

// =============================================================================
// 4. COURT HIERARCHY PRECEDENT FLOW
// =============================================================================

// Precedent Flow Analysis - How precedents move between court levels
MATCH (lower:Case)-[cites:CITES_PRECEDENT]->(higher:Case)
MATCH (lowerCourt:Court)<-[:HEARD_IN]-(lower)
MATCH (higherCourt:Court)<-[:HEARD_IN]-(higher)
WITH lowerCourt, higherCourt, count(cites) as citationCount,
     avg(cites.strength) as avgStrength
WHERE citationCount >= 3
RETURN 
  lowerCourt.name + ' (Level ' + toString(lowerCourt.level) + ')' as fromCourt,
  higherCourt.name + ' (Level ' + toString(higherCourt.level) + ')' as toCourt,
  citationCount,
  round(avgStrength, 3) as avgCitationStrength,
  
  CASE 
    WHEN lowerCourt.level > higherCourt.level THEN 'Upward Citation'
    WHEN lowerCourt.level < higherCourt.level THEN 'Downward Citation'
    ELSE 'Peer Citation'
  END as citationDirection,
  
  round(citationCount / 
    toFloat(size([(:Case)-[:HEARD_IN]->(lowerCourt) | 1])), 3) as citationRate
ORDER BY citationCount DESC;

// Supreme Court Precedent Authority - UKSC influence on lower courts
MATCH (sc:Case)-[:HEARD_IN]->(uksc:Court {code: 'UKSC'})
MATCH (lower:Case)-[cites:CITES_PRECEDENT]->(sc)
MATCH (lowerCourt:Court)<-[:HEARD_IN]-(lower)
WITH sc, lowerCourt, count(cites) as citationsFromCourt,
     collect(lower.neutralCitation) as citingCases,
     avg(cites.strength) as avgStrength
WHERE citationsFromCourt >= 2
RETURN 
  sc.neutralCitation as supremeCourtCase,
  sc.caseName,
  sc.judgmentDate,
  
  lowerCourt.name as citingCourtLevel,
  lowerCourt.level,
  citationsFromCourt,
  round(avgStrength, 3) as avgCitationStrength,
  citingCases[0..3] as sampleCitingCases,
  
  // Authority penetration score
  round(citationsFromCourt / 
    toFloat(size([(:Case)-[:HEARD_IN]->(lowerCourt) | 1])), 4) as penetrationScore
ORDER BY sc.judgmentDate DESC, citationsFromCourt DESC;

// =============================================================================
// 5. PRECEDENT EVOLUTION & TRENDS
// =============================================================================

// Legal Doctrine Evolution - Track how legal principles change over time
MATCH (early:Case)-[:CITES_PRECEDENT*1..3]->(foundation:Case)
WHERE early.judgmentDate > foundation.judgmentDate
WITH foundation, 
     count(DISTINCT early) as evolutionCount,
     max(early.judgmentDate) as latestEvolution,
     collect(DISTINCT early.legalAreas[0])[0..5] as evolvedIntoAreas,
     duration.between(foundation.judgmentDate, max(early.judgmentDate)).years as doctrineLifespan
WHERE evolutionCount >= 5 AND doctrineLifespan >= 2
RETURN 
  foundation.neutralCitation as foundationalCase,
  foundation.caseName,
  foundation.judgmentDate as establishedDate,
  foundation.court,
  foundation.legalAreas[0] as originalArea,
  
  evolutionCount,
  latestEvolution,
  doctrineLifespan,
  evolvedIntoAreas,
  
  // Evolution velocity (cases per year that build on this foundation)
  round(evolutionCount / toFloat(doctrineLifespan), 2) as evolutionVelocity
ORDER BY evolutionVelocity DESC, doctrineLifespan DESC
LIMIT 20;

// Emerging Precedent Trends - Recent cases gaining citation momentum
MATCH (recent:Case)<-[cites:CITES_PRECEDENT]-(citing:Case)
WHERE recent.judgmentDate >= date() - duration('P3Y') // Last 3 years
  AND citing.judgmentDate >= recent.judgmentDate
WITH recent, count(cites) as citationCount,
     duration.between(recent.judgmentDate, max(citing.judgmentDate)).months as monthsSinceCitation
WHERE citationCount >= 3 AND monthsSinceCitation <= 24
RETURN 
  recent.neutralCitation,
  recent.caseName,
  recent.judgmentDate,
  recent.court,
  recent.legalAreas[0] as emergingArea,
  citationCount,
  monthsSinceCitation,
  
  // Momentum score (citations per month since establishment)
  round(citationCount / toFloat(monthsSinceCitation + 1), 3) as citationMomentum,
  
  CASE 
    WHEN citationMomentum > 0.5 THEN 'High Momentum'
    WHEN citationMomentum > 0.2 THEN 'Growing Influence'
    ELSE 'Emerging'
  END as trendStatus
ORDER BY citationMomentum DESC
LIMIT 15;

// =============================================================================
// 6. SEMANTIC PRECEDENT ANALYSIS
// =============================================================================

// Semantic Similarity in Precedent Networks
// Uses vector embeddings for finding conceptually similar precedents
// Note: Requires vector indexes to be created
MATCH (query:Case {neutralCitation: "UKSC 2023 5"}) // Replace with actual case
WITH query
CALL db.index.vector.queryNodes('case_embedding_idx', 10, query.embedding) 
YIELD node as similar, score
WHERE similar <> query
MATCH (query)-[:CITES_PRECEDENT]->(qPrecedent:Case)
MATCH (similar)-[:CITES_PRECEDENT]->(sPrecedent:Case)
WITH query, similar, score,
     count(DISTINCT qPrecedent) as queryPrecedents,
     count(DISTINCT sPrecedent) as similarPrecedents,
     size([p IN collect(DISTINCT qPrecedent) WHERE p IN collect(DISTINCT sPrecedent)]) as sharedPrecedents
RETURN 
  query.neutralCitation as queryCase,
  similar.neutralCitation as semanticallySimilar,
  similar.caseName,
  similar.court,
  similar.legalAreas[0] as primaryArea,
  round(score, 4) as semanticSimilarity,
  queryPrecedents,
  similarPrecedents,
  sharedPrecedents,
  
  // Combined similarity score (semantic + structural)
  round(score * 0.7 + 
        (sharedPrecedents / toFloat(queryPrecedents + similarPrecedents)) * 0.3, 4) as combinedSimilarity
ORDER BY combinedSimilarity DESC
LIMIT 10;

// =============================================================================
// 7. PRECEDENT NETWORK PERFORMANCE QUERIES
// =============================================================================

// Network Statistics and Health Metrics
MATCH (c:Case)
OPTIONAL MATCH (c)-[out:CITES_PRECEDENT]->(:Case)
OPTIONAL MATCH (:Case)-[in:CITES_PRECEDENT]->(c)
WITH count(c) as totalCases,
     count(out) as totalCitations,
     count(in) as totalReferences,
     avg(count(out)) as avgCitationsPerCase,
     avg(count(in)) as avgReferencesPerCase
MATCH ()-[r:CITES_PRECEDENT]-()
RETURN 
  totalCases,
  totalCitations,
  totalReferences,
  round(avgCitationsPerCase, 2) as avgOutgoingCitations,
  round(avgReferencesPerCase, 2) as avgIncomingCitations,
  round(totalCitations / toFloat(totalCases), 2) as networkDensity,
  avg(r.strength) as avgCitationStrength,
  min(r.strength) as minStrength,
  max(r.strength) as maxStrength;

// Precedent Network Connectivity Analysis
MATCH (c:Case)
WHERE exists { (c)-[:CITES_PRECEDENT]-() } OR exists { ()-[:CITES_PRECEDENT]->(c) }
WITH count(c) as connectedCases
MATCH (total:Case)
WITH connectedCases, count(total) as totalCases
RETURN 
  totalCases,
  connectedCases,
  totalCases - connectedCases as isolatedCases,
  round(connectedCases * 100.0 / totalCases, 2) as connectivityPercentage,
  
  CASE 
    WHEN connectivityPercentage > 80 THEN 'Well Connected'
    WHEN connectivityPercentage > 60 THEN 'Moderately Connected'
    ELSE 'Needs Improvement'
  END as networkHealth;