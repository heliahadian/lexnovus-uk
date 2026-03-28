/**
 * Response Synthesizer for LexNovus UK Legal Chatbot
 * Uses LLM to generate natural language responses from retrieved data
 */

import OpenAI from 'openai';
import {
  ChatResponse,
  Citation,
  RetrievalResult,
  ConfidenceLevel,
  SynthesizerConfig,
  CaseReference,
  ArgumentReference,
} from './chat-types';

export class ResponseSynthesizer {
  private client: OpenAI;
  private model: string;
  private config: SynthesizerConfig;

  constructor(config?: Partial<SynthesizerConfig & { apiKey?: string; baseUrl?: string }>) {
    const apiKey = config?.apiKey || process.env.OPENAI_API_KEY || '';
    const baseUrl = config?.baseUrl || process.env.GROQ_BASE_URL;

    this.client = new OpenAI({
      apiKey,
      baseURL: baseUrl,
    });

    this.model = process.env.OPENAI_MODEL || 'gpt-4o';

    this.config = {
      maxTokens: config?.maxTokens ?? 1500,
      temperature: config?.temperature ?? 0.3,
      includeConfidence: config?.includeConfidence ?? true,
      citationStyle: config?.citationStyle ?? 'neutral',
    };
  }

  /**
   * Generate a response from retrieved case data
   */
  async generate(
    userQuestion: string,
    retrievalResult: RetrievalResult
  ): Promise<ChatResponse> {
    const startTime = Date.now();

    // Handle no results case
    if (retrievalResult.totalMatches === 0) {
      return this.generateNoResultsResponse(userQuestion, retrievalResult.searchTermsUsed);
    }

    // Format context for LLM
    const context = this.formatContext(retrievalResult);

    // Generate response
    const systemPrompt = this.buildSystemPrompt();
    const userPrompt = this.buildUserPrompt(userQuestion, context, retrievalResult);

    try {
      const response = await this.client.chat.completions.create({
        model: this.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: this.config.temperature,
        max_tokens: this.config.maxTokens,
      });

      const content = response.choices[0]?.message?.content || '';

      // Extract citations from the response and context
      const citations = this.extractCitations(retrievalResult, content);

      // Determine confidence level
      const confidence = this.determineConfidence(retrievalResult, content);

      return {
        answer: content,
        citations,
        confidence,
        processingTimeMs: Date.now() - startTime,
      };
    } catch (error) {
      console.error('Response synthesis failed:', error);
      return this.generateFallbackResponse(userQuestion, retrievalResult);
    }
  }

  private buildSystemPrompt(): string {
    return `You are a UK legal research assistant with access to a database of case law containing 189,000+ cases and 655,000+ legal arguments.

Your role is to provide accurate, well-cited answers to legal questions based on the case data provided.

Guidelines:
1. ONLY use information from the provided cases and arguments - do not make up or assume facts
2. Cite cases using neutral citations in square brackets, e.g., [2020] EWCA Civ 1772
3. Reference specific paragraph numbers when available, e.g., "at [45]"
4. Be precise about legal terminology and doctrine names
5. Distinguish between ratio decidendi (binding) and obiter dicta (persuasive)
6. Note the court hierarchy when discussing precedent weight
7. If the data is insufficient to fully answer the question, say so honestly
8. For statistics queries, present numbers clearly with context
9. When discussing judge patterns, base conclusions only on the provided data
10. Use clear, professional legal language suitable for practitioners

Court hierarchy for UK precedent:
- UKSC (Supreme Court) - highest authority
- EWCA (Court of Appeal) - binding on lower courts
- EWHC (High Court) - persuasive
- Upper Tribunal - specialist areas

Confidence guidance:
- High: Multiple relevant cases with clear, consistent patterns
- Medium: Some relevant cases but limited data or mixed outcomes
- Low: Few relevant cases or tangential relevance`;
  }

  private buildUserPrompt(
    question: string,
    context: string,
    result: RetrievalResult
  ): string {
    let prompt = `USER QUESTION: ${question}

RELEVANT CASES AND ARGUMENTS FROM DATABASE:
${context}`;

    // Add statistics if available
    if (result.statistics) {
      const stats = result.statistics;
      prompt += `

STATISTICS:
- Total cases found: ${stats.totalCases || 'N/A'}
- Total arguments: ${stats.totalArguments || 'N/A'}`;

      if (stats.successRate !== undefined) {
        prompt += `
- Overall success rate: ${(stats.successRate * 100).toFixed(1)}%`;
      }

      if (stats.courtBreakdown && Object.keys(stats.courtBreakdown).length > 0) {
        prompt += `
- Court breakdown: ${Object.entries(stats.courtBreakdown)
          .map(([court, count]) => `${court}: ${count}`)
          .join(', ')}`;
      }
    }

    prompt += `

Please provide a clear, well-cited answer to the user's question based on the above data. If the data is insufficient, explain what information would be needed.`;

    return prompt;
  }

  private formatContext(result: RetrievalResult): string {
    const sections: string[] = [];

    // Format cases
    if (result.cases.length > 0) {
      sections.push('CASES:');
      for (const caseRef of result.cases.slice(0, 10)) {
        sections.push(this.formatCase(caseRef));
      }
    }

    // Format arguments by case
    if (result.arguments.length > 0) {
      sections.push('\nARGUMENTS:');
      const argsByCase = this.groupArgumentsByCase(result.arguments);

      for (const [caseId, args] of Object.entries(argsByCase).slice(0, 8)) {
        const caseRef = result.cases.find((c) => c.caseId === caseId);
        if (caseRef) {
          sections.push(`\nIn ${caseRef.neutralCitation} (${caseRef.caseName}):`);
        }
        for (const arg of args.slice(0, 5)) {
          sections.push(this.formatArgument(arg));
        }
      }
    }

    return sections.join('\n');
  }

  private formatCase(caseRef: CaseReference): string {
    let text = `- ${caseRef.neutralCitation}: ${caseRef.caseName}`;
    text += ` (${caseRef.court}, ${caseRef.year})`;
    if (caseRef.summary) {
      text += `\n  Summary: ${caseRef.summary.substring(0, 200)}...`;
    }
    return text;
  }

  private formatArgument(arg: ArgumentReference): string {
    let text = `  * [${arg.outcome?.toUpperCase() || 'UNKNOWN'}] ${arg.summary}`;
    if (arg.doctrine) {
      text += ` (Doctrine: ${arg.doctrine})`;
    }
    if (arg.paragraphRef) {
      text += ` at ${arg.paragraphRef}`;
    }
    if (arg.party) {
      text += ` - ${arg.party}`;
    }
    return text;
  }

  private groupArgumentsByCase(
    args: ArgumentReference[]
  ): Record<string, ArgumentReference[]> {
    const grouped: Record<string, ArgumentReference[]> = {};
    for (const arg of args) {
      if (!grouped[arg.caseId]) {
        grouped[arg.caseId] = [];
      }
      grouped[arg.caseId].push(arg);
    }
    return grouped;
  }

  private extractCitations(
    result: RetrievalResult,
    responseText: string
  ): Citation[] {
    const citations: Citation[] = [];
    const mentioned = new Set<string>();

    // Find citations mentioned in the response
    const citationPattern = /\[\d{4}\]\s*[A-Z]+\s*(?:Civ|Crim|Ch|Admin|Fam|QB|KB|AC|WLR|All ER)?\s*\d*/gi;
    const mentionedCitations = responseText.match(citationPattern) || [];

    for (const mentionedCit of mentionedCitations) {
      const normalized = mentionedCit.trim();
      if (mentioned.has(normalized)) continue;
      mentioned.add(normalized);

      // Find matching case in results
      const matchingCase = result.cases.find(
        (c) =>
          c.neutralCitation &&
          (c.neutralCitation.includes(normalized) ||
            normalized.includes(c.neutralCitation))
      );

      if (matchingCase) {
        // Find related arguments for relevance
        const relatedArgs = result.arguments.filter(
          (a) => a.caseId === matchingCase.caseId
        );
        const relevance = relatedArgs.length > 0
          ? relatedArgs[0].summary
          : 'Referenced in response';

        citations.push({
          citation: matchingCase.neutralCitation,
          caseName: matchingCase.caseName,
          relevance,
          court: matchingCase.court,
          year: matchingCase.year,
        });
      } else {
        citations.push({
          citation: normalized,
          caseName: 'Unknown',
          relevance: 'Mentioned in response',
        });
      }
    }

    // Add top cases from results not mentioned but highly relevant
    for (const caseRef of result.cases.slice(0, 3)) {
      if (!mentioned.has(caseRef.neutralCitation)) {
        const relatedArgs = result.arguments.filter(
          (a) => a.caseId === caseRef.caseId
        );
        citations.push({
          citation: caseRef.neutralCitation,
          caseName: caseRef.caseName,
          relevance: relatedArgs.length > 0
            ? relatedArgs[0].summary
            : 'Related case',
          court: caseRef.court,
          year: caseRef.year,
        });
      }
    }

    return citations.slice(0, 10);
  }

  private determineConfidence(
    result: RetrievalResult,
    responseText: string
  ): ConfidenceLevel {
    // Base confidence on data quality and quantity
    let score = 0;

    // More cases = higher confidence
    if (result.cases.length >= 5) score += 2;
    else if (result.cases.length >= 2) score += 1;

    // More arguments = higher confidence
    if (result.arguments.length >= 10) score += 2;
    else if (result.arguments.length >= 3) score += 1;

    // Statistics available = higher confidence
    if (result.statistics?.totalArguments && result.statistics.totalArguments > 10) {
      score += 2;
    }

    // Check for hedging language in response
    const hedgingPhrases = [
      'insufficient data',
      'limited information',
      'cannot determine',
      'unclear',
      'no cases found',
      'more information needed',
      'cannot be certain',
    ];
    const lowerResponse = responseText.toLowerCase();
    for (const phrase of hedgingPhrases) {
      if (lowerResponse.includes(phrase)) {
        score -= 1;
      }
    }

    // Convert score to confidence level
    if (score >= 4) return 'high';
    if (score >= 2) return 'medium';
    return 'low';
  }

  private generateNoResultsResponse(
    question: string,
    searchTerms: string[]
  ): ChatResponse {
    const suggestions = searchTerms.length > 0
      ? `I searched for: ${searchTerms.join(', ')}`
      : 'No search terms were identified';

    return {
      answer: `I couldn't find any relevant cases or arguments in the database for your question.

${suggestions}

Suggestions:
- Try rephrasing your question with different legal terminology
- Use specific case citations if you know them
- Mention specific doctrines, statutes, or judge names
- Narrow your query to a specific court or time period`,
      citations: [],
      confidence: 'low',
    };
  }

  private generateFallbackResponse(
    question: string,
    result: RetrievalResult
  ): ChatResponse {
    // Generate a simple response without LLM
    let answer = `Based on the search, I found ${result.cases.length} relevant cases and ${result.arguments.length} arguments.\n\n`;

    if (result.cases.length > 0) {
      answer += 'Key cases:\n';
      for (const caseRef of result.cases.slice(0, 5)) {
        answer += `- ${caseRef.neutralCitation}: ${caseRef.caseName} (${caseRef.court}, ${caseRef.year})\n`;
      }
    }

    if (result.arguments.length > 0) {
      answer += '\nKey arguments:\n';
      for (const arg of result.arguments.slice(0, 5)) {
        answer += `- [${arg.outcome}] ${arg.summary}\n`;
      }
    }

    if (result.statistics) {
      answer += `\nStatistics: ${result.statistics.totalArguments} total arguments`;
      if (result.statistics.successRate !== undefined) {
        answer += `, ${(result.statistics.successRate * 100).toFixed(1)}% success rate`;
      }
    }

    return {
      answer,
      citations: result.cases.slice(0, 5).map((c) => ({
        citation: c.neutralCitation,
        caseName: c.caseName,
        relevance: 'Retrieved from search',
        court: c.court,
        year: c.year,
      })),
      confidence: 'low',
    };
  }
}

export default ResponseSynthesizer;
