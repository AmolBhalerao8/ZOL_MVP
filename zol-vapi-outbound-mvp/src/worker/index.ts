import 'dotenv/config';
import { createLogger } from '../lib/logger.js';
import { createCallSchedulerWorker, createRetryCallWorker } from './call_scheduler.js';
import { createSmsWorker } from './sms_worker.js';

const logger = createLogger('worker');

/**
 * Worker Process Entry Point
 * 
 * Starts all background workers:
 * 1. Call Scheduler - Processes lead batches and launches calls
 * 2. Retry Calls - Handles rate-limited call retries
 * 3. SMS Fallback - Sends SMS after no-answer events
 */

async function main() {
  logger.info('Starting workers...');

  // Start all workers
  const callSchedulerWorker = createCallSchedulerWorker();
  const retryCallWorker = createRetryCallWorker();
  const smsWorker = createSmsWorker();

  logger.info('All workers started');

  // Graceful shutdown
  const shutdown = async () => {
    logger.info('Shutting down workers...');
    
    await Promise.all([
      callSchedulerWorker.close(),
      retryCallWorker.close(),
      smsWorker.close(),
    ]);

    logger.info('Workers shut down');
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error) => {
  logger.error({ error: error.message }, 'Worker startup failed');
  process.exit(1);
});
