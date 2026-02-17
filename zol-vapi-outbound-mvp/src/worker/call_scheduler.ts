import { Worker, Job } from 'bullmq';
import { createRedisConnection } from '../lib/redis.js';
import { prisma } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { createVapiClient, RateLimitError } from '../vapi/client.js';
import { smsFallbackQueue, retryCallsQueue } from './queues.js';

const logger = createLogger('call-scheduler');

/**
 * Call Scheduler Worker
 * 
 * CRITICAL: This worker implements the 30-second guarantee for launching calls.
 * 
 * Algorithm:
 * 1. Receive batch of lead IDs from queue
 * 2. Chunk leads into groups of MAX_CONCURRENT_CALLS
 * 3. For each chunk, launch calls in parallel with random jitter (0-5s)
 * 4. Ensure entire batch completes within 30 seconds
 * 
 * Tuning the 30-second guarantee:
 * - With MAX_CONCURRENT_CALLS=10 and CALL_LAUNCH_JITTER_SECONDS=5:
 *   - Each chunk takes max 5 seconds (jitter) + API call time (~1s)
 *   - Can process ~5 chunks in 30 seconds = 50 leads
 * - For larger batches, increase MAX_CONCURRENT_CALLS or reduce jitter
 * - Monitor the 'call_launch_time' metric to tune these values
 */

interface ScheduleCallsJobData {
  batchId: string;
  leadIds: string[];
  enqueuedAt: string;
}

// Configuration from environment
const MAX_CONCURRENT_CALLS = parseInt(process.env.MAX_CONCURRENT_CALLS || '10', 10);
const CALL_LAUNCH_JITTER_SECONDS = parseInt(process.env.CALL_LAUNCH_JITTER_SECONDS || '5', 10);
const MAX_ATTEMPTS = parseInt(process.env.MAX_ATTEMPTS || '3', 10);

// Create Vapi client
const vapiClient = createVapiClient({
  apiKey: process.env.VAPI_API_KEY || '',
  baseUrl: process.env.VAPI_BASE_URL || 'https://api.vapi.ai',
  phoneNumberId: process.env.VAPI_PHONE_NUMBER_ID || '',
  assistantId: process.env.VAPI_ASSISTANT_ID || 'zol_sales_assistant_v1',
  webhookBaseUrl: process.env.BASE_URL || 'http://localhost:3000',
});

/**
 * Chunk array into smaller arrays of specified size
 */
function chunk<T>(array: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

/**
 * Random delay between 0 and maxSeconds
 */
function randomJitter(maxSeconds: number): Promise<void> {
  const delay = Math.random() * maxSeconds * 1000;
  return new Promise((resolve) => setTimeout(resolve, delay));
}

/**
 * Launch a single call with jitter
 */
async function launchCallWithJitter(leadId: string): Promise<{ success: boolean; error?: string }> {
  try {
    // Apply random jitter to spread out calls
    await randomJitter(CALL_LAUNCH_JITTER_SECONDS);

    // Fetch lead data
    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
    });

    if (!lead) {
      logger.warn({ leadId }, 'Lead not found');
      return { success: false, error: 'Lead not found' };
    }

    // COMPLIANCE: Do not call leads without consent
    if (!lead.consentForCall) {
      logger.info({ leadId }, 'Skipping lead - no consent for call');
      await prisma.lead.update({
        where: { id: leadId },
        data: { state: 'not_interested' },
      });
      return { success: false, error: 'No consent' };
    }

    // Check if lead is in a terminal state
    if (['booked', 'not_interested'].includes(lead.state)) {
      logger.info({ leadId, state: lead.state }, 'Skipping lead - terminal state');
      return { success: false, error: 'Terminal state' };
    }

    // Check max attempts
    if (lead.attempts >= MAX_ATTEMPTS) {
      logger.info({ leadId, attempts: lead.attempts }, 'Skipping lead - max attempts reached');
      return { success: false, error: 'Max attempts reached' };
    }

    // Update lead state to calling
    await prisma.lead.update({
      where: { id: leadId },
      data: {
        state: 'calling',
        lastAttemptAt: new Date(),
      },
    });

    // Create call via Vapi
    const callResponse = await vapiClient.createCall({
      leadId: lead.id,
      phone: lead.phoneE164,
      name: lead.name,
      preferredCar: lead.preferredCar || '',
      priceRange: lead.priceRange || '',
      preferredTime: lead.preferredTime || '',
    });

    // Update lead with call ID
    await prisma.lead.update({
      where: { id: leadId },
      data: {
        vapiCallId: callResponse.id,
        attempts: { increment: 1 },
      },
    });

    logger.info({
      leadId,
      callId: callResponse.id,
    }, 'Call launched successfully');

    return { success: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    
    logger.error({
      leadId,
      error: errorMessage,
    }, 'Failed to launch call');

    // Check if this is a Vapi daily limit error
    const isDailyLimitError = errorMessage.includes('Daily Outbound Call Limit') || 
                              errorMessage.includes('daily limit') ||
                              errorMessage.includes('Numbers Bought On Vapi');

    if (isDailyLimitError) {
      // Vapi daily limit hit - treat as no_answer and trigger email fallback
      logger.warn({ leadId }, 'Vapi daily limit reached - marking as call_failed and triggering email');
      
      await prisma.lead.update({
        where: { id: leadId },
        data: { 
          state: 'no_answer',
          attempts: { increment: 1 },
        },
      });
      
      // Trigger SMS fallback (which will also allow email agent to pick it up)
      await smsFallbackQueue.add('send-sms-fallback', { leadId }, { priority: 1 });
      
      return { success: false, error: 'Vapi daily limit - email fallback triggered' };
    }

    // Handle rate limiting - requeue for immediate retry
    if (error instanceof RateLimitError) {
      logger.warn({ leadId }, 'Rate limited - will retry');
      // Requeue with delay
      await retryCallsQueue.add(
        'retry-single-call',
        { leadId },
        { delay: 5000 } // Retry after 5 seconds
      );
    }

    // Update lead state back to queued for retry
    await prisma.lead.update({
      where: { id: leadId },
      data: { state: 'queued' },
    });

    return { success: false, error: errorMessage };
  }
}

/**
 * Process a batch of leads - the main worker function
 */
async function processCallBatch(job: Job<ScheduleCallsJobData>): Promise<void> {
  const { batchId, leadIds, enqueuedAt } = job.data;
  const startTime = Date.now();
  const enqueuedTime = new Date(enqueuedAt).getTime();

  logger.info({
    batchId,
    leadCount: leadIds.length,
    enqueuedAt,
  }, 'Processing call batch');

  // Mark all leads as queued
  await prisma.lead.updateMany({
    where: { id: { in: leadIds } },
    data: { state: 'queued' },
  });

  // Chunk leads for parallel processing
  const leadChunks = chunk(leadIds, MAX_CONCURRENT_CALLS);
  
  logger.info({
    batchId,
    chunkCount: leadChunks.length,
    chunkSize: MAX_CONCURRENT_CALLS,
  }, 'Chunked leads for parallel processing');

  let successCount = 0;
  let failCount = 0;

  // Process each chunk in sequence, but calls within chunk are parallel
  for (let i = 0; i < leadChunks.length; i++) {
    const currentChunk = leadChunks[i];
    
    if (!currentChunk) continue;
    
    const chunkStartTime = Date.now();
    
    logger.info({
      batchId,
      chunkIndex: i + 1,
      chunkSize: currentChunk.length,
    }, 'Processing chunk');

    // Launch all calls in this chunk in parallel with jitter
    const results = await Promise.all(
      currentChunk.map((leadId) => launchCallWithJitter(leadId))
    );

    // Count results
    results.forEach((result) => {
      if (result.success) {
        successCount++;
      } else {
        failCount++;
      }
    });

    const chunkDuration = Date.now() - chunkStartTime;
    logger.info({
      batchId,
      chunkIndex: i + 1,
      chunkDuration,
      successCount,
      failCount,
    }, 'Chunk processed');

    // Check if we're approaching the 30-second deadline
    const totalElapsed = Date.now() - enqueuedTime;
    if (totalElapsed > 25000 && i < leadChunks.length - 1) {
      logger.warn({
        batchId,
        elapsed: totalElapsed,
        remainingChunks: leadChunks.length - i - 1,
      }, 'Approaching 30s deadline - remaining chunks may exceed guarantee');
    }
  }

  const totalDuration = Date.now() - startTime;
  const totalFromEnqueue = Date.now() - enqueuedTime;

  logger.info({
    batchId,
    totalDuration,
    totalFromEnqueue,
    successCount,
    failCount,
    within30s: totalFromEnqueue < 30000,
  }, 'Batch processing complete');

  // Log metric for monitoring
  if (totalFromEnqueue >= 30000) {
    logger.error({
      batchId,
      totalFromEnqueue,
      leadCount: leadIds.length,
    }, '30-SECOND GUARANTEE VIOLATED - calls took longer than 30s from enqueue');
  }
}

/**
 * Create and start the call scheduler worker
 */
export function createCallSchedulerWorker(): Worker {
  const worker = new Worker<ScheduleCallsJobData>(
    'call-scheduler',
    processCallBatch,
    {
      connection: createRedisConnection(),
      concurrency: 1, // Process one batch at a time
    }
  );

  worker.on('completed', (job) => {
    logger.info({ jobId: job.id, batchId: job.data.batchId }, 'Job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error({
      jobId: job?.id,
      batchId: job?.data.batchId,
      error: err.message,
    }, 'Job failed');
  });

  worker.on('error', (err) => {
    logger.error({ error: err.message }, 'Worker error');
  });

  logger.info({
    maxConcurrentCalls: MAX_CONCURRENT_CALLS,
    jitterSeconds: CALL_LAUNCH_JITTER_SECONDS,
  }, 'Call scheduler worker started');

  return worker;
}

/**
 * Create worker for single call retries (rate limit recovery)
 */
export function createRetryCallWorker(): Worker {
  const worker = new Worker(
    'retry-calls',
    async (job: Job<{ leadId: string }>) => {
      const { leadId } = job.data;
      logger.info({ leadId }, 'Retrying single call');
      await launchCallWithJitter(leadId);
    },
    {
      connection: createRedisConnection(),
      concurrency: 5,
    }
  );

  worker.on('failed', (job, err) => {
    logger.error({
      jobId: job?.id,
      leadId: job?.data.leadId,
      error: err.message,
    }, 'Retry job failed');
  });

  return worker;
}
