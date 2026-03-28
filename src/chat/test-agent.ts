#!/usr/bin/env node
/**
 * Test Agent for LexNovus UK Legal Chatbot
 * Generates random questions and evaluates chatbot accuracy
 */

import * as dotenv from 'dotenv';
import * as path from 'path';
import OpenAI from 'openai';
import { createChatService, LegalChatService } from './chat-service';
import { ChatResponse } from './chat-types';

// Load environment variables
dotenv.config({ path: path.resolve(__dirname, '../../config/.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// =============================================================================
// TEST QUESTIONS DATABASE
// =============================================================================

const testQuestions = {
  doctrine_search: [
    "What is Wednesbury unreasonableness?",
    "Explain the doctrine of legitimate expectation",
    "What is the proportionality test in UK law?",
    "How does the Bolam test apply in medical negligence?",
    "What is the doctrine of ultra vires?",
    "Explain the Caparo test for duty of care",
    "What is the rule in Rylands v Fletcher?",
    "How does vicarious liability work?",
    "What is the eggshell skull rule?",
    "Explain the doctrine of frustration in contract law",
  ],

  statistics_query: [
    "What is the success rate of arguments in the Supreme Court?",
    "How often are appellant arguments accepted in EWCA?",
    "What percentage of judicial review claims succeed?",
    "What is the overall success rate of legal arguments?",
    "How often do claimants win in the High Court?",
    "What is the acceptance rate for proportionality arguments?",
    "How successful are human rights arguments?",
    "What percentage of appeals are allowed?",
  ],

  judge_analysis: [
    "How does Lord Justice Lewison typically rule?",
    "What is Lady Hale's approach to human rights cases?",
    "How often does Lord Reed accept constitutional arguments?",
    "What are Lord Sumption's views on judicial review?",
    "How does Lord Neuberger approach contract interpretation?",
  ],

  general_search: [
    "Find cases about negligence in hospitals",
    "What cases discuss unfair dismissal?",
    "Show me cases about breach of contract",
    "Find arguments about discrimination in employment",
    "What cases involve intellectual property disputes?",
    "Find cases about landlord tenant disputes",
    "Show me cases about personal injury claims",
    "What cases discuss data protection?",
  ],

  court_specific: [
    "What types of cases does the Supreme Court hear?",
    "How does the Court of Appeal handle criminal appeals?",
    "What is the jurisdiction of the High Court Administrative Division?",
    "How do tribunal decisions differ from court judgments?",
  ],
};

// =============================================================================
// ACCURACY EVALUATOR
// =============================================================================

interface EvaluationResult {
  question: string;
  category: string;
  response: ChatResponse;
  metrics: {
    hasAnswer: boolean;
    answerLength: number;
    citationCount: number;
    confidence: string;
    responseTimeMs: number;
    relevanceScore: number;  // 0-1, evaluated by LLM
    accuracyScore: number;   // 0-1, evaluated by LLM
    issues: string[];
  };
  llmEvaluation?: {
    relevance: number;
    accuracy: number;
    completeness: number;
    reasoning: string;
  };
}

class AccuracyEvaluator {
  private openai: OpenAI;
  private model: string;

  constructor() {
    this.openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
    this.model = process.env.OPENAI_MODEL || 'gpt-4o';
  }

  async evaluateResponse(
    question: string,
    response: ChatResponse,
    category: string
  ): Promise<EvaluationResult> {
    const metrics = this.calculateBasicMetrics(response);

    // Use LLM to evaluate relevance and accuracy
    const llmEvaluation = await this.llmEvaluate(question, response, category);

    return {
      question,
      category,
      response,
      metrics: {
        ...metrics,
        relevanceScore: llmEvaluation?.relevance || 0,
        accuracyScore: llmEvaluation?.accuracy || 0,
      },
      llmEvaluation,
    };
  }

  private calculateBasicMetrics(response: ChatResponse) {
    const issues: string[] = [];

    // Check for empty or error responses
    const hasAnswer = response.answer.length > 50 &&
      !response.answer.includes('encountered an error') &&
      !response.answer.includes("couldn't find any relevant");

    if (!hasAnswer) {
      issues.push('No meaningful answer provided');
    }

    if (response.citations.length === 0 && response.confidence !== 'low') {
      issues.push('No citations but confidence not low');
    }

    if (response.confidence === 'low' && response.citations.length > 3) {
      issues.push('Low confidence despite multiple citations');
    }

    return {
      hasAnswer,
      answerLength: response.answer.length,
      citationCount: response.citations.length,
      confidence: response.confidence,
      responseTimeMs: response.processingTimeMs || 0,
      relevanceScore: 0,
      accuracyScore: 0,
      issues,
    };
  }

  private async llmEvaluate(
    question: string,
    response: ChatResponse,
    category: string
  ): Promise<EvaluationResult['llmEvaluation'] | undefined> {
    try {
      const prompt = `You are evaluating a legal research chatbot's response. Rate the following on a scale of 0-1:

QUESTION: ${question}
CATEGORY: ${category}

CHATBOT RESPONSE:
${response.answer}

CITATIONS PROVIDED: ${response.citations.length}
${response.citations.map(c => `- ${c.citation}: ${c.caseName}`).join('\n')}

Evaluate and respond in JSON format:
{
  "relevance": <0-1 how relevant is the answer to the question>,
  "accuracy": <0-1 how accurate does the legal information appear>,
  "completeness": <0-1 how complete is the answer>,
  "reasoning": "<brief explanation of your scores>"
}

Consider:
- For doctrine questions: Does it correctly explain the legal concept?
- For statistics: Does it provide specific numbers with context?
- For judge analysis: Does it cite specific patterns or cases?
- For general search: Does it find relevant cases?

If the response says "no results found" or has an error, give low scores but note this in reasoning.`;

      const result = await this.openai.chat.completions.create({
        model: this.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        response_format: { type: 'json_object' },
      });

      const content = result.choices[0]?.message?.content;
      if (content) {
        return JSON.parse(content);
      }
    } catch (error) {
      console.error('LLM evaluation failed:', error);
    }
    return undefined;
  }
}

// =============================================================================
// TEST AGENT
// =============================================================================

class ChatbotTestAgent {
  private chatService: LegalChatService | null = null;
  private evaluator: AccuracyEvaluator;
  private results: EvaluationResult[] = [];

  constructor() {
    this.evaluator = new AccuracyEvaluator();
  }

  async initialize(): Promise<void> {
    console.log('Initializing test agent...');
    this.chatService = await createChatService({ verbose: false });
    console.log('Test agent ready.\n');
  }

  async close(): Promise<void> {
    if (this.chatService) {
      await this.chatService.close();
    }
  }

  getRandomQuestions(count: number): Array<{ question: string; category: string }> {
    const allQuestions: Array<{ question: string; category: string }> = [];

    for (const [category, questions] of Object.entries(testQuestions)) {
      for (const question of questions) {
        allQuestions.push({ question, category });
      }
    }

    // Shuffle and take count
    const shuffled = allQuestions.sort(() => Math.random() - 0.5);
    return shuffled.slice(0, count);
  }

  async runTest(question: string, category: string): Promise<EvaluationResult> {
    if (!this.chatService) {
      throw new Error('Test agent not initialized');
    }

    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Category: ${category}`);
    console.log(`Question: ${question}`);
    console.log('─'.repeat(60));

    const response = await this.chatService.chat(question);

    console.log(`Answer: ${response.answer.substring(0, 200)}...`);
    console.log(`Confidence: ${response.confidence}`);
    console.log(`Citations: ${response.citations.length}`);
    console.log(`Time: ${response.processingTimeMs}ms`);

    const evaluation = await this.evaluator.evaluateResponse(question, response, category);
    this.results.push(evaluation);

    if (evaluation.llmEvaluation) {
      console.log(`\nLLM Evaluation:`);
      console.log(`  Relevance: ${(evaluation.llmEvaluation.relevance * 100).toFixed(0)}%`);
      console.log(`  Accuracy: ${(evaluation.llmEvaluation.accuracy * 100).toFixed(0)}%`);
      console.log(`  Completeness: ${(evaluation.llmEvaluation.completeness * 100).toFixed(0)}%`);
      console.log(`  Reasoning: ${evaluation.llmEvaluation.reasoning}`);
    }

    return evaluation;
  }

  async runRandomTests(count: number): Promise<void> {
    const questions = this.getRandomQuestions(count);

    console.log(`\n${'═'.repeat(60)}`);
    console.log(`Running ${count} random tests`);
    console.log('═'.repeat(60));

    for (let i = 0; i < questions.length; i++) {
      console.log(`\n[Test ${i + 1}/${count}]`);
      const { question, category } = questions[i];

      try {
        await this.runTest(question, category);
      } catch (error) {
        console.error(`Test failed: ${error}`);
      }

      // Small delay between tests
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    this.printSummary();
  }

  async runCategoryTests(category: string): Promise<void> {
    const questions = testQuestions[category as keyof typeof testQuestions];
    if (!questions) {
      console.error(`Unknown category: ${category}`);
      return;
    }

    console.log(`\n${'═'.repeat(60)}`);
    console.log(`Running all ${category} tests (${questions.length} questions)`);
    console.log('═'.repeat(60));

    for (let i = 0; i < questions.length; i++) {
      console.log(`\n[Test ${i + 1}/${questions.length}]`);

      try {
        await this.runTest(questions[i], category);
      } catch (error) {
        console.error(`Test failed: ${error}`);
      }

      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    this.printSummary();
  }

  printSummary(): void {
    console.log(`\n${'═'.repeat(60)}`);
    console.log('TEST SUMMARY');
    console.log('═'.repeat(60));

    const total = this.results.length;
    const withAnswers = this.results.filter(r => r.metrics.hasAnswer).length;
    const avgRelevance = this.results
      .filter(r => r.llmEvaluation)
      .reduce((sum, r) => sum + (r.llmEvaluation?.relevance || 0), 0) / total;
    const avgAccuracy = this.results
      .filter(r => r.llmEvaluation)
      .reduce((sum, r) => sum + (r.llmEvaluation?.accuracy || 0), 0) / total;
    const avgTime = this.results.reduce((sum, r) => sum + r.metrics.responseTimeMs, 0) / total;
    const avgCitations = this.results.reduce((sum, r) => sum + r.metrics.citationCount, 0) / total;

    console.log(`\nOverall Metrics:`);
    console.log(`  Total tests: ${total}`);
    console.log(`  Successful answers: ${withAnswers}/${total} (${(withAnswers/total*100).toFixed(1)}%)`);
    console.log(`  Avg relevance: ${(avgRelevance * 100).toFixed(1)}%`);
    console.log(`  Avg accuracy: ${(avgAccuracy * 100).toFixed(1)}%`);
    console.log(`  Avg response time: ${avgTime.toFixed(0)}ms`);
    console.log(`  Avg citations: ${avgCitations.toFixed(1)}`);

    // By category
    console.log(`\nBy Category:`);
    const categories = [...new Set(this.results.map(r => r.category))];
    for (const cat of categories) {
      const catResults = this.results.filter(r => r.category === cat);
      const catAvgRel = catResults
        .filter(r => r.llmEvaluation)
        .reduce((sum, r) => sum + (r.llmEvaluation?.relevance || 0), 0) / catResults.length;
      const catAvgAcc = catResults
        .filter(r => r.llmEvaluation)
        .reduce((sum, r) => sum + (r.llmEvaluation?.accuracy || 0), 0) / catResults.length;

      console.log(`  ${cat}:`);
      console.log(`    Tests: ${catResults.length}`);
      console.log(`    Relevance: ${(catAvgRel * 100).toFixed(1)}%`);
      console.log(`    Accuracy: ${(catAvgAcc * 100).toFixed(1)}%`);
    }

    // Confidence distribution
    console.log(`\nConfidence Distribution:`);
    const confDist = { high: 0, medium: 0, low: 0 };
    for (const r of this.results) {
      confDist[r.metrics.confidence as keyof typeof confDist]++;
    }
    console.log(`  High: ${confDist.high}`);
    console.log(`  Medium: ${confDist.medium}`);
    console.log(`  Low: ${confDist.low}`);

    // Issues
    const allIssues = this.results.flatMap(r => r.metrics.issues);
    if (allIssues.length > 0) {
      console.log(`\nIssues Found:`);
      const issueCounts: Record<string, number> = {};
      for (const issue of allIssues) {
        issueCounts[issue] = (issueCounts[issue] || 0) + 1;
      }
      for (const [issue, count] of Object.entries(issueCounts)) {
        console.log(`  - ${issue}: ${count}`);
      }
    }

    console.log(`\n${'═'.repeat(60)}\n`);
  }

  getResults(): EvaluationResult[] {
    return this.results;
  }
}

// =============================================================================
// MAIN
// =============================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const count = parseInt(args[0]) || 5;
  const category = args[1];

  console.log('╔════════════════════════════════════════════════════════════╗');
  console.log('║       LexNovus UK Legal Chatbot - Test Agent               ║');
  console.log('╚════════════════════════════════════════════════════════════╝');

  const agent = new ChatbotTestAgent();

  try {
    await agent.initialize();

    if (category) {
      await agent.runCategoryTests(category);
    } else {
      await agent.runRandomTests(count);
    }
  } catch (error) {
    console.error('Test agent error:', error);
  } finally {
    await agent.close();
  }
}

main().catch(console.error);
