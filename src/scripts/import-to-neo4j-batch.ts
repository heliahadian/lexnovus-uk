#!/usr/bin/env ts-node
/**
 * Batch Import to Neo4j - Optimized for 663K arguments
 * Features: batch processing, progress tracking, resumability
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import neo4j, { Driver, Session } from 'neo4j-driver';
import {
  normalizeOutcome,
  normalizeDoctrine,
  normalizeStatute,
  normalizeJudgeName,
} from '../utils/normalize-legal-terms';

dotenv.config({ path: path.join(__dirname, '../../config/.env') });

const EXTRACTED_DIR = path.join(__dirname, '../../extracted-arguments');
const PROGRESS_FILE = path.join(__dirname, '../../import-progress.json');
const BATCH_SIZE = 100; // Arguments per batch transaction

interface ImportProgress {
  startedAt: string;
  lastUpdatedAt: string;
  completedFiles: string[];
  currentFile: string | null;
  totalFiles: number;
  totalCases: number;
  totalArguments: number;
  totalEvidence: number;
  totalFormulations: number;
}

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
  appealInfo?: any;
  courtHierarchy?: any;
  arguments: any[];
}

function loadProgress(): ImportProgress {
  if (fs.existsSync(PROGRESS_FILE)) {
    return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8'));
  }
  return {
    startedAt: new Date().toISOString(),
    lastUpdatedAt: new Date().toISOString(),
    completedFiles: [],
    currentFile: null,
    totalFiles: 0,
    totalCases: 0,
    totalArguments: 0,
    totalEvidence: 0,
    totalFormulations: 0,
  };
}

function saveProgress(progress: ImportProgress): void {
  progress.lastUpdatedAt = new Date().toISOString();
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

async function createSchema(session: Session): Promise<void> {
  console.log('📋 Creating schema...');
  const schemaQueries = [
    // Constraints
    'CREATE CONSTRAINT case_citation IF NOT EXISTS FOR (c:Case) REQUIRE c.neutralCitation IS UNIQUE',
    'CREATE CONSTRAINT argument_id IF NOT EXISTS FOR (a:Argument) REQUIRE a.id IS UNIQUE',
    'CREATE CONSTRAINT judge_name IF NOT EXISTS FOR (j:Judge) REQUIRE j.name IS UNIQUE',
    'CREATE CONSTRAINT doctrine_name IF NOT EXISTS FOR (d:Doctrine) REQUIRE d.name IS UNIQUE',
    'CREATE CONSTRAINT statute_name IF NOT EXISTS FOR (s:Statute) REQUIRE s.name IS UNIQUE',
    'CREATE CONSTRAINT evidence_id IF NOT EXISTS FOR (e:Evidence) REQUIRE e.id IS UNIQUE',
    'CREATE CONSTRAINT winning_formulation_id IF NOT EXISTS FOR (wf:WinningFormulation) REQUIRE wf.id IS UNIQUE',
    // Indexes
    'CREATE INDEX case_court IF NOT EXISTS FOR (c:Case) ON (c.court)',
    'CREATE INDEX case_year IF NOT EXISTS FOR (c:Case) ON (c.year)',
    'CREATE INDEX argument_type IF NOT EXISTS FOR (a:Argument) ON (a.type)',
    'CREATE INDEX argument_outcome IF NOT EXISTS FOR (a:Argument) ON (a.outcome)',
    'CREATE INDEX argument_doctrine IF NOT EXISTS FOR (a:Argument) ON (a.doctrine)',
    'CREATE INDEX argument_statute IF NOT EXISTS FOR (a:Argument) ON (a.statute)',
    'CREATE INDEX argument_isRatio IF NOT EXISTS FOR (a:Argument) ON (a.isRatio)',
    'CREATE INDEX argument_isDissent IF NOT EXISTS FOR (a:Argument) ON (a.isDissent)',
    'CREATE INDEX argument_exchangeSeq IF NOT EXISTS FOR (a:Argument) ON (a.exchangeSequence)',
    'CREATE INDEX argument_burdenBearer IF NOT EXISTS FOR (a:Argument) ON (a.burdenBearer)',
    'CREATE INDEX evidence_type IF NOT EXISTS FOR (e:Evidence) ON (e.type)',
    'CREATE INDEX evidence_weight IF NOT EXISTS FOR (e:Evidence) ON (e.weight)',
    'CREATE INDEX winning_form_type IF NOT EXISTS FOR (wf:WinningFormulation) ON (wf.argumentType)',
  ];

  for (const query of schemaQueries) {
    try {
      await session.run(query);
    } catch (e: any) {
      // Ignore if already exists
    }
  }
  console.log('   ✅ Schema ready\n');
}

async function importCasesBatch(session: Session, cases: ExtractedCase[]): Promise<void> {
  // Batch import cases
  const caseParams = cases.map(c => {
    const yearMatch = c.citation.match(/\[(\d{4})\]/);
    return {
      citation: c.citation,
      caseName: c.caseName || null,
      court: c.court || 'Unknown',
      judgmentDate: c.judgmentDate ? c.judgmentDate.split('T')[0] : null,
      year: yearMatch ? parseInt(yearMatch[1]) : null,
      appellant: c.parties?.appellant || null,
      respondent: c.parties?.respondent || null,
      claimant: c.parties?.claimant || null,
      defendant: c.parties?.defendant || null,
      judges: c.judges || [],
      isAppeal: c.appealInfo?.isAppeal || false,
      appealFrom: c.appealInfo?.appealFrom || null,
      appealOutcome: c.appealInfo?.appealOutcome || null,
      courtLevel: c.courtHierarchy?.courtLevel || null,
      jurisdiction: c.courtHierarchy?.jurisdiction || null,
    };
  });

  await session.run(`
    UNWIND $cases AS c
    MERGE (case:Case {neutralCitation: c.citation})
    SET case.caseName = c.caseName,
        case.court = c.court,
        case.judgmentDate = CASE WHEN c.judgmentDate IS NOT NULL THEN date(c.judgmentDate) ELSE null END,
        case.year = c.year,
        case.appellant = c.appellant,
        case.respondent = c.respondent,
        case.claimant = c.claimant,
        case.defendant = c.defendant,
        case.judges = c.judges,
        case.isAppeal = c.isAppeal,
        case.appealFrom = c.appealFrom,
        case.appealOutcome = c.appealOutcome,
        case.courtLevel = c.courtLevel,
        case.jurisdiction = c.jurisdiction,
        case.importedAt = datetime()
  `, { cases: caseParams });
}

async function importArgumentsBatch(
  session: Session,
  args: { arg: any; citation: string }[]
): Promise<{ evidenceCount: number; formulationCount: number }> {
  let evidenceCount = 0;
  let formulationCount = 0;

  // Prepare argument params
  const argParams = args.map(({ arg, citation }) => ({
    argId: arg.id,
    citation,
    type: arg.type || 'unknown',
    party: arg.party || 'unknown',
    outcome: normalizeOutcome(arg.outcome),
    summary: (arg.summary || '').substring(0, 500),
    confidence: arg.confidence || 0,
    doctrine: normalizeDoctrine(arg.doctrine),
    statute: normalizeStatute(arg.statute),
    specificArgument: arg.specificArgument || null,
    paragraphRef: arg.paragraphRef || null,
    keyQuote: arg.keyQuote ? arg.keyQuote.substring(0, 500) : null,
    ratioText: arg.ratioText ? arg.ratioText.substring(0, 500) : null,
    isRatio: arg.isRatio || false,
    bindingPrinciple: arg.bindingPrinciple || null,
    isDissent: arg.isDissent || false,
    dissentingJudge: arg.dissentingJudge || null,
    majorityView: arg.majorityView || null,
    judicialParagraphRef: arg.judicialResponse?.paragraphRef || null,
    quotedReasoning: arg.judicialResponse?.quotedReasoning?.substring(0, 500) || null,
    judgeName: normalizeJudgeName(arg.judicialResponse?.judgeName),
    respondsTo: arg.respondsTo || null,
    exchangeSequence: arg.exchangeSequence || 1,
    counterParty: arg.counterParty || null,
    winningPhrase: arg.winningPhrase?.substring(0, 500) || null,
    whyEffective: arg.whyEffective?.substring(0, 500) || null,
    reasoningStyle: arg.judicialReasoning?.style || null,
    keyFactors: arg.judicialReasoning?.keyFactors || [],
    proportionalityApplied: arg.judicialReasoning?.proportionalityApplied || false,
    humanRightsConsidered: arg.judicialReasoning?.humanRightsConsidered || false,
    burdenBearer: arg.burden?.initialBearer || null,
    burdenStandard: arg.burden?.standard || null,
    burdenShifted: arg.burden?.shifted || false,
    burdenShiftReason: arg.burden?.shiftReason || null,
    damagesClaimed: arg.damages?.claimed || null,
    damagesAwarded: arg.damages?.awarded || null,
    damagesCategory: arg.damages?.category || null,
    damagesReduction: arg.damages?.reduction || null,
  }));

  // Batch create arguments
  await session.run(`
    UNWIND $args AS a
    MERGE (arg:Argument {id: a.argId})
    SET arg.type = a.type, arg.party = a.party, arg.outcome = a.outcome,
        arg.summary = a.summary, arg.confidence = a.confidence,
        arg.doctrine = a.doctrine, arg.statute = a.statute,
        arg.specificArgument = a.specificArgument,
        arg.paragraphRef = a.paragraphRef,
        arg.keyQuote = a.keyQuote, arg.ratioText = a.ratioText,
        arg.isRatio = a.isRatio, arg.bindingPrinciple = a.bindingPrinciple,
        arg.isDissent = a.isDissent, arg.dissentingJudge = a.dissentingJudge,
        arg.majorityView = a.majorityView,
        arg.judicialParagraphRef = a.judicialParagraphRef,
        arg.quotedReasoning = a.quotedReasoning,
        arg.respondsTo = a.respondsTo, arg.exchangeSequence = a.exchangeSequence,
        arg.counterParty = a.counterParty,
        arg.winningPhrase = a.winningPhrase, arg.whyEffective = a.whyEffective,
        arg.reasoningStyle = a.reasoningStyle, arg.keyFactors = a.keyFactors,
        arg.proportionalityApplied = a.proportionalityApplied,
        arg.humanRightsConsidered = a.humanRightsConsidered,
        arg.burdenBearer = a.burdenBearer, arg.burdenStandard = a.burdenStandard,
        arg.burdenShifted = a.burdenShifted, arg.burdenShiftReason = a.burdenShiftReason,
        arg.damagesClaimed = a.damagesClaimed, arg.damagesAwarded = a.damagesAwarded,
        arg.damagesCategory = a.damagesCategory, arg.damagesReduction = a.damagesReduction
    WITH arg, a
    MATCH (c:Case {neutralCitation: a.citation})
    MERGE (arg)-[:IN_CASE]->(c)
  `, { args: argParams });

  // Batch create Judge relationships
  const judgeArgs = argParams.filter(a => a.judgeName);
  if (judgeArgs.length > 0) {
    await session.run(`
      UNWIND $args AS a
      MERGE (j:Judge {name: a.judgeName})
      WITH j, a
      MATCH (arg:Argument {id: a.argId})
      MERGE (j)-[r:RESPONDED_TO]->(arg)
      SET r.outcome = a.outcome
    `, { args: judgeArgs });
  }

  // Batch create Doctrine relationships
  const doctrineArgs = argParams.filter(a => a.doctrine);
  if (doctrineArgs.length > 0) {
    await session.run(`
      UNWIND $args AS a
      MERGE (d:Doctrine {name: a.doctrine})
      WITH d, a
      MATCH (arg:Argument {id: a.argId})
      MERGE (arg)-[:APPLIES_DOCTRINE]->(d)
    `, { args: doctrineArgs });
  }

  // Batch create Statute relationships
  const statuteArgs = argParams.filter(a => a.statute);
  if (statuteArgs.length > 0) {
    await session.run(`
      UNWIND $args AS a
      MERGE (s:Statute {name: a.statute})
      WITH s, a
      MATCH (arg:Argument {id: a.argId})
      MERGE (arg)-[:CITES_STATUTE]->(s)
    `, { args: statuteArgs });
  }

  // Batch create Party relationships
  await session.run(`
    UNWIND $args AS a
    MERGE (p:Party {caseId: a.citation, type: a.party})
    WITH p, a
    MATCH (arg:Argument {id: a.argId})
    MERGE (p)-[:MAKES_ARGUMENT]->(arg)
  `, { args: argParams });

  // Create Evidence nodes
  const evidenceParams: any[] = [];
  for (const { arg } of args) {
    if (arg.evidence && arg.evidence.length > 0) {
      for (let i = 0; i < arg.evidence.length; i++) {
        const ev = arg.evidence[i];
        evidenceParams.push({
          evidenceId: `${arg.id}_ev${i}`,
          argId: arg.id,
          type: ev.type || 'unknown',
          description: (ev.description || '').substring(0, 500),
          weight: ev.weight || 'supporting',
          citation: ev.citation || null,
        });
        evidenceCount++;
      }
    }
  }

  if (evidenceParams.length > 0) {
    await session.run(`
      UNWIND $evidence AS e
      MERGE (ev:Evidence {id: e.evidenceId})
      SET ev.type = e.type, ev.description = e.description,
          ev.weight = e.weight, ev.citation = e.citation
      WITH ev, e
      MATCH (arg:Argument {id: e.argId})
      MERGE (arg)-[:SUPPORTED_BY]->(ev)
    `, { evidence: evidenceParams });
  }

  // Create WinningFormulation nodes
  const wfParams = args
    .filter(({ arg }) => arg.winningPhrase && normalizeOutcome(arg.outcome) === 'accepted')
    .map(({ arg }) => ({
      wfId: `wf_${arg.id}`,
      argId: arg.id,
      phrase: arg.winningPhrase.substring(0, 500),
      whyEffective: arg.whyEffective?.substring(0, 500) || null,
      argumentType: arg.type || 'unknown',
      doctrine: normalizeDoctrine(arg.doctrine),
    }));

  if (wfParams.length > 0) {
    await session.run(`
      UNWIND $wfs AS wf
      MERGE (w:WinningFormulation {id: wf.wfId})
      SET w.phrase = wf.phrase, w.whyEffective = wf.whyEffective,
          w.argumentType = wf.argumentType, w.doctrine = wf.doctrine
      WITH w, wf
      MATCH (arg:Argument {id: wf.argId})
      MERGE (arg)-[:USES_FORMULATION]->(w)
    `, { wfs: wfParams });
    formulationCount = wfParams.length;
  }

  return { evidenceCount, formulationCount };
}

async function importPrecedentsBatch(session: Session, cases: ExtractedCase[]): Promise<void> {
  const precedentParams: { citing: string; cited: string }[] = [];

  for (const c of cases) {
    if (c.casesCited && c.casesCited.length > 0) {
      for (const cited of c.casesCited) {
        if (cited.match(/\[\d{4}\]/)) {
          precedentParams.push({ citing: c.citation, cited });
        }
      }
    }
  }

  if (precedentParams.length > 0) {
    await session.run(`
      UNWIND $precedents AS p
      MERGE (cited:Case {neutralCitation: p.cited})
      WITH cited, p
      MATCH (citing:Case {neutralCitation: p.citing})
      MERGE (citing)-[:CITES_PRECEDENT]->(cited)
    `, { precedents: precedentParams });
  }
}

async function processFile(
  driver: Driver,
  filePath: string,
  progress: ImportProgress
): Promise<{ cases: number; arguments: number; evidence: number; formulations: number }> {
  const fileName = path.basename(filePath);
  console.log(`\n📁 Processing ${fileName}...`);

  const data: ExtractedCase[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  const validCases = data.filter(c => c.arguments && c.arguments.length > 0);

  let totalArgs = 0;
  let totalEvidence = 0;
  let totalFormulations = 0;

  // Process in batches
  const CASE_BATCH_SIZE = 50;

  for (let i = 0; i < validCases.length; i += CASE_BATCH_SIZE) {
    const session = driver.session();
    try {
      const caseBatch = validCases.slice(i, i + CASE_BATCH_SIZE);

      // Import cases
      await importCasesBatch(session, caseBatch);

      // Collect all arguments from this batch
      const argBatch: { arg: any; citation: string }[] = [];
      for (const c of caseBatch) {
        for (const arg of c.arguments) {
          if (arg.id) {
            argBatch.push({ arg, citation: c.citation });
          }
        }
      }

      // Import arguments in sub-batches
      for (let j = 0; j < argBatch.length; j += BATCH_SIZE) {
        const argSubBatch = argBatch.slice(j, j + BATCH_SIZE);
        const { evidenceCount, formulationCount } = await importArgumentsBatch(session, argSubBatch);
        totalEvidence += evidenceCount;
        totalFormulations += formulationCount;
      }

      totalArgs += argBatch.length;

      // Import precedents
      await importPrecedentsBatch(session, caseBatch);

      const pct = (((i + caseBatch.length) / validCases.length) * 100).toFixed(0);
      process.stdout.write(`\r   ${pct}% - ${i + caseBatch.length}/${validCases.length} cases, ${totalArgs} args`);

    } finally {
      await session.close();
    }
  }

  console.log(`\n   ✅ ${validCases.length} cases, ${totalArgs} arguments`);

  return {
    cases: validCases.length,
    arguments: totalArgs,
    evidence: totalEvidence,
    formulations: totalFormulations,
  };
}

async function main(): Promise<void> {
  const uri = process.env.NEO4J_URI || 'neo4j://127.0.0.1:7687';
  const username = process.env.NEO4J_USERNAME || 'neo4j';
  const password = process.env.NEO4J_PASSWORD || '';

  console.log('=== Neo4j Batch Import ===\n');
  console.log('🔌 Connecting to Neo4j...');
  console.log('   URI:', uri);

  const driver = neo4j.driver(uri, neo4j.auth.basic(username, password));

  // Test connection
  const testSession = driver.session();
  try {
    await testSession.run('RETURN 1');
    console.log('   ✅ Connected!\n');
  } catch (e: any) {
    console.error('   ❌ Connection failed:', e.message);
    console.error('\n   Make sure Neo4j is running:');
    console.error('   brew services start neo4j');
    process.exit(1);
  } finally {
    await testSession.close();
  }

  // Create schema
  const schemaSession = driver.session();
  try {
    await createSchema(schemaSession);
  } finally {
    await schemaSession.close();
  }

  // Load progress
  let progress = loadProgress();

  // Get all JSON files
  const files = fs.readdirSync(EXTRACTED_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => path.join(EXTRACTED_DIR, f))
    .sort();

  progress.totalFiles = files.length;
  console.log(`📂 Found ${files.length} files to import`);
  console.log(`   Already completed: ${progress.completedFiles.length}\n`);

  // Process each file
  for (const filePath of files) {
    const fileName = path.basename(filePath);

    // Skip completed files
    if (progress.completedFiles.includes(fileName)) {
      continue;
    }

    progress.currentFile = fileName;
    saveProgress(progress);

    try {
      const stats = await processFile(driver, filePath, progress);

      progress.totalCases += stats.cases;
      progress.totalArguments += stats.arguments;
      progress.totalEvidence += stats.evidence;
      progress.totalFormulations += stats.formulations;
      progress.completedFiles.push(fileName);
      progress.currentFile = null;
      saveProgress(progress);

    } catch (e: any) {
      console.error(`\n   ❌ Error processing ${fileName}:`, e.message);
      // Continue with next file
    }
  }

  // Final stats
  console.log('\n\n=== Import Complete ===');
  console.log(`   Files processed: ${progress.completedFiles.length}/${progress.totalFiles}`);
  console.log(`   Cases: ${progress.totalCases.toLocaleString()}`);
  console.log(`   Arguments: ${progress.totalArguments.toLocaleString()}`);
  console.log(`   Evidence nodes: ${progress.totalEvidence.toLocaleString()}`);
  console.log(`   WinningFormulation nodes: ${progress.totalFormulations.toLocaleString()}`);

  // Query actual counts from Neo4j
  const statsSession = driver.session();
  try {
    console.log('\n📊 Neo4j Database Stats:');

    const counts = await statsSession.run(`
      MATCH (c:Case) WITH count(c) as cases
      MATCH (a:Argument) WITH cases, count(a) as args
      MATCH (j:Judge) WITH cases, args, count(j) as judges
      MATCH (d:Doctrine) WITH cases, args, judges, count(d) as doctrines
      MATCH (s:Statute) WITH cases, args, judges, doctrines, count(s) as statutes
      MATCH (e:Evidence) WITH cases, args, judges, doctrines, statutes, count(e) as evidence
      MATCH (wf:WinningFormulation)
      RETURN cases, args, judges, doctrines, statutes, evidence, count(wf) as formulations
    `);

    const r = counts.records[0];
    console.log(`   Cases: ${r.get('cases').toNumber().toLocaleString()}`);
    console.log(`   Arguments: ${r.get('args').toNumber().toLocaleString()}`);
    console.log(`   Judges: ${r.get('judges').toNumber().toLocaleString()}`);
    console.log(`   Doctrines: ${r.get('doctrines').toNumber().toLocaleString()}`);
    console.log(`   Statutes: ${r.get('statutes').toNumber().toLocaleString()}`);
    console.log(`   Evidence: ${r.get('evidence').toNumber().toLocaleString()}`);
    console.log(`   WinningFormulations: ${r.get('formulations').toNumber().toLocaleString()}`);

    const relCounts = await statsSession.run(`
      MATCH ()-[r:IN_CASE]->() WITH count(r) as inCase
      MATCH ()-[r:RESPONDED_TO]->() WITH inCase, count(r) as respondedTo
      MATCH ()-[r:APPLIES_DOCTRINE]->() WITH inCase, respondedTo, count(r) as appliesDoctrine
      MATCH ()-[r:CITES_STATUTE]->() WITH inCase, respondedTo, appliesDoctrine, count(r) as citesStatute
      MATCH ()-[r:CITES_PRECEDENT]->() WITH inCase, respondedTo, appliesDoctrine, citesStatute, count(r) as citesPrecedent
      MATCH ()-[r:SUPPORTED_BY]->() WITH inCase, respondedTo, appliesDoctrine, citesStatute, citesPrecedent, count(r) as supportedBy
      MATCH ()-[r:USES_FORMULATION]->()
      RETURN inCase, respondedTo, appliesDoctrine, citesStatute, citesPrecedent, supportedBy, count(r) as usesFormulation
    `);

    const rr = relCounts.records[0];
    console.log('\n   Relationships:');
    console.log(`   IN_CASE: ${rr.get('inCase').toNumber().toLocaleString()}`);
    console.log(`   RESPONDED_TO: ${rr.get('respondedTo').toNumber().toLocaleString()}`);
    console.log(`   APPLIES_DOCTRINE: ${rr.get('appliesDoctrine').toNumber().toLocaleString()}`);
    console.log(`   CITES_STATUTE: ${rr.get('citesStatute').toNumber().toLocaleString()}`);
    console.log(`   CITES_PRECEDENT: ${rr.get('citesPrecedent').toNumber().toLocaleString()}`);
    console.log(`   SUPPORTED_BY: ${rr.get('supportedBy').toNumber().toLocaleString()}`);
    console.log(`   USES_FORMULATION: ${rr.get('usesFormulation').toNumber().toLocaleString()}`);

  } finally {
    await statsSession.close();
  }

  await driver.close();
  console.log('\n✅ Done!');
}

main().catch(err => {
  console.error('Import failed:', err);
  process.exit(1);
});
