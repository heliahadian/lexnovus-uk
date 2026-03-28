// =============================================================================
// Judge Behavior Analysis Queries for LexNovus UK
// Optimized Cypher queries for analyzing 50+ UK judges across 12,000+ cases
// Production-ready queries for real-time legal insights
// =============================================================================

// =============================================================================
// 1. JUDGE PERFORMANCE & STATISTICS
// =============================================================================

// Judge Decision Overview - Core statistics for any judge
// Usage: Provide judge name to get complete decision profile
// Performance: Indexed on judge.name, optimized for single judge lookup
CALL {
  WITH "Lord Reed" as judgeName // Replace with actual judge name
  MATCH (j:Judge {name: judgeName})-[d:DECIDED]->(c:Case)
  OPTIONAL MATCH (c)-[:APPEALS_FROM]->(lowerCase:Case)
  OPTIONAL MATCH (upperCase:Case)-[:APPEALS_FROM]->(c)
  
  RETURN 
    j.name as judgeName,
    j.title as title,
    j.courts as courts,
    j.specialties as specialties,
    count(c) as totalDecisions,
    count(lowerCase) as appealDecisions,
    count(upperCase) as appealsFromDecisions,
    min(c.judgmentDate) as firstDecision,
    max(c.judgmentDate) as lastDecision,
    duration.between(min(c.judgmentDate), max(c.judgmentDate)).years as yearsActive,
    collect(DISTINCT c.court) as courtsServed,
    collect(DISTINCT c.legalAreas[0]) as primaryLegalAreas,
    avg(size(c.fullText)) as avgDecisionLength
} YIELD *;

// Judge Workload Distribution - Cases per year analysis
// Performance: Uses composite index on (judgmentDate, court)
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
WITH j, c.judgmentDate.year as year, count(c) as casesPerYear
RETURN 
  j.name,
  year,
  casesPerYear,
  round(casesPerYear * 100.0 / sum(casesPerYear) OVER (), 2) as percentageOfTotal
ORDER BY year DESC;

// Judge Specialization Analysis - Legal area expertise
// Identifies judge's primary areas and expertise depth
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
UNWIND c.legalAreas as legalArea
WITH j, legalArea, count(*) as caseCount
WHERE legalArea IS NOT NULL
RETURN 
  j.name,
  legalArea,
  caseCount,
  round(caseCount * 100.0 / sum(caseCount) OVER (), 2) as specializationPercentage
ORDER BY caseCount DESC
LIMIT 10;

// =============================================================================
// 2. JUDGE COMPARISON & RANKING
// =============================================================================

// Top Active Judges by Decision Volume
// Performance: Uses index on judge decision relationships
MATCH (j:Judge)-[d:DECIDED]->(c:Case)
WHERE c.judgmentDate >= date() - duration('P5Y') // Last 5 years
WITH j, count(c) as recentDecisions, 
     min(c.judgmentDate) as earliestRecent,
     max(c.judgmentDate) as latestRecent,
     collect(DISTINCT c.court) as courtsActive
RETURN 
  j.name,
  j.title,
  recentDecisions,
  earliestRecent,
  latestRecent,
  size(courtsActive) as numberOfCourts,
  courtsActive,
  round(recentDecisions / 5.0, 1) as avgDecisionsPerYear
ORDER BY recentDecisions DESC
LIMIT 20;

// Judge Influence Score - Based on citation frequency of their decisions
// Measures how often other cases cite decisions by this judge
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
OPTIONAL MATCH (otherCase:Case)-[cites:CITES_PRECEDENT]->(c)
WITH j, c, count(cites) as citationCount
RETURN 
  j.name,
  count(c) as totalDecisions,
  sum(citationCount) as totalCitations,
  round(avg(citationCount), 2) as avgCitationsPerDecision,
  max(citationCount) as mostCitedDecisionCount,
  collect(c.neutralCitation ORDER BY citationCount DESC)[0] as mostCitedCase
ORDER BY totalCitations DESC;

// Judge Consensus Analysis - Agreement patterns with other judges
// Analyzes multi-judge panels and agreement patterns
MATCH (j1:Judge)-[:DECIDED]->(c:Case)<-[:DECIDED]-(j2:Judge)
WHERE j1.name = "Lord Reed" AND j1 <> j2
WITH j1, j2, count(c) as sharedCases
WHERE sharedCases >= 5 // Minimum threshold for meaningful analysis
RETURN 
  j1.name as judge1,
  j2.name as judge2,
  sharedCases,
  round(sharedCases * 100.0 / 
    size([(j1)-[:DECIDED]->(:Case) | 1]), 2) as collaborationPercentage
ORDER BY sharedCases DESC
LIMIT 15;

// =============================================================================
// 3. JUDICIAL PATTERNS & BEHAVIOR
// =============================================================================

// Appeal Success Rate Analysis - How often judge's decisions are upheld
// Critical metric for measuring judicial accuracy
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(lowerCase:Case)
OPTIONAL MATCH (upperCase:Case)-[appeal:APPEALS_FROM]->(lowerCase)
OPTIONAL MATCH (finalCase:Case)-[:APPEALS_FROM]->(upperCase)

WITH j, lowerCase, upperCase, finalCase,
     CASE 
       WHEN upperCase IS NULL THEN 'not_appealed'
       WHEN upperCase.outcome.decision CONTAINS 'allowed' THEN 'overturned'
       WHEN upperCase.outcome.decision CONTAINS 'dismissed' THEN 'upheld'
       ELSE 'uncertain'
     END as appealOutcome

RETURN 
  j.name,
  count(lowerCase) as totalDecisions,
  count(upperCase) as appealedDecisions,
  round(count(upperCase) * 100.0 / count(lowerCase), 2) as appealRate,
  
  size([x IN collect(appealOutcome) WHERE x = 'upheld']) as decisionsUpheld,
  size([x IN collect(appealOutcome) WHERE x = 'overturned']) as decisionsOverturned,
  size([x IN collect(appealOutcome) WHERE x = 'not_appealed']) as notAppealed,
  
  round(size([x IN collect(appealOutcome) WHERE x = 'upheld']) * 100.0 / 
        count(upperCase), 2) as upheldPercentage;

// Legal Precedent Creation - Judge's contribution to legal precedent
// Identifies landmark cases and precedent-setting decisions
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
OPTIONAL MATCH (laterCase:Case)-[cites:CITES_PRECEDENT]->(c)
WITH j, c, count(cites) as citationCount
WHERE citationCount > 0
RETURN 
  j.name,
  c.neutralCitation,
  c.caseName,
  c.judgmentDate,
  c.court,
  c.legalAreas[0] as primaryArea,
  citationCount,
  CASE 
    WHEN citationCount >= 50 THEN 'landmark'
    WHEN citationCount >= 20 THEN 'significant'
    WHEN citationCount >= 5 THEN 'notable'
    ELSE 'standard'
  END as precedentLevel
ORDER BY citationCount DESC
LIMIT 20;

// Judge Decision Speed Analysis - Time patterns in case resolution
// Requires case filing dates - estimated from patterns
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
WITH j, c, 
     size(c.fullText) as decisionLength,
     size(c.legalAreas) as complexityIndicator
RETURN 
  j.name,
  avg(decisionLength) as avgDecisionLength,
  stdDev(decisionLength) as decisionLengthStdDev,
  min(decisionLength) as shortestDecision,
  max(decisionLength) as longestDecision,
  avg(complexityIndicator) as avgComplexity,
  
  // Estimated decision time based on length and complexity
  round(avg(decisionLength) / 1000 + avg(complexityIndicator) * 7, 0) as estimatedDaysToDecision;

// =============================================================================
// 4. COURT-SPECIFIC JUDGE ANALYSIS
// =============================================================================

// Supreme Court Judge Performance (UKSC specific)
MATCH (j:Judge)-[d:DECIDED]->(c:Case)
WHERE c.court = 'Supreme Court'
OPTIONAL MATCH (c)-[:APPEALS_FROM]->(lowerCase:Case)
WITH j, 
     count(c) as supremeCourtCases,
     count(lowerCase) as appealCases,
     collect(DISTINCT c.legalAreas[0]) as areasHandled,
     min(c.judgmentDate) as firstSCDecision,
     max(c.judgmentDate) as lastSCDecision

WHERE supremeCourtCases >= 5 // Minimum threshold
RETURN 
  j.name,
  j.title,
  supremeCourtCases,
  appealCases,
  round(appealCases * 100.0 / supremeCourtCases, 2) as appealPercentage,
  size(areasHandled) as legalAreasDiversity,
  areasHandled,
  firstSCDecision,
  lastSCDecision,
  duration.between(firstSCDecision, lastSCDecision).years as scTenure
ORDER BY supremeCourtCases DESC;

// High Court Division Analysis - Judge movement between divisions
MATCH (j:Judge)-[d:DECIDED]->(c:Case)
WHERE c.court STARTS WITH 'High Court'
WITH j, c.court as division, count(c) as casesInDivision,
     min(c.judgmentDate) as firstCase, max(c.judgmentDate) as lastCase
RETURN 
  j.name,
  division,
  casesInDivision,
  firstCase,
  lastCase,
  duration.between(firstCase, lastCase).years as yearsInDivision
ORDER BY j.name, firstCase;

// =============================================================================
// 5. TEMPORAL JUDGE ANALYSIS
// =============================================================================

// Judge Career Progression - Decision complexity over time
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
WITH j, c.judgmentDate.year as year,
     avg(size(c.fullText)) as avgDecisionLength,
     count(c) as casesPerYear,
     avg(size(c.legalAreas)) as avgComplexity
RETURN 
  j.name,
  year,
  casesPerYear,
  round(avgDecisionLength) as avgDecisionLength,
  round(avgComplexity, 2) as avgComplexity,
  // Trend indicators
  round(avgDecisionLength / lag(avgDecisionLength) OVER (ORDER BY year) - 1, 3) as lengthGrowthRate,
  round(avgComplexity / lag(avgComplexity) OVER (ORDER BY year) - 1, 3) as complexityGrowthRate
ORDER BY year;

// Monthly Decision Pattern Analysis
MATCH (j:Judge {name: "Lord Reed"})-[d:DECIDED]->(c:Case)
WITH j, c.judgmentDate.month as month, count(c) as decisionsInMonth
RETURN 
  j.name,
  month,
  decisionsInMonth,
  round(decisionsInMonth * 100.0 / sum(decisionsInMonth) OVER (), 2) as monthlyPercentage,
  CASE month
    WHEN 1 THEN 'January'
    WHEN 2 THEN 'February'
    WHEN 3 THEN 'March'
    WHEN 4 THEN 'April'
    WHEN 5 THEN 'May'
    WHEN 6 THEN 'June'
    WHEN 7 THEN 'July'
    WHEN 8 THEN 'August'
    WHEN 9 THEN 'September'
    WHEN 10 THEN 'October'
    WHEN 11 THEN 'November'
    WHEN 12 THEN 'December'
  END as monthName
ORDER BY month;

// =============================================================================
// 6. ADVANCED JUDGE NETWORK ANALYSIS
// =============================================================================

// Judge Citation Network - How judges cite each other's decisions
MATCH (j1:Judge)-[:DECIDED]->(c1:Case)
MATCH (j2:Judge)-[:DECIDED]->(c2:Case)
MATCH (c2)-[cites:CITES_PRECEDENT]->(c1)
WHERE j1 <> j2
WITH j1, j2, count(cites) as citationCount
WHERE citationCount >= 3 // Minimum threshold
RETURN 
  j1.name as citedJudge,
  j2.name as citingJudge,
  citationCount,
  // Calculate influence score
  round(citationCount / 
    toFloat(size([(j2)-[:DECIDED]->(:Case) | 1])), 4) as influenceScore
ORDER BY citationCount DESC
LIMIT 25;

// Judge Precedent Authority - Most cited decisions per judge
MATCH (j:Judge)-[:DECIDED]->(c:Case)
OPTIONAL MATCH (laterCase:Case)-[cites:CITES_PRECEDENT]->(c)
WITH j, c, count(cites) as citationCount
WHERE citationCount > 0
WITH j, sum(citationCount) as totalCitations, 
     max(citationCount) as mostCitedDecision,
     count(c) as citedDecisions
RETURN 
  j.name,
  totalCitations,
  citedDecisions,
  mostCitedDecision,
  round(totalCitations / toFloat(citedDecisions), 2) as avgCitationsPerDecision
ORDER BY totalCitations DESC
LIMIT 15;

// =============================================================================
// 7. REAL-TIME JUDGE MONITORING QUERIES
// =============================================================================

// Recent Judge Activity (Last 12 months)
MATCH (j:Judge)-[d:DECIDED]->(c:Case)
WHERE c.judgmentDate >= date() - duration('P12M')
WITH j, count(c) as recentDecisions,
     collect(DISTINCT c.legalAreas[0])[0..3] as recentAreas,
     max(c.judgmentDate) as lastDecision,
     avg(size(c.fullText)) as avgRecentLength
WHERE recentDecisions > 0
RETURN 
  j.name,
  j.title,
  recentDecisions,
  lastDecision,
  recentAreas,
  round(avgRecentLength) as avgDecisionLength,
  duration.between(lastDecision, date()).days as daysSinceLastDecision
ORDER BY lastDecision DESC;

// Judge Performance Alerts - Unusual patterns detection
MATCH (j:Judge)-[d:DECIDED]->(c:Case)
WHERE c.judgmentDate >= date() - duration('P24M')
WITH j, 
     count(c) as total24m,
     count(CASE WHEN c.judgmentDate >= date() - duration('P12M') THEN 1 END) as last12m,
     count(CASE WHEN c.judgmentDate >= date() - duration('P6M') THEN 1 END) as last6m
WITH j, total24m, last12m, last6m,
     round(last12m / 12.0, 1) as monthlyRate12m,
     round(last6m / 6.0, 1) as monthlyRate6m
WHERE total24m >= 10 // Minimum data for meaningful analysis
RETURN 
  j.name,
  total24m,
  last12m,
  last6m,
  monthlyRate12m,
  monthlyRate6m,
  round(monthlyRate6m / CASE WHEN monthlyRate12m = 0 THEN 1 ELSE monthlyRate12m END, 2) as activityChangeRatio,
  CASE 
    WHEN monthlyRate6m / monthlyRate12m > 1.5 THEN 'Increased Activity'
    WHEN monthlyRate6m / monthlyRate12m < 0.5 THEN 'Decreased Activity'
    ELSE 'Stable'
  END as activityTrend
ORDER BY activityChangeRatio DESC;

// =============================================================================
// 8. COURT HIERARCHY ANALYSIS
// =============================================================================

// Judge Appeal Success by Court Level
MATCH (j:Judge)-[:DECIDED]->(c:Case)
MATCH (court:Court)<-[:HEARD_IN]-(c)
OPTIONAL MATCH (upperCase:Case)-[appeal:APPEALS_FROM]->(c)
OPTIONAL MATCH (upperCourt:Court)<-[:HEARD_IN]-(upperCase)
WITH j, court, c, upperCase, upperCourt,
     CASE 
       WHEN upperCase IS NULL THEN 'not_appealed'
       WHEN upperCase.outcome.decision CONTAINS 'dismissed' THEN 'upheld'
       WHEN upperCase.outcome.decision CONTAINS 'allowed' THEN 'overturned'
       ELSE 'uncertain'
     END as outcome
RETURN 
  j.name,
  court.name as courtLevel,
  court.level as level,
  count(c) as totalDecisions,
  count(upperCase) as appealedDecisions,
  size([x IN collect(outcome) WHERE x = 'upheld']) as upheld,
  size([x IN collect(outcome) WHERE x = 'overturned']) as overturned,
  round(size([x IN collect(outcome) WHERE x = 'upheld']) * 100.0 / 
        count(upperCase), 2) as upheldPercentage
ORDER BY j.name, level;