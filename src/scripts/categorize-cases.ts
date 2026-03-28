/**
 * Categorize all cases by legal topic/area
 * Adds topic classification to cases and creates Topic nodes
 */

import neo4j, { Driver, Session } from 'neo4j-driver';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// Legal topic definitions with keywords and patterns
const LEGAL_TOPICS = {
  'Criminal Law': {
    keywords: [
      'murder', 'manslaughter', 'assault', 'robbery', 'theft', 'burglary', 'fraud',
      'drug', 'trafficking', 'sentence', 'sentencing', 'conviction', 'guilty',
      'prosecution', 'defendant', 'criminal', 'offence', 'offense', 'prison',
      'custody', 'bail', 'trial', 'jury', 'indictment', 'conspiracy', 'firearms',
      'violence', 'rape', 'sexual', 'abuse', 'arson', 'gbh', 'abh', 'wounding'
    ],
    courtPatterns: ['Criminal', 'Crown Court'],
    weight: 1.0
  },
  'Family Law': {
    keywords: [
      'child', 'children', 'custody', 'contact', 'residence', 'adoption',
      'divorce', 'marriage', 'matrimonial', 'ancillary', 'maintenance', 'alimony',
      'family', 'parental', 'guardian', 'welfare', 'care order', 'child protection',
      'domestic', 'cohabit', 'spouse', 'husband', 'wife', 'minor', 'paternity'
    ],
    courtPatterns: ['Family'],
    weight: 1.0
  },
  'Immigration & Asylum': {
    keywords: [
      'immigration', 'asylum', 'refugee', 'deportation', 'removal', 'visa',
      'entry clearance', 'leave to remain', 'indefinite leave', 'home office',
      'border', 'nationality', 'citizenship', 'stateless', 'humanitarian',
      'persecution', 'article 3', 'return', 'immigrant', 'migrant'
    ],
    courtPatterns: ['Immigration', 'Upper Tribunal'],
    weight: 1.0
  },
  'Employment Law': {
    keywords: [
      'employment', 'employer', 'employee', 'dismissal', 'unfair dismissal',
      'redundancy', 'discrimination', 'workplace', 'contract of employment',
      'tribunal', 'wages', 'salary', 'working time', 'maternity', 'paternity',
      'whistleblowing', 'harassment', 'bullying', 'trade union', 'strike'
    ],
    courtPatterns: ['Employment'],
    weight: 1.0
  },
  'Contract Law': {
    keywords: [
      'contract', 'breach', 'agreement', 'performance', 'consideration',
      'terms', 'conditions', 'warranty', 'guarantee', 'misrepresentation',
      'rescission', 'damages', 'specific performance', 'frustration',
      'formation', 'offer', 'acceptance', 'privity', 'variation'
    ],
    courtPatterns: [],
    weight: 0.8
  },
  'Tort & Negligence': {
    keywords: [
      'negligence', 'duty of care', 'breach of duty', 'causation', 'damages',
      'personal injury', 'clinical negligence', 'medical negligence',
      'professional negligence', 'occupiers liability', 'nuisance', 'trespass',
      'defamation', 'libel', 'slander', 'vicarious liability', 'contributory'
    ],
    courtPatterns: [],
    weight: 0.8
  },
  'Administrative & Public Law': {
    keywords: [
      'judicial review', 'wednesbury', 'unreasonable', 'proportionality',
      'legitimate expectation', 'natural justice', 'procedural fairness',
      'ultra vires', 'public authority', 'local authority', 'council',
      'minister', 'secretary of state', 'decision', 'policy', 'discretion',
      'human rights', 'article', 'echr', 'convention'
    ],
    courtPatterns: ['Administrative', 'Divisional'],
    weight: 1.0
  },
  'Property & Land Law': {
    keywords: [
      'property', 'land', 'lease', 'landlord', 'tenant', 'tenancy', 'rent',
      'mortgage', 'conveyancing', 'easement', 'covenant', 'freehold', 'leasehold',
      'possession', 'eviction', 'adverse possession', 'boundary', 'planning',
      'development', 'construction', 'real estate', 'estate'
    ],
    courtPatterns: ['Chancery', 'Lands'],
    weight: 0.9
  },
  'Commercial Law': {
    keywords: [
      'commercial', 'business', 'company', 'corporate', 'shareholder', 'director',
      'insolvency', 'bankruptcy', 'liquidation', 'administration', 'winding up',
      'partnership', 'joint venture', 'merger', 'acquisition', 'securities',
      'banking', 'finance', 'loan', 'credit', 'guarantee', 'sale of goods'
    ],
    courtPatterns: ['Commercial', 'Companies', 'Chancery'],
    weight: 0.9
  },
  'Intellectual Property': {
    keywords: [
      'patent', 'trademark', 'trade mark', 'copyright', 'design', 'intellectual property',
      'infringement', 'passing off', 'confidential information', 'trade secret',
      'licensing', 'royalty', 'invention', 'brand', 'software', 'database'
    ],
    courtPatterns: ['Patents', 'Intellectual Property'],
    weight: 1.0
  },
  'Tax Law': {
    keywords: [
      'tax', 'taxation', 'revenue', 'hmrc', 'vat', 'income tax', 'corporation tax',
      'capital gains', 'inheritance tax', 'stamp duty', 'customs', 'excise',
      'avoidance', 'evasion', 'assessment', 'appeal', 'tribunal'
    ],
    courtPatterns: ['Tax', 'First-tier Tribunal'],
    weight: 1.0
  },
  'Personal Injury': {
    keywords: [
      'personal injury', 'accident', 'injury', 'injuries', 'compensation',
      'damages', 'claimant', 'road traffic', 'workplace accident', 'slip',
      'trip', 'fall', 'medical', 'disability', 'loss of earnings', 'quantum'
    ],
    courtPatterns: [],
    weight: 0.9
  },
  'Constitutional Law': {
    keywords: [
      'constitutional', 'parliament', 'sovereignty', 'devolution', 'scotland',
      'wales', 'northern ireland', 'royal prerogative', 'separation of powers',
      'supreme court', 'house of lords', 'legislation', 'statute', 'act'
    ],
    courtPatterns: ['Supreme Court'],
    weight: 0.7
  },
  'Environmental Law': {
    keywords: [
      'environmental', 'environment', 'pollution', 'waste', 'planning',
      'conservation', 'wildlife', 'climate', 'emissions', 'contamination',
      'environmental impact', 'sustainability', 'renewable', 'energy'
    ],
    courtPatterns: [],
    weight: 0.9
  },
  'Healthcare & Medical': {
    keywords: [
      'nhs', 'hospital', 'medical', 'clinical', 'patient', 'doctor', 'treatment',
      'mental health', 'capacity', 'consent', 'care', 'health', 'diagnosis',
      'surgery', 'nursing', 'pharmaceutical', 'medicine'
    ],
    courtPatterns: [],
    weight: 0.8
  }
};

class CaseCategorizor {
  private driver: Driver;

  constructor() {
    this.driver = neo4j.driver(
      process.env.NEO4J_URI || 'neo4j://127.0.0.1:7687',
      neo4j.auth.basic(
        process.env.NEO4J_USERNAME || 'neo4j',
        process.env.NEO4J_PASSWORD || 'password123'
      )
    );
  }

  private categorizeText(text: string, court: string | null): { topic: string; score: number }[] {
    const lowerText = (text || '').toLowerCase();
    const lowerCourt = (court || '').toLowerCase();
    const scores: { topic: string; score: number }[] = [];

    for (const [topic, config] of Object.entries(LEGAL_TOPICS)) {
      let score = 0;

      // Check keywords
      for (const keyword of config.keywords) {
        if (lowerText.includes(keyword.toLowerCase())) {
          score += 1;
        }
      }

      // Check court patterns
      for (const pattern of config.courtPatterns) {
        if (lowerCourt.includes(pattern.toLowerCase())) {
          score += 3; // Court match is strong indicator
        }
      }

      if (score > 0) {
        scores.push({ topic, score: score * config.weight });
      }
    }

    // Sort by score descending
    return scores.sort((a, b) => b.score - a.score);
  }

  async createTopicNodes(session: Session): Promise<void> {
    console.log('Creating Topic nodes...');

    for (const topic of Object.keys(LEGAL_TOPICS)) {
      await session.run(`
        MERGE (t:Topic {name: $name})
        SET t.description = $description
      `, {
        name: topic,
        description: `Legal cases related to ${topic}`
      });
    }

    console.log(`Created ${Object.keys(LEGAL_TOPICS).length} Topic nodes`);
  }

  async categorizeCases(): Promise<void> {
    const session = this.driver.session();

    try {
      // Create Topic nodes first
      await this.createTopicNodes(session);

      // Get total count
      const countResult = await session.run('MATCH (c:Case) RETURN count(c) as total');
      const total = countResult.records[0].get('total').toNumber();
      console.log(`\nCategorizing ${total} cases...`);

      const batchSize = 1000;
      let processed = 0;
      let categorized = 0;

      while (processed < total) {
        // Get batch of cases with their arguments
        const batch = await session.run(`
          MATCH (c:Case)
          OPTIONAL MATCH (a:Argument)-[:IN_CASE]->(c)
          WITH c, collect(a.specificArgument)[0..3] as args
          SKIP $skip LIMIT $limit
          RETURN c.neutralCitation as citation,
                 c.caseName as name,
                 c.court as court,
                 args
        `, { skip: neo4j.int(processed), limit: neo4j.int(batchSize) });

        // Process each case
        for (const record of batch.records) {
          const citation = record.get('citation');
          const name = record.get('name') || '';
          const court = record.get('court') || '';
          const args = record.get('args') || [];

          // Combine text for categorization
          const combinedText = [name, ...args].join(' ');
          const categories = this.categorizeText(combinedText, court);

          if (categories.length > 0 && citation) {
            // Get top 2 categories
            const primaryTopic = categories[0].topic;
            const secondaryTopic = categories.length > 1 ? categories[1].topic : null;

            // Update case with topics
            await session.run(`
              MATCH (c:Case {neutralCitation: $citation})
              SET c.primaryTopic = $primaryTopic,
                  c.secondaryTopic = $secondaryTopic,
                  c.topicScore = $score
              WITH c
              MATCH (t:Topic {name: $primaryTopic})
              MERGE (c)-[:HAS_TOPIC]->(t)
            `, {
              citation,
              primaryTopic,
              secondaryTopic,
              score: categories[0].score
            });

            categorized++;
          }
        }

        processed += batch.records.length;
        const pct = ((processed / total) * 100).toFixed(1);
        process.stdout.write(`\rProgress: ${processed}/${total} (${pct}%) - Categorized: ${categorized}`);
      }

      console.log('\n\nCategorization complete!');

      // Print statistics
      const stats = await session.run(`
        MATCH (c:Case)
        WHERE c.primaryTopic IS NOT NULL
        RETURN c.primaryTopic as topic, count(*) as count
        ORDER BY count DESC
      `);

      console.log('\nTopic distribution:');
      stats.records.forEach(r => {
        console.log(`  ${r.get('topic')}: ${r.get('count').toNumber()}`);
      });

      // Count uncategorized
      const uncategorized = await session.run(`
        MATCH (c:Case)
        WHERE c.primaryTopic IS NULL
        RETURN count(c) as count
      `);
      console.log(`\nUncategorized: ${uncategorized.records[0].get('count').toNumber()}`);

    } finally {
      await session.close();
    }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }
}

async function main() {
  console.log('╔════════════════════════════════════════════════════════════╗');
  console.log('║       LexNovus UK - Case Topic Categorization              ║');
  console.log('╚════════════════════════════════════════════════════════════╝\n');

  const categorizer = new CaseCategorizor();

  try {
    await categorizer.categorizeCases();
  } finally {
    await categorizer.close();
  }
}

main().catch(console.error);
