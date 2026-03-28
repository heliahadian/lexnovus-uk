#!/usr/bin/env ts-node

/**
 * UK Legal GraphRAG Extractor
 * Uses Neo4j GraphRAG to extract legal intelligence from UK court cases
 * Optimized for legal reasoning, precedents, and judge behavior analysis
 */

import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { Logger } from '../utils/logger';

dotenv.config();

class UKLegalGraphRAGExtractor {
  private logger: Logger;
  private tempDir: string;

  constructor() {
    this.logger = new Logger('LegalGraphRAG');
    this.tempDir = path.join(process.cwd(), 'temp');
    
    // Ensure temp directory exists
    if (!fs.existsSync(this.tempDir)) {
      fs.mkdirSync(this.tempDir, { recursive: true });
    }
  }

  /**
   * Convert XML case to text format for GraphRAG processing
   */
  convertXMLToText(xmlPath: string): string {
    const xmlContent = fs.readFileSync(xmlPath, 'utf-8');
    
    // Extract structured legal content
    let textContent = '';
    
    // Extract case metadata with enhanced court information
    const caseNameMatch = xmlContent.match(/<FRBRname value="([^"]+)"/);
    const dateMatch = xmlContent.match(/<FRBRdate date="([^"]+)" name="judgment"/);
    const courtMatch = xmlContent.match(/<uk:cite>\[([^\]]+)\]/);
    
    if (caseNameMatch) textContent += `CASE_NAME: ${caseNameMatch[1]}\n\n`;
    if (courtMatch) {
      const citation = courtMatch[1];
      textContent += `NEUTRAL_CITATION: [${citation}]\n`;
      
      // Extract court code and convert to full name
      const courtCode = citation.match(/\b(UKSC|UKPC|EWCA|EWHC|EWFC|UKUT|UKFTT)\b/i);
      if (courtCode) {
        const courtNames = {
          'UKSC': 'UK Supreme Court',
          'UKPC': 'UK Privy Council', 
          'EWCA': 'Court of Appeal of England and Wales',
          'EWHC': 'High Court of England and Wales',
          'EWFC': 'Family Court of England and Wales',
          'UKUT': 'Upper Tribunal',
          'UKFTT': 'First-tier Tribunal'
        };
        const fullCourtName = courtNames[courtCode[0].toUpperCase()] || courtCode[0];
        textContent += `COURT: ${fullCourtName}\n`;
        textContent += `COURT_CODE: ${courtCode[0].toUpperCase()}\n`;
      }
    }
    if (dateMatch) textContent += `JUDGMENT_DATE: ${dateMatch[1]}\n\n`;
    
    // Extract judge information
    const judgeMatches = xmlContent.match(/<TLCPerson[^>]*showAs="([^"]*JUSTICE[^"]*)"[^>]*\/>/g);
    if (judgeMatches) {
      textContent += 'JUDGES:\n';
      judgeMatches.forEach(match => {
        const judgeMatch = match.match(/showAs="([^"]+)"/);
        if (judgeMatch) textContent += `- ${judgeMatch[1]}\n`;
      });
      textContent += '\n';
    }

    // Extract legal citations to other cases
    const citationPatterns = [
      /\[(\d{4})\]\s+(UKSC|UKPC|EWCA|EWHC|EWFC)\s+[A-Za-z]*\s*\d+/g,
      /\(\d{4}\)\s+\d+\s+[A-Z]+\s+\d+/g,
      /R\s+v\s+[A-Z][a-zA-Z\s]+/g
    ];
    
    let allCitations = new Set<string>();
    citationPatterns.forEach(pattern => {
      const matches = xmlContent.match(pattern);
      if (matches) {
        matches.forEach(match => allCitations.add(match.trim()));
      }
    });
    
    if (allCitations.size > 0) {
      textContent += 'CITED_CASES:\n';
      Array.from(allCitations).slice(0, 10).forEach(citation => {
        textContent += `- ${citation}\n`;
      });
      textContent += '\n';
    }

    // Extract statutory references
    const statutePatterns = [
      /\b\d{4}\s+Act\b/g,
      /\bs\.\s*\d+[A-Za-z]?\b/g,
      /\bsection\s+\d+[A-Za-z]?\b/gi,
      /\bArticle\s+\d+/gi
    ];
    
    let allStatutes = new Set<string>();
    statutePatterns.forEach(pattern => {
      const matches = xmlContent.match(pattern);
      if (matches) {
        matches.forEach(match => allStatutes.add(match.trim()));
      }
    });
    
    if (allStatutes.size > 0) {
      textContent += 'STATUTORY_REFERENCES:\n';
      Array.from(allStatutes).slice(0, 10).forEach(statute => {
        textContent += `- ${statute}\n`;
      });
      textContent += '\n';
    }

    // Extract legal arguments and reasoning keywords
    const legalKeywords = [
      'appellant argues', 'respondent argues', 'submission', 'contends',
      'held that', 'ratio decidendi', 'obiter dicta', 'precedent',
      'distinguishable', 'overrule', 'appeal allowed', 'appeal dismissed',
      'jurisdiction', 'burden of proof', 'standard of proof',
      'negligence', 'breach of duty', 'causation', 'damages'
    ];
    
    let foundKeywords = new Set<string>();
    legalKeywords.forEach(keyword => {
      const regex = new RegExp(keyword, 'gi');
      if (regex.test(xmlContent)) {
        foundKeywords.add(keyword);
      }
    });
    
    if (foundKeywords.size > 0) {
      textContent += 'LEGAL_CONCEPTS:\n';
      Array.from(foundKeywords).forEach(concept => {
        textContent += `- ${concept}\n`;
      });
      textContent += '\n';
    }
    
    // Extract legal content from paragraphs
    const paragraphMatches = xmlContent.match(/<paragraph[^>]*>.*?<\/paragraph>/gs);
    if (paragraphMatches) {
      textContent += 'JUDGMENT:\n\n';
      
      paragraphMatches.forEach((paragraph, index) => {
        // Extract paragraph number
        const numMatch = paragraph.match(/<num>(\d+)\.<\/num>/);
        const num = numMatch ? numMatch[1] : (index + 1).toString();
        
        // Extract text content, removing HTML tags
        let paragraphText = paragraph
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
          
        if (paragraphText && paragraphText.length > 20) {
          textContent += `[${num}] ${paragraphText}\n\n`;
        }
      });
    }
    
    return textContent;
  }

  /**
   * Create UK legal-specific schema for GraphRAG
   */
  createLegalSchema(): string {
    return `
# UK Legal Knowledge Graph Schema

## Legal Entities

LEGAL_ENTITIES = [
    {"label": "Case", "description": "UK court case with citation and legal significance"},
    {"label": "Judge", "description": "UK judge with title (Lord Justice, Justice, etc) making legal decisions"},
    {"label": "LegalCitation", "description": "Reference to another case as legal authority with neutral citation"},
    {"label": "Statute", "description": "UK statute or statutory instrument with year and section references"},
    {"label": "LegalArgument", "description": "Legal argument, submission, or contention made in court"},
    {"label": "LegalConcept", "description": "Legal principle, doctrine, or concept like negligence, burden of proof, etc"},
    {"label": "Party", "description": "Legal party: appellant, respondent, claimant, defendant"},
    {"label": "CourtDecision", "description": "Court's decision: appeal allowed/dismissed, judgment given, etc"}
]

## Legal Relationships

LEGAL_RELATIONS = [
    {"label": "DECIDED_BY", "description": "Case decided by judge",
     "properties": [
       {"name": "role", "type": "STRING"},
       {"name": "judgment_date", "type": "DATE"}
     ]},
    {"label": "HEARD_IN", "description": "Case heard in specific court"},
    {"label": "CITES_PRECEDENT", "description": "Case cites another case as authority",
     "properties": [
       {"name": "citation_type", "type": "STRING"},
       {"name": "binding", "type": "BOOLEAN"}
     ]},
    {"label": "APPLIES_PRINCIPLE", "description": "Case applies legal principle"},
    {"label": "ESTABLISHES_PRINCIPLE", "description": "Case establishes new legal principle"},
    {"label": "CITES_STATUTE", "description": "Case cites statutory provision",
     "properties": [
       {"name": "section", "type": "STRING"},
       {"name": "interpretation", "type": "STRING"}
     ]},
    {"label": "MAKES_ARGUMENT", "description": "Party makes legal argument"},
    {"label": "RESPONDS_TO", "description": "Argument responds to another argument"},
    {"label": "INVOLVES_PARTY", "description": "Case involves legal party"},
    {"label": "APPEALS_FROM", "description": "Case is appeal from lower court",
     "properties": [
       {"name": "outcome", "type": "STRING"},
       {"name": "grounds", "type": "STRING"}
     ]},
    {"label": "DISTINGUISHES", "description": "Case distinguishes from precedent"},
    {"label": "OVERRULES", "description": "Case overrules previous authority",
     "properties": [
       {"name": "extent", "type": "STRING"}
     ]},
    {"label": "ADDRESSES_ISSUE", "description": "Case addresses legal issue"},
    {"label": "GRANTS_REMEDY", "description": "Case grants specific remedy"}
]

## UK-Specific Legal Context

POTENTIAL_SCHEMA = [
    ("Case", "DECIDED_BY", "Judge"),
    ("Case", "HEARD_IN", "Court"),
    ("Case", "CITES_PRECEDENT", "PrecedentCase"),
    ("Case", "APPLIES_PRINCIPLE", "LegalPrinciple"),
    ("Case", "CITES_STATUTE", "Statute"),
    ("Party", "MAKES_ARGUMENT", "LegalArgument"),
    ("LegalArgument", "RESPONDS_TO", "LegalArgument"),
    ("Judge", "APPLIES_PRINCIPLE", "LegalPrinciple"),
    ("Court", "FOLLOWS_PRECEDENT", "PrecedentCase"),
    ("Case", "APPEALS_FROM", "Case"),
    ("Case", "DISTINGUISHES", "PrecedentCase"),
    ("LegalIssue", "RESOLVED_BY", "LegalPrinciple")
]
`;
  }

  /**
   * Create Python GraphRAG script for legal processing
   */
  createGraphRAGScript(): string {
    return `
import asyncio
import os
from neo4j import GraphDatabase
from neo4j_graphrag.experimental.pipeline.kg_builder import SimpleKGPipeline
from neo4j_graphrag.llm.openai_llm import OpenAILLM
from neo4j_graphrag.embeddings.openai import OpenAIEmbeddings

# Enhanced UK Legal Knowledge Graph Schema
LEGAL_ENTITIES = [
    {"label": "Case", "description": "UK court case with neutral citation, case name, and legal significance"},
    {"label": "Court", "description": "UK court with full name and court code (EWCA, EWHC, etc)"},
    {"label": "Judge", "description": "UK judge making legal decisions", 
     "properties": [
       {"name": "court", "type": "STRING"},
       {"name": "seniority", "type": "STRING"}
     ]},
    {"label": "Court", "description": "UK court in the judicial hierarchy",
     "properties": [
       {"name": "level", "type": "INTEGER"},
       {"name": "jurisdiction", "type": "STRING"}
     ]},
    {"label": "LegalPrinciple", "description": "Legal rule, doctrine, or principle established or applied"},
    {"label": "Statute", "description": "Act of Parliament or statutory instrument",
     "properties": [
       {"name": "year", "type": "INTEGER"}
     ]},
    {"label": "LegalArgument", "description": "Argument presented by counsel or reasoning by judge",
     "properties": [
       {"name": "argument_type", "type": "STRING"},
       {"name": "success", "type": "BOOLEAN"}
     ]},
    {"label": "Party", "description": "Claimant, defendant, appellant, or respondent"},
    {"label": "PrecedentCase", "description": "Previous case cited as legal authority"},
    {"label": "LegalIssue", "description": "Question of law to be determined"}
]

LEGAL_RELATIONS = [
    {"label": "DECIDED_BY", "description": "Case decided by judge"},
    {"label": "HEARD_IN", "description": "Case heard in specific court"},
    {"label": "CITES_PRECEDENT", "description": "Case cites another case as authority",
     "properties": [
       {"name": "binding", "type": "BOOLEAN"}
     ]},
    {"label": "APPLIES_PRINCIPLE", "description": "Case applies legal principle"},
    {"label": "CITES_STATUTE", "description": "Case cites statutory provision"},
    {"label": "MAKES_ARGUMENT", "description": "Party makes legal argument"},
    {"label": "INVOLVES_PARTY", "description": "Case involves legal party"},
    {"label": "APPEALS_FROM", "description": "Case is appeal from lower court"},
    {"label": "DISTINGUISHES", "description": "Case distinguishes from precedent"},
    {"label": "ADDRESSES_ISSUE", "description": "Case addresses legal issue"}
]

POTENTIAL_SCHEMA = [
    ("Case", "DECIDED_BY", "Judge"),
    ("Case", "HEARD_IN", "Court"),
    ("Case", "CITES_PRECEDENT", "PrecedentCase"),
    ("Case", "APPLIES_PRINCIPLE", "LegalPrinciple"),
    ("Case", "CITES_STATUTE", "Statute"),
    ("Party", "MAKES_ARGUMENT", "LegalArgument"),
    ("Judge", "APPLIES_PRINCIPLE", "LegalPrinciple"),
    ("Case", "APPEALS_FROM", "Case")
]

async def process_legal_document(file_path: str, neo4j_driver, llm, embedder):
    """Process a single legal document with GraphRAG"""
    
    print(f"Processing legal document: {file_path}")
    
    # Create simplified KG builder (basic entities and relations)
    kg_builder = SimpleKGPipeline(
        llm=llm,
        driver=neo4j_driver,
        embedder=embedder,
        from_pdf=False  # We're providing preprocessed text
    )
    
    try:
        # Read the text content from file
        with open(file_path, 'r', encoding='utf-8') as f:
            text_content = f.read()
        
        # Process with text content instead of file path
        await kg_builder.run_async(text=text_content)
        print(f"✅ Successfully processed: {file_path}")
        return True
    except Exception as e:
        print(f"❌ Failed to process {file_path}: {str(e)}")
        return False

async def main():
    import sys
    
    if len(sys.argv) != 2:
        print("Usage: python legal_graphrag.py <text_file_path>")
        sys.exit(1)
        
    text_file = sys.argv[1]
    
    # Neo4j connection
    neo4j_uri = os.getenv('NEO4J_URI', 'bolt://localhost:7687')
    neo4j_user = os.getenv('NEO4J_USERNAME', 'neo4j')
    neo4j_password = os.getenv('NEO4J_PASSWORD', 'password')
    
    driver = GraphDatabase.driver(neo4j_uri, auth=(neo4j_user, neo4j_password))
    
    # OpenAI setup
    openai_api_key = os.getenv('OPENAI_API_KEY')
    if not openai_api_key:
        print("❌ OPENAI_API_KEY not set")
        sys.exit(1)
    
    # Use GPT-4 for legal reasoning extraction
    llm = OpenAILLM(
        model_name="gpt-4o-mini",  # Cost-effective for large volume
        api_key=openai_api_key,
        model_params={
            "temperature": 0.1,  # Low temperature for factual legal extraction
            "max_tokens": 4000
        }
    )
    
    # Embeddings for semantic search
    embedder = OpenAIEmbeddings(
        model="text-embedding-3-small",  # Cost-effective embeddings
        api_key=openai_api_key
    )
    
    try:
        success = await process_legal_document(text_file, driver, llm, embedder)
        if success:
            print("🎉 Legal knowledge extraction completed!")
        else:
            print("❌ Legal knowledge extraction failed")
            sys.exit(1)
    finally:
        driver.close()

if __name__ == "__main__":
    asyncio.run(main())
`;
  }

  /**
   * Process a single legal case with GraphRAG
   */
  async processLegalCase(xmlPath: string): Promise<boolean> {
    try {
      this.logger.info(`📖 Processing case: ${path.basename(xmlPath)}`);
      
      // Convert XML to structured text
      const textContent = this.convertXMLToText(xmlPath);
      
      // Save to temporary text file
      const textFileName = path.basename(xmlPath, '.xml') + '.txt';
      const textFilePath = path.join(this.tempDir, textFileName);
      fs.writeFileSync(textFilePath, textContent);
      
      // Create Python GraphRAG script
      const pythonScript = this.createGraphRAGScript();
      const scriptPath = path.join(this.tempDir, 'legal_graphrag.py');
      fs.writeFileSync(scriptPath, pythonScript);
      
      // Run Python GraphRAG processing
      return new Promise((resolve, reject) => {
        const python = spawn('python', [scriptPath, textFilePath], {
          env: {
            ...process.env,
            NEO4J_URI: process.env.NEO4J_URI || '',
            NEO4J_USERNAME: process.env.NEO4J_USERNAME || '',
            NEO4J_PASSWORD: process.env.NEO4J_PASSWORD || '',
            OPENAI_API_KEY: process.env.OPENAI_API_KEY || ''
          },
          stdio: 'pipe'
        });
        
        let output = '';
        let errorOutput = '';
        
        python.stdout?.on('data', (data) => {
          const text = data.toString();
          output += text;
          if (text.includes('✅') || text.includes('❌')) {
            this.logger.info(text.trim());
          }
        });
        
        python.stderr?.on('data', (data) => {
          errorOutput += data.toString();
        });
        
        python.on('close', (code) => {
          // Keep temp files for debugging
          // try {
          //   fs.unlinkSync(textFilePath);
          // } catch {}
          
          if (code === 0) {
            this.logger.info(`   ✅ GraphRAG extraction successful`);
            resolve(true);
          } else {
            this.logger.error(`   ❌ GraphRAG extraction failed (code ${code})`);
            this.logger.error(`   Full error output: ${errorOutput}`);
            this.logger.info(`   Python script saved at: ${scriptPath}`);
            this.logger.info(`   Text file saved at: ${textFilePath}`);
            resolve(false);
          }
        });
        
        python.on('error', (error) => {
          this.logger.error(`   ❌ Python process error: ${error.message}`);
          resolve(false);
        });
      });
      
    } catch (error) {
      this.logger.error(`Failed to process ${xmlPath}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return false;
    }
  }

  /**
   * Test GraphRAG with sample cases
   */
  async testWithSampleCases(sampleCount: number = 10): Promise<void> {
    this.logger.info('🧪 Testing UK Legal GraphRAG Extraction');
    this.logger.info('======================================');
    
    // Check prerequisites
    if (!process.env.OPENAI_API_KEY) {
      this.logger.error('❌ OPENAI_API_KEY not set');
      return;
    }
    
    try {
      // Find sample XML files
      const rulingsDir = path.join(process.cwd(), 'rulings', 'smart-parallel-download');
      const subdirs = fs.readdirSync(rulingsDir, { withFileTypes: true })
        .filter(dirent => dirent.isDirectory())
        .map(dirent => dirent.name)
        .filter(name => name.startsWith('pages-'))
        .slice(0, 2); // Just first 2 directories
        
      let xmlFiles: string[] = [];
      for (const subdir of subdirs) {
        const subdirPath = path.join(rulingsDir, subdir);
        const files = fs.readdirSync(subdirPath)
          .filter(file => file.endsWith('.xml'))
          .map(file => path.join(subdirPath, file))
          .slice(0, Math.ceil(sampleCount / subdirs.length));
        xmlFiles.push(...files);
        
        if (xmlFiles.length >= sampleCount) break;
      }
      
      xmlFiles = xmlFiles.slice(0, sampleCount);
      
      this.logger.info(`📂 Found ${xmlFiles.length} sample cases for testing`);
      
      let successCount = 0;
      const startTime = Date.now();
      
      // Process each case
      for (let i = 0; i < xmlFiles.length; i++) {
        const xmlFile = xmlFiles[i];
        this.logger.info(`\\n🔄 Processing ${i + 1}/${xmlFiles.length}: ${path.basename(xmlFile)}`);
        
        const success = await this.processLegalCase(xmlFile);
        if (success) {
          successCount++;
        }
        
        // Progress update
        const progress = ((i + 1) / xmlFiles.length * 100).toFixed(1);
        this.logger.info(`   Progress: ${progress}% (${successCount}/${i + 1} successful)`);
      }
      
      // Results summary
      const duration = (Date.now() - startTime) / 1000;
      const avgTime = duration / xmlFiles.length;
      
      this.logger.info('');
      this.logger.info('📊 LEGAL GRAPHRAG TEST RESULTS');
      this.logger.info('===============================');
      this.logger.info(`Processed: ${xmlFiles.length} cases`);
      this.logger.info(`Successful: ${successCount} cases`);
      this.logger.info(`Success Rate: ${(successCount / xmlFiles.length * 100).toFixed(1)}%`);
      this.logger.info(`Total Time: ${duration.toFixed(1)}s`);
      this.logger.info(`Avg Time per Case: ${avgTime.toFixed(1)}s`);
      
      // Cost estimation
      const avgTokensPerCase = 3000; // Estimate
      const gpt4MiniCost = 0.15 / 1000000; // $0.15 per 1M tokens
      const costPerCase = avgTokensPerCase * gpt4MiniCost;
      const total368kCost = 368534 * costPerCase;
      
      this.logger.info('');
      this.logger.info('💰 COST PROJECTIONS:');
      this.logger.info(`Cost per case: $${costPerCase.toFixed(4)}`);
      this.logger.info(`Total for 368K cases: $${total368kCost.toFixed(0)}`);
      this.logger.info(`Estimated time: ${(368534 * avgTime / 3600).toFixed(1)} hours`);
      
    } catch (error) {
      this.logger.error(`❌ Test failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Clean up temporary files
   */
  cleanup(): void {
    try {
      if (fs.existsSync(this.tempDir)) {
        const files = fs.readdirSync(this.tempDir);
        for (const file of files) {
          fs.unlinkSync(path.join(this.tempDir, file));
        }
        fs.rmdirSync(this.tempDir);
      }
    } catch (error) {
      this.logger.warn(`Failed to cleanup temp directory: ${error instanceof Error ? error.message : 'Unknown'}`);
    }
  }
}

async function main() {
  const logger = new Logger('LegalGraphRAGTest');
  
  try {
    logger.info('🚀 LexNovus UK - Legal GraphRAG Extraction Test');
    logger.info('================================================');
    
    const extractor = new UKLegalGraphRAGExtractor();
    
    // Test with 2 sample cases first for cost control
    await extractor.testWithSampleCases(2);
    
    extractor.cleanup();
    
    logger.info('');
    logger.info('🎉 Legal GraphRAG test completed!');
    
  } catch (error) {
    logger.error(`❌ Test failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(console.error);
}

export { UKLegalGraphRAGExtractor };