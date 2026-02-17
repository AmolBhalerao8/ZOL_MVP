import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { createLogger } from './lib/logger.js';
import apiRoutes from './api/routes.js';
import webhookRoutes from './api/webhooks.js';

const logger = createLogger('server');

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
}));

// Rate limiting
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per windowMs
  message: { error: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Webhook rate limiter (more permissive for Vapi callbacks)
const webhookLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 1000, // High limit for webhooks
  message: { error: 'Too many webhook requests' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Request logging
app.use((req, _res, next) => {
  logger.debug({
    method: req.method,
    path: req.path,
    ip: req.ip,
  }, 'Request received');
  next();
});

// Routes
app.use('/api', apiLimiter, apiRoutes);
app.use('/webhooks', webhookLimiter, webhookRoutes);

// Serve static UI files
app.use(express.static(path.join(__dirname, 'ui')));

// Health check at root redirects to UI
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'ui', 'index.html'));
});

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Error handler
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error({ error: err.message, stack: err.stack }, 'Unhandled error');
  res.status(500).json({ error: 'Internal server error' });
});

// Start server
app.listen(PORT, () => {
  logger.info({ port: PORT }, 'Server started');
  console.log(`
╔═══════════════════════════════════════════════════════════╗
║           ZOL Vapi Outbound MVP - Server Started          ║
╠═══════════════════════════════════════════════════════════╣
║  API:      http://localhost:${PORT}/api                      ║
║  Webhooks: http://localhost:${PORT}/webhooks/vapi            ║
║  Health:   http://localhost:${PORT}/api/health               ║
║  Metrics:  http://localhost:${PORT}/api/metrics              ║
╚═══════════════════════════════════════════════════════════╝
  `);
});

export default app;
