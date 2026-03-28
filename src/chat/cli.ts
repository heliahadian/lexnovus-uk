#!/usr/bin/env node
/**
 * CLI Interface for LexNovus UK Legal Chatbot
 * Interactive command-line interface for legal research
 */

import * as readline from 'readline';
import { LegalChatService, createChatService } from './chat-service';
import { ChatResponse } from './chat-types';
import * as dotenv from 'dotenv';
import * as path from 'path';

// Load environment variables
dotenv.config({ path: path.resolve(__dirname, '../../config/.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// ANSI color codes for terminal output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
};

function colorize(text: string, color: keyof typeof colors): string {
  return `${colors[color]}${text}${colors.reset}`;
}

function printBanner(): void {
  console.log('\n' + '='.repeat(60));
  console.log(colorize('  LexNovus UK Legal Research Assistant', 'cyan'));
  console.log(colorize('  Powered by 189K+ cases and 655K+ legal arguments', 'dim'));
  console.log('='.repeat(60));
  console.log();
  console.log('Ask questions about UK case law. Examples:');
  console.log(colorize('  - What is Wednesbury unreasonableness?', 'dim'));
  console.log(colorize('  - Find cases about contract breach in EWCA', 'dim'));
  console.log(colorize('  - How does Lord Justice Lewison rule on contract interpretation?', 'dim'));
  console.log(colorize('  - What is the success rate of proportionality arguments?', 'dim'));
  console.log();
  console.log('Commands:');
  console.log(colorize('  exit, quit, q', 'yellow') + ' - Exit the chatbot');
  console.log(colorize('  clear', 'yellow') + '         - Clear conversation history');
  console.log(colorize('  help', 'yellow') + '          - Show this help message');
  console.log(colorize('  verbose', 'yellow') + '       - Toggle verbose mode');
  console.log();
}

function formatResponse(response: ChatResponse): void {
  // Print answer
  console.log();
  console.log(colorize('Assistant:', 'green'));
  console.log(response.answer);

  // Print citations
  if (response.citations.length > 0) {
    console.log();
    console.log(colorize('Citations:', 'blue'));
    for (const citation of response.citations) {
      let citationLine = `  ${colorize(citation.citation, 'cyan')}: ${citation.caseName}`;
      if (citation.court && citation.year) {
        citationLine += colorize(` (${citation.court}, ${citation.year})`, 'dim');
      }
      console.log(citationLine);
    }
  }

  // Print confidence and timing
  console.log();
  const confidenceColor =
    response.confidence === 'high' ? 'green' :
    response.confidence === 'medium' ? 'yellow' : 'red';

  let statusLine = colorize(`Confidence: ${response.confidence}`, confidenceColor);
  if (response.processingTimeMs) {
    statusLine += colorize(` | Processed in ${response.processingTimeMs}ms`, 'dim');
  }
  console.log(statusLine);
}

async function main(): Promise<void> {
  printBanner();

  let chatService: LegalChatService | null = null;
  let verbose = false;

  // Create readline interface
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  // Handle graceful shutdown
  const shutdown = async (): Promise<void> => {
    console.log('\n\nShutting down...');
    if (chatService) {
      await chatService.close();
    }
    rl.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Initialize chat service
  console.log(colorize('Initializing connection to Neo4j...', 'dim'));
  try {
    chatService = await createChatService({ verbose });
    console.log(colorize('Connected successfully!\n', 'green'));
  } catch (error) {
    console.error(colorize('Failed to initialize:', 'red'), error);
    console.log('\nPlease check:');
    console.log('  1. Neo4j is running: brew services start neo4j');
    console.log('  2. NEO4J_URI, NEO4J_USERNAME, NEO4J_PASSWORD are set in .env');
    console.log('  3. OPENAI_API_KEY is set in .env');
    rl.close();
    process.exit(1);
  }

  // Main prompt loop
  const prompt = (): void => {
    rl.question(colorize('You: ', 'bright'), async (input) => {
      const trimmedInput = input.trim();

      // Handle empty input
      if (!trimmedInput) {
        prompt();
        return;
      }

      // Handle commands
      const command = trimmedInput.toLowerCase();

      if (command === 'exit' || command === 'quit' || command === 'q') {
        await shutdown();
        return;
      }

      if (command === 'clear') {
        chatService?.clearHistory();
        console.log(colorize('Conversation history cleared.\n', 'dim'));
        prompt();
        return;
      }

      if (command === 'help') {
        printBanner();
        prompt();
        return;
      }

      if (command === 'verbose') {
        verbose = !verbose;
        console.log(colorize(`Verbose mode: ${verbose ? 'ON' : 'OFF'}\n`, 'dim'));
        // Recreate service with new verbose setting
        if (chatService) {
          await chatService.close();
          chatService = await createChatService({ verbose });
        }
        prompt();
        return;
      }

      if (command === 'history') {
        const history = chatService?.getHistory() || [];
        console.log(colorize(`\nConversation history (${history.length} messages):`, 'blue'));
        for (const msg of history.slice(-10)) {
          const roleColor = msg.role === 'user' ? 'bright' : 'green';
          console.log(`${colorize(msg.role + ':', roleColor)} ${msg.content.substring(0, 100)}...`);
        }
        console.log();
        prompt();
        return;
      }

      if (command === 'status') {
        if (chatService) {
          const health = await chatService.healthCheck();
          console.log(colorize('\nService Status:', 'blue'));
          console.log(JSON.stringify(health, null, 2));
        }
        console.log();
        prompt();
        return;
      }

      // Process as a question
      try {
        console.log(colorize('\nProcessing...', 'dim'));
        const response = await chatService!.chat(trimmedInput);
        formatResponse(response);
      } catch (error) {
        console.error(colorize('\nError:', 'red'), error);
      }

      console.log();
      prompt();
    });
  };

  // Start the prompt loop
  prompt();
}

// Run the CLI
main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
