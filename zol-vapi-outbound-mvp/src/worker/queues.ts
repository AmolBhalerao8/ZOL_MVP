import { Queue } from 'bullmq';
import { createRedisConnection } from '../lib/redis.js';

/**
 * BullMQ Queue Definitions
 * 
 * Queues are used for:
 * 1. call-scheduler: Processes batches of leads and launches calls with concurrency control
 * 2. sms-fallback: Handles SMS sending after no-answer events
 * 3. retry-calls: Handles scheduled retries with exponential backoff
 */

// Queue for scheduling and launching calls
// This is the primary queue that ensures the 30-second guarantee
export const callSchedulerQueue = new Queue('call-scheduler', {
  connection: createRedisConnection(),
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
    removeOnComplete: 100,
    removeOnFail: 1000,
  },
});

// Queue for SMS fallback messages
export const smsFallbackQueue = new Queue('sms-fallback', {
  connection: createRedisConnection(),
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: 100,
    removeOnFail: 1000,
  },
});

// Queue for scheduled retries (24h+ delays)
export const retryCallsQueue = new Queue('retry-calls', {
  connection: createRedisConnection(),
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 100,
    removeOnFail: 1000,
  },
});

// Export all queues for monitoring
export const queues = {
  callScheduler: callSchedulerQueue,
  smsFallback: smsFallbackQueue,
  retryCalls: retryCallsQueue,
};
