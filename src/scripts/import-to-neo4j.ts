#!/usr/bin/env ts-node
/**
 * Import extracted arguments to Neo4j
 * Creates schema, imports cases, arguments, judges, and relationships
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import neo4j from 'neo4j-driver';
import {
  normalizeOutcome,
  normalizeDoctrine,
  normalizeStatute,
  normalizeJudgeName,
} from '../utils/normalize-legal-terms';

dotenv.config({ path: path.join(__dirname, '../../config/.env') });

interface ExtractedCase {
  citation: string;
  caseName?: string;
  court?: string;
  judgmentDate?: string;
  judges?: string[];
  parties?: { appellant?: string; respondent?: string; claimant?: string; defendant?: string };
  casesCited?: string[];
  statutesCited?: string[];
  argumentCount: number;
  arguments: ExtractedArgument[];
}

interface EvidenceItem {
  type: string;
  description: string;
  weight: string;
  citation?: string;
}

interface JudicialReasoningAnalysis {
  style?: string;
  keyFactors?: string[];
  burdenAnalysis?: string;
  proportionalityApplied?: boolean;
  humanRightsConsidered?: boolean;
}

interface BurdenOfProof {
  initialBearer?: string;
  standard?: string;
  shifted?: boolean;
  shiftReason?: string;
}

interface DamagesInfo {
  claimed?: number;
  awarded?: number;
  category?: string;
  reduction?: string;
}

interface ExtractedArgument {
  id: string;
  type: string;
  party: string;
  text: string;
  summary: string;
  outcome: string;
  strength: string;
  confidence: number;
  // Specific argument tracking
  doctrine?: string;           // e.g., "Wednesbury unreasonableness"
  statute?: string;            // e.g., "Section 14 Consumer Rights Act 2015"
  specificArgument?: string;   // Normalized argument description
  legalBasis?: string[];
  supportingCases?: string[];
  // Paragraph citations
  paragraphRef?: string;       // e.g., "[45]", "[67]-[69]"
  keyQuote?: string;           // Exact key sentence from judgment
  ratioText?: string;          // If ratio, the precise legal principle
  // Ratio vs Obiter
  isRatio?: boolean;
  bindingPrinciple?: string;
  // Dissent tracking
  isDissent?: boolean;
  dissentingJudge?: string;
  majorityView?: string;
  judicialResponse?: {
    judgeName?: string;
    paragraphRef?: string;
    quotedReasoning?: string;
    responseType?: string;
    reasoning?: string;
  };
  // NEW: Counter-argument tracking
  respondsTo?: string;
  exchangeSequence?: number;
  counterParty?: string;
  // NEW: Evidence tracking
  evidence?: EvidenceItem[];
  // NEW: Winning formulations
  winningPhrase?: string;
  whyEffective?: string;
  // NEW: Judicial reasoning
  judicialReasoning?: JudicialReasoningAnalysis;
  // NEW: Burden of proof
  burden?: BurdenOfProof;
  // NEW: Damages info
  damages?: DamagesInfo;
}

async function main(): Promise<void> {
  const uri = process.env.NEO4J_URI || 'neo4j://127.0.0.1:7687';
  const username = process.env.NEO4J_USERNAME || 'neo4j';
  const password = process.env.NEO4J_PASSWORD || '';

  console.log('🔌 Connecting to Neo4j...');
  console.log('   URI:', uri);

  const driver = neo4j.driver(uri, neo4j.auth.basic(username, password));
  const session = driver.session();

  try {
    await session.run('RETURN 1');
    console.log('   ✅ Connected!\n');

    // Create schema
    console.log('📋 Creating schema...');
    const schemaQueries = [
      'CREATE CONSTRAINT case_citation IF NOT EXISTS FOR (c:Case) REQUIRE c.neutralCitation IS UNIQUE',
      'CREATE CONSTRAINT argument_id IF NOT EXISTS FOR (a:Argument) REQUIRE a.id IS UNIQUE',
      'CREATE CONSTRAINT judge_name IF NOT EXISTS FOR (j:Judge) REQUIRE j.name IS UNIQUE',
      'CREATE CONSTRAINT doctrine_name IF NOT EXISTS FOR (d:Doctrine) REQUIRE d.name IS UNIQUE',
      'CREATE CONSTRAINT statute_name IF NOT EXISTS FOR (s:Statute) REQUIRE s.name IS UNIQUE',
      // NEW: Evidence and WinningFormulation constraints
      'CREATE CONSTRAINT evidence_id IF NOT EXISTS FOR (e:Evidence) REQUIRE e.id IS UNIQUE',
      'CREATE CONSTRAINT winning_formulation_id IF NOT EXISTS FOR (wf:WinningFormulation) REQUIRE wf.id IS UNIQUE',
      'CREATE INDEX case_court IF NOT EXISTS FOR (c:Case) ON (c.court)',
      'CREATE INDEX argument_type IF NOT EXISTS FOR (a:Argument) ON (a.type)',
      'CREATE INDEX argument_outcome IF NOT EXISTS FOR (a:Argument) ON (a.outcome)',
      'CREATE INDEX argument_doctrine IF NOT EXISTS FOR (a:Argument) ON (a.doctrine)',
      'CREATE INDEX argument_statute IF NOT EXISTS FOR (a:Argument) ON (a.statute)',
      'CREATE INDEX argument_specificArg IF NOT EXISTS FOR (a:Argument) ON (a.specificArgument)',
      // Indexes for judicial attribution and paragraph citations
      'CREATE INDEX argument_isRatio IF NOT EXISTS FOR (a:Argument) ON (a.isRatio)',
      'CREATE INDEX argument_isDissent IF NOT EXISTS FOR (a:Argument) ON (a.isDissent)',
      'CREATE INDEX argument_paragraphRef IF NOT EXISTS FOR (a:Argument) ON (a.paragraphRef)',
      'CREATE INDEX argument_dissentingJudge IF NOT EXISTS FOR (a:Argument) ON (a.dissentingJudge)',
      // NEW: Indexes for enhanced extraction fields
      'CREATE INDEX argument_exchangeSeq IF NOT EXISTS FOR (a:Argument) ON (a.exchangeSequence)',
      'CREATE INDEX argument_burdenBearer IF NOT EXISTS FOR (a:Argument) ON (a.burdenBearer)',
      'CREATE INDEX argument_damagesCategory IF NOT EXISTS FOR (a:Argument) ON (a.damagesCategory)',
      'CREATE INDEX evidence_type IF NOT EXISTS FOR (e:Evidence) ON (e.type)',
      'CREATE INDEX evidence_weight IF NOT EXISTS FOR (e:Evidence) ON (e.weight)',
      'CREATE INDEX winning_form_type IF NOT EXISTS FOR (wf:WinningFormulation) ON (wf.argumentType)',
    ];

    for (const query of schemaQueries) {
      try {
        await session.run(query);
        console.log('   ✅ Created constraint/index');
      } catch (e: any) {
        // Ignore if already exists
      }
    }

    // Load data
    const dataPath = path.join(__dirname, '../../test-extraction-results.json');
    console.log('\n📥 Loading:', dataPath);
    const data: ExtractedCase[] = JSON.parse(fs.readFileSync(dataPath, 'utf-8'));
    console.log('   Found', data.length, 'cases');

    let totalArgs = 0;
    const uniqueJudges = new Set<string>();
    const uniqueDoctrines = new Set<string>();
    const uniqueStatutes = new Set<string>();

    for (const caseData of data) {
      if (!caseData.arguments || caseData.arguments.length === 0) continue;

      console.log('\n📄', caseData.citation, '-', caseData.arguments.length, 'arguments');

      // Extract year from citation or date
      const yearMatch = caseData.citation.match(/\[(\d{4})\]/);
      const year = yearMatch ? parseInt(yearMatch[1]) : null;

      // Create Case with full metadata
      await session.run(`
        MERGE (c:Case {neutralCitation: $citation})
        SET c.caseName = $caseName,
            c.court = $court,
            c.judgmentDate = CASE WHEN $judgmentDate IS NOT NULL THEN date($judgmentDate) ELSE null END,
            c.year = $year,
            c.appellant = $appellant,
            c.respondent = $respondent,
            c.judges = $judges,
            c.importedAt = datetime()
      `, {
        citation: caseData.citation,
        caseName: caseData.caseName || null,
        court: caseData.court || 'Supreme Court',
        judgmentDate: caseData.judgmentDate ? caseData.judgmentDate.split('T')[0] : null,
        year: year,
        appellant: caseData.parties?.appellant || null,
        respondent: caseData.parties?.respondent || null,
        judges: caseData.judges || [],
      });

      // Create CITES_PRECEDENT relationships
      if (caseData.casesCited && caseData.casesCited.length > 0) {
        for (const citedCase of caseData.casesCited) {
          // Only process valid citations (contain year bracket)
          if (citedCase.match(/\[\d{4}\]/)) {
            await session.run(`
              MERGE (cited:Case {neutralCitation: $citedCitation})
              WITH cited
              MATCH (c:Case {neutralCitation: $citation})
              MERGE (c)-[:CITES_PRECEDENT]->(cited)
            `, { citation: caseData.citation, citedCitation: citedCase });
          }
        }
        console.log(`   📚 Created ${caseData.casesCited.filter(c => c.match(/\[\d{4}\]/)).length} precedent links`);
      }

      for (const arg of caseData.arguments) {
        // IDs are now globally unique from extraction: {citation}_chunk{n}_arg{m}
        // No fallback needed - extraction guarantees unique IDs
        const argId = arg.id;

        if (!argId) {
          console.log('   ⚠️  Skipping argument with missing ID');
          continue;
        }

        // Create Argument + IN_CASE with all tracking fields
        await session.run(`
          MERGE (a:Argument {id: $argId})
          SET a.type = $type, a.party = $party, a.outcome = $outcome,
              a.summary = $summary, a.confidence = $confidence,
              a.doctrine = $doctrine, a.statute = $statute,
              a.specificArgument = $specificArgument,
              a.paragraphRef = $paragraphRef,
              a.keyQuote = $keyQuote,
              a.ratioText = $ratioText,
              a.isRatio = $isRatio,
              a.bindingPrinciple = $bindingPrinciple,
              a.isDissent = $isDissent,
              a.dissentingJudge = $dissentingJudge,
              a.majorityView = $majorityView,
              a.judicialParagraphRef = $judicialParagraphRef,
              a.quotedReasoning = $quotedReasoning,
              // NEW: Counter-argument tracking
              a.respondsTo = $respondsTo,
              a.exchangeSequence = $exchangeSequence,
              a.counterParty = $counterParty,
              // NEW: Winning formulations
              a.winningPhrase = $winningPhrase,
              a.whyEffective = $whyEffective,
              // NEW: Judicial reasoning style
              a.reasoningStyle = $reasoningStyle,
              a.keyFactors = $keyFactors,
              a.proportionalityApplied = $proportionalityApplied,
              a.humanRightsConsidered = $humanRightsConsidered,
              // NEW: Burden of proof
              a.burdenBearer = $burdenBearer,
              a.burdenStandard = $burdenStandard,
              a.burdenShifted = $burdenShifted,
              a.burdenShiftReason = $burdenShiftReason,
              // NEW: Damages info
              a.damagesClaimed = $damagesClaimed,
              a.damagesAwarded = $damagesAwarded,
              a.damagesCategory = $damagesCategory,
              a.damagesReduction = $damagesReduction
          WITH a
          MATCH (c:Case {neutralCitation: $citation})
          MERGE (a)-[:IN_CASE]->(c)
        `, {
          argId,
          type: arg.type || 'unknown',
          party: arg.party || 'unknown',
          outcome: normalizeOutcome(arg.outcome),
          summary: (arg.summary || '').substring(0, 500),
          confidence: arg.confidence || 0,
          doctrine: normalizeDoctrine(arg.doctrine),
          statute: normalizeStatute(arg.statute),
          specificArgument: arg.specificArgument || null,
          // Existing fields
          paragraphRef: arg.paragraphRef || null,
          keyQuote: arg.keyQuote ? arg.keyQuote.substring(0, 500) : null,
          ratioText: arg.ratioText ? arg.ratioText.substring(0, 500) : null,
          isRatio: arg.isRatio || false,
          bindingPrinciple: arg.bindingPrinciple || null,
          isDissent: arg.isDissent || false,
          dissentingJudge: arg.dissentingJudge || null,
          majorityView: arg.majorityView || null,
          judicialParagraphRef: arg.judicialResponse?.paragraphRef || null,
          quotedReasoning: arg.judicialResponse?.quotedReasoning ?
            arg.judicialResponse.quotedReasoning.substring(0, 500) : null,
          citation: caseData.citation,
          // NEW: Counter-argument tracking
          respondsTo: arg.respondsTo || null,
          exchangeSequence: arg.exchangeSequence || 1,
          counterParty: arg.counterParty || null,
          // NEW: Winning formulations
          winningPhrase: arg.winningPhrase ? arg.winningPhrase.substring(0, 500) : null,
          whyEffective: arg.whyEffective ? arg.whyEffective.substring(0, 500) : null,
          // NEW: Judicial reasoning style
          reasoningStyle: arg.judicialReasoning?.style || null,
          keyFactors: arg.judicialReasoning?.keyFactors || [],
          proportionalityApplied: arg.judicialReasoning?.proportionalityApplied || false,
          humanRightsConsidered: arg.judicialReasoning?.humanRightsConsidered || false,
          // NEW: Burden of proof
          burdenBearer: arg.burden?.initialBearer || null,
          burdenStandard: arg.burden?.standard || null,
          burdenShifted: arg.burden?.shifted || false,
          burdenShiftReason: arg.burden?.shiftReason || null,
          // NEW: Damages info
          damagesClaimed: arg.damages?.claimed || null,
          damagesAwarded: arg.damages?.awarded || null,
          damagesCategory: arg.damages?.category || null,
          damagesReduction: arg.damages?.reduction || null,
        });

        // NEW: Create Evidence nodes and SUPPORTED_BY relationships
        if (arg.evidence && arg.evidence.length > 0) {
          for (let evidenceIdx = 0; evidenceIdx < arg.evidence.length; evidenceIdx++) {
            const evidence = arg.evidence[evidenceIdx];
            const evidenceId = `${argId}_ev${evidenceIdx}`;
            await session.run(`
              MERGE (e:Evidence {id: $evidenceId})
              SET e.type = $type,
                  e.description = $description,
                  e.weight = $weight,
                  e.citation = $citation
              WITH e
              MATCH (a:Argument {id: $argId})
              MERGE (a)-[:SUPPORTED_BY]->(e)
            `, {
              evidenceId,
              type: evidence.type || 'unknown',
              description: (evidence.description || '').substring(0, 500),
              weight: evidence.weight || 'supporting',
              citation: evidence.citation || null,
              argId,
            });
          }
        }

        // NEW: Create WinningFormulation nodes for accepted arguments
        if (arg.winningPhrase && normalizeOutcome(arg.outcome) === 'accepted') {
          const wfId = `wf_${argId}`;
          await session.run(`
            MERGE (wf:WinningFormulation {id: $wfId})
            SET wf.phrase = $phrase,
                wf.whyEffective = $whyEffective,
                wf.argumentType = $argumentType,
                wf.doctrine = $doctrine
            WITH wf
            MATCH (a:Argument {id: $argId})
            MERGE (a)-[:USES_FORMULATION]->(wf)
          `, {
            wfId,
            phrase: arg.winningPhrase.substring(0, 500),
            whyEffective: arg.whyEffective ? arg.whyEffective.substring(0, 500) : null,
            argumentType: arg.type || 'unknown',
            doctrine: normalizeDoctrine(arg.doctrine),
            argId,
          });
        }

        // Create Doctrine node and link if present (normalized)
        const normalizedDoctrine = normalizeDoctrine(arg.doctrine);
        if (normalizedDoctrine) {
          uniqueDoctrines.add(normalizedDoctrine);
          await session.run(`
            MERGE (d:Doctrine {name: $doctrine})
            WITH d
            MATCH (a:Argument {id: $argId})
            MERGE (a)-[:APPLIES_DOCTRINE]->(d)
          `, { doctrine: normalizedDoctrine, argId });
        }

        // Create Statute node and link if present (normalized)
        const normalizedStatute = normalizeStatute(arg.statute);
        if (normalizedStatute) {
          uniqueStatutes.add(normalizedStatute);
          await session.run(`
            MERGE (s:Statute {name: $statute})
            WITH s
            MATCH (a:Argument {id: $argId})
            MERGE (a)-[:CITES_STATUTE]->(s)
          `, { statute: normalizedStatute, argId });
        }

        // Create Judge + RESPONDED_TO (normalized)
        const normalizedJudge = normalizeJudgeName(arg.judicialResponse?.judgeName);
        if (normalizedJudge) {
          uniqueJudges.add(normalizedJudge);
          await session.run(`
            MERGE (j:Judge {name: $judgeName})
            WITH j
            MATCH (a:Argument {id: $argId})
            MERGE (j)-[r:RESPONDED_TO]->(a)
            SET r.outcome = $outcome
          `, { judgeName: normalizedJudge, argId, outcome: normalizeOutcome(arg.outcome) });
        }

        // Create Party + MAKES_ARGUMENT
        if (arg.party) {
          await session.run(`
            MERGE (p:Party {caseId: $citation, type: $partyType})
            WITH p
            MATCH (a:Argument {id: $argId})
            MERGE (p)-[:MAKES_ARGUMENT]->(a)
          `, { citation: caseData.citation, partyType: arg.party, argId });
        }

        totalArgs++;
      }

      // After all arguments in case are created, create RESPONDS_TO relationships
      for (const arg of caseData.arguments) {
        if (arg.respondsTo) {
          // Try to find the referenced argument (respondsTo might be just "arg_1" or a full ID)
          // First try exact match, then try within same case
          await session.run(`
            MATCH (a1:Argument {id: $argId})
            OPTIONAL MATCH (a2:Argument {id: $respondsToId})
            OPTIONAL MATCH (a3:Argument)-[:IN_CASE]->(c:Case {neutralCitation: $citation})
              WHERE a3.id ENDS WITH $respondsToSuffix
            WITH a1, COALESCE(a2, a3) as a2
            WHERE a2 IS NOT NULL AND a1 <> a2
            MERGE (a1)-[:RESPONDS_TO]->(a2)
          `, {
            argId: arg.id,
            respondsToId: arg.respondsTo,
            respondsToSuffix: '_' + arg.respondsTo.replace(/^.*_/, ''),
            citation: caseData.citation,
          });
        }
      }
    }

    // Stats
    console.log('\n📊 Import Summary:');
    console.log('   Arguments imported:', totalArgs);
    console.log('   Unique Judges:', uniqueJudges.size);
    console.log('   Unique Doctrines:', uniqueDoctrines.size);
    console.log('   Unique Statutes:', uniqueStatutes.size);
    if (uniqueDoctrines.size > 0) {
      console.log('   Sample Doctrines:', [...uniqueDoctrines].slice(0, 10).join(', '));
    }
    if (uniqueStatutes.size > 0) {
      console.log('   Sample Statutes:', [...uniqueStatutes].slice(0, 10).join(', '));
    }

    // Basic stats
    const basicStats = await session.run(`
      MATCH (c:Case) RETURN count(c) as cases
    `);
    const casesWithDates = await session.run(`
      MATCH (c:Case) WHERE c.judgmentDate IS NOT NULL RETURN count(c) as count
    `);
    const argsCount = await session.run(`
      MATCH (a:Argument) RETURN count(a) as count
    `);
    const judgesCount = await session.run(`
      MATCH (j:Judge) RETURN count(j) as count
    `);

    console.log('\n✅ Neo4j Database:');
    console.log('   Cases:', basicStats.records[0].get('cases').toNumber());
    console.log('   Cases with dates:', casesWithDates.records[0].get('count').toNumber());
    console.log('   Arguments:', argsCount.records[0].get('count').toNumber());
    console.log('   Judges:', judgesCount.records[0].get('count').toNumber());

    // Relationship counts
    const respondedTo = await session.run(`MATCH ()-[r:RESPONDED_TO]->() RETURN count(r) as count`);
    const makesArg = await session.run(`MATCH ()-[r:MAKES_ARGUMENT]->() RETURN count(r) as count`);
    const citesPrecedent = await session.run(`MATCH ()-[r:CITES_PRECEDENT]->() RETURN count(r) as count`);

    console.log('   RESPONDED_TO:', respondedTo.records[0].get('count').toNumber());
    console.log('   MAKES_ARGUMENT:', makesArg.records[0].get('count').toNumber());
    console.log('   CITES_PRECEDENT:', citesPrecedent.records[0].get('count').toNumber());

    // Enhanced extraction stats
    console.log('   --- Enhanced Extraction ---');
    const evidenceCount = await session.run(`MATCH (e:Evidence) RETURN count(e) as count`);
    const wfCount = await session.run(`MATCH (wf:WinningFormulation) RETURN count(wf) as count`);
    const respondsToCount = await session.run(`MATCH ()-[r:RESPONDS_TO]->() RETURN count(r) as count`);
    const supportedByCount = await session.run(`MATCH ()-[r:SUPPORTED_BY]->() RETURN count(r) as count`);
    const withReasoning = await session.run(`MATCH (a:Argument) WHERE a.reasoningStyle IS NOT NULL RETURN count(a) as count`);
    const withBurden = await session.run(`MATCH (a:Argument) WHERE a.burdenBearer IS NOT NULL RETURN count(a) as count`);

    console.log('   Evidence nodes:', evidenceCount.records[0].get('count').toNumber());
    console.log('   WinningFormulation nodes:', wfCount.records[0].get('count').toNumber());
    console.log('   RESPONDS_TO (counter-args):', respondsToCount.records[0].get('count').toNumber());
    console.log('   SUPPORTED_BY (evidence):', supportedByCount.records[0].get('count').toNumber());
    console.log('   Args with reasoningStyle:', withReasoning.records[0].get('count').toNumber());
    console.log('   Args with burdenBearer:', withBurden.records[0].get('count').toNumber());

  } finally {
    await session.close();
    await driver.close();
  }
}

main().catch(console.error);
