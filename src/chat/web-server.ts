/**
 * Web Server for LexNovus UK Legal Chatbot
 * Express-based API server with chat endpoint
 */

import express, { Request, Response, NextFunction } from 'express';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { createChatService, LegalChatService } from './chat-service';

// Load environment variables
dotenv.config({ path: path.resolve(__dirname, '../../config/.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// CORS for development
app.use((req: Request, res: Response, next: NextFunction) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
    return;
  }
  next();
});

// Chat service instance
let chatService: LegalChatService | null = null;

async function initializeChatService(): Promise<LegalChatService> {
  if (!chatService) {
    console.log('Initializing chat service...');
    chatService = await createChatService({ verbose: false });
    console.log('Chat service ready.');
  }
  return chatService;
}

// API Routes

// Health check
app.get('/api/health', async (req: Request, res: Response) => {
  try {
    const service = await initializeChatService();
    const health = await service.healthCheck();
    res.json(health);
  } catch (error) {
    res.status(500).json({
      status: 'unhealthy',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Chat endpoint
app.post('/api/chat', async (req: Request, res: Response) => {
  const { message } = req.body;

  if (!message || typeof message !== 'string') {
    res.status(400).json({
      error: 'Message is required',
    });
    return;
  }

  try {
    const service = await initializeChatService();
    const response = await service.chat(message);

    res.json({
      answer: response.answer,
      citations: response.citations,
      confidence: response.confidence,
      processingTimeMs: response.processingTimeMs,
      queryUsed: response.queryUsed,
    });
  } catch (error) {
    console.error('Chat error:', error);
    res.status(500).json({
      error: 'Failed to process message',
      details: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Get conversation history
app.get('/api/history', async (req: Request, res: Response) => {
  try {
    const service = await initializeChatService();
    const history = service.getHistory();
    res.json({ history });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get history' });
  }
});

// Clear conversation history
app.post('/api/clear', async (req: Request, res: Response) => {
  try {
    const service = await initializeChatService();
    service.clearHistory();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to clear history' });
  }
});

// Serve frontend
app.get('/', (req: Request, res: Response) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start server
async function main() {
  try {
    // Pre-initialize chat service
    await initializeChatService();

    app.listen(PORT, () => {
      console.log(`
╔════════════════════════════════════════════════════════════╗
║       LexNovus UK Legal Chatbot - Web Server               ║
╠════════════════════════════════════════════════════════════╣
║  Server running at: http://localhost:${PORT}                   ║
║  API endpoint:      http://localhost:${PORT}/api/chat          ║
║  Health check:      http://localhost:${PORT}/api/health        ║
╚════════════════════════════════════════════════════════════╝
      `);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\nShutting down...');
  if (chatService) {
    await chatService.close();
  }
  process.exit(0);
});

process.on('SIGTERM', async () => {
  if (chatService) {
    await chatService.close();
  }
  process.exit(0);
});

main().catch(console.error);
