/**
 * Legal Term Normalization Utilities
 * Ensures consistent values across all extracted data for reliable analytics
 */

import * as fs from 'fs';
import * as path from 'path';

// Load outcome mappings
const outcomeMappingsPath = path.join(__dirname, '../data/outcome-mappings.json');
const OUTCOME_MAP: Record<string, string> = JSON.parse(
  fs.readFileSync(outcomeMappingsPath, 'utf-8')
);

// Canonical outcome values
export const CANONICAL_OUTCOMES = [
  'accepted',
  'rejected',
  'partially_accepted',
  'reserved',
  'distinguished',
  'followed'
] as const;

export type CanonicalOutcome = typeof CANONICAL_OUTCOMES[number];

/**
 * Normalize outcome value to canonical form
 * Returns 'reserved' for unknown/empty values
 */
export function normalizeOutcome(outcome: string | null | undefined): CanonicalOutcome {
  if (!outcome) return 'reserved';

  const normalized = outcome.toLowerCase().trim();
  const mapped = OUTCOME_MAP[normalized];

  if (mapped && CANONICAL_OUTCOMES.includes(mapped as CanonicalOutcome)) {
    return mapped as CanonicalOutcome;
  }

  // Check if it's already a canonical value
  if (CANONICAL_OUTCOMES.includes(normalized as CanonicalOutcome)) {
    return normalized as CanonicalOutcome;
  }

  // Default to 'reserved' for unknown values
  return 'reserved';
}

/**
 * Normalize doctrine name to lowercase, trimmed form
 * This prevents duplicates like "Natural justice" vs "natural justice"
 */
export function normalizeDoctrine(doctrine: string | null | undefined): string | null {
  if (!doctrine) return null;

  return doctrine
    .toLowerCase()
    .trim()
    // Remove extra whitespace
    .replace(/\s+/g, ' ')
    // Remove trailing punctuation
    .replace(/[.,;:]+$/, '');
}

/**
 * Normalize statute reference to canonical form
 * e.g., "s.14" -> "Section 14", "Art. 8" -> "Article 8"
 */
export function normalizeStatute(statute: string | null | undefined): string | null {
  if (!statute) return null;

  let normalized = statute.trim();

  // Normalize section references
  normalized = normalized
    // s.14 or s14 -> Section 14
    .replace(/^s\.?\s*(\d+)/i, 'Section $1')
    // ss.14-16 -> Sections 14-16
    .replace(/^ss\.?\s*(\d+)/i, 'Sections $1')
    // Art. 8 or art 8 -> Article 8
    .replace(/^art\.?\s*(\d+)/i, 'Article $1')
    // Sch. 1 -> Schedule 1
    .replace(/^sch\.?\s*(\d+)/i, 'Schedule $1')
    // Para. 5 -> Paragraph 5
    .replace(/^para\.?\s*(\d+)/i, 'Paragraph $1')
    // Pt. 2 -> Part 2
    .replace(/^pt\.?\s*(\d+)/i, 'Part $1');

  // Normalize act name abbreviations
  normalized = normalized
    // CRA 2015 -> Consumer Rights Act 2015
    .replace(/\bCRA\s*2015\b/i, 'Consumer Rights Act 2015')
    // HRA 1998 -> Human Rights Act 1998
    .replace(/\bHRA\s*1998\b/i, 'Human Rights Act 1998')
    // ECHR -> European Convention on Human Rights
    .replace(/\bECHR\b/i, 'European Convention on Human Rights')
    // BNA 1981 -> British Nationality Act 1981
    .replace(/\bBNA\s*1981\b/i, 'British Nationality Act 1981');

  return normalized;
}

/**
 * Normalize judge name to consistent form
 * Handles variations like "Lord Reed", "Lord Reed PSC", "Reed LJ"
 */
export function normalizeJudgeName(name: string | null | undefined): string | null {
  if (!name) return null;

  let normalized = name.trim();

  // Remove common suffixes
  normalized = normalized
    .replace(/\s+(PSC|PC|QC|KC|CBE|OBE|DBE)$/gi, '')
    .replace(/,?\s*(President|Vice-President|Deputy)$/gi, '')
    .trim();

  // Handle "X LJ" format (Lord Justice X)
  const ljMatch = normalized.match(/^(\w+)\s+LJ$/i);
  if (ljMatch) {
    return `Lord Justice ${ljMatch[1]}`;
  }

  // Handle "X J" format (Mr Justice X)
  const jMatch = normalized.match(/^(\w+)\s+J$/i);
  if (jMatch) {
    return `Mr Justice ${jMatch[1]}`;
  }

  // Keep existing Lord/Lady/Sir prefixes
  if (/^(Lord|Lady|Sir|Dame)\s/i.test(normalized)) {
    return normalized;
  }

  return normalized;
}

/**
 * Normalize argument type to lowercase canonical form
 */
export function normalizeArgumentType(type: string | null | undefined): string {
  if (!type) return 'unknown';

  const normalized = type.toLowerCase().trim();

  // Map common variations
  const typeMap: Record<string, string> = {
    'legal': 'legal',
    'factual': 'factual',
    'procedural': 'procedural',
    'constitutional': 'constitutional',
    'statutory_interpretation': 'statutory_interpretation',
    'statutory interpretation': 'statutory_interpretation',
    'common_law': 'common_law',
    'common law': 'common_law',
    'ratio_decidendi': 'ratio_decidendi',
    'ratio decidendi': 'ratio_decidendi',
    'obiter_dicta': 'obiter_dicta',
    'obiter dicta': 'obiter_dicta',
    'dissenting': 'dissenting',
    'concurring': 'concurring',
  };

  return typeMap[normalized] || normalized;
}

/**
 * Normalize party type to lowercase canonical form
 */
export function normalizePartyType(party: string | null | undefined): string {
  if (!party) return 'unknown';

  const normalized = party.toLowerCase().trim();

  // Map common variations
  const partyMap: Record<string, string> = {
    'appellant': 'appellant',
    'respondent': 'respondent',
    'claimant': 'claimant',
    'defendant': 'defendant',
    'applicant': 'applicant',
    'intervenor': 'intervenor',
    'intervener': 'intervenor',
    'court': 'court',
    'judge': 'judge',
  };

  return partyMap[normalized] || normalized;
}
