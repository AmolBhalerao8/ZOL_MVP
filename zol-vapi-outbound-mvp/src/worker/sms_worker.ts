import { Worker, Job } from 'bullmq';
import { createRedisConnection } from '../lib/redis.js';
import { prisma } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { createVapiClient } from '../vapi/client.js';

const logger = createLogger('sms-worker');

/**
 * SMS Fallback Worker
 * 
 * Handles sending SMS messages after no-answer events.
 * Template: "Hi {{name}}, we tried calling about the {{preferred_car}} you viewed. 
 * Reply or visit {{booking_link}} to schedule a test drive. - [DealerName]"
 */

interface SmsFallbackJobData {
  leadId: string;
}

const SMS_BOOKING_LINK = process.env.SMS_BOOKING_LINK || 'https://yourdealership.com/book';
const DEALER_NAME = process.env.DEALER_NAME || 'Your Dealership';

// Create Vapi client for SMS
const vapiClient = createVapiClient({
  apiKey: process.env.VAPI_API_KEY || '',
  baseUrl: process.env.VAPI_BASE_URL || 'https://api.vapi.ai',
  phoneNumberId: process.env.VAPI_PHONE_NUMBER_ID || '',
  assistantId: process.env.VAPI_ASSISTANT_ID || 'zol_sales_assistant_v1',
  webhookBaseUrl: process.env.BASE_URL || 'http://localhost:3000',
});

/**
 * Process SMS fallback job
 */
async function processSmsJob(job: Job<SmsFallbackJobData>): Promise<void> {
  const { leadId } = job.data;

  logger.info({ leadId }, 'Processing SMS fallback');

  // Fetch lead
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
  });

  if (!lead) {
    logger.warn({ leadId }, 'Lead not found for SMS');
    return;
  }

  // Don't send SMS if lead is in terminal state
  if (['booked', 'not_interested', 'sms_sent', 'sms_replied'].includes(lead.state)) {
    logger.info({ leadId, state: lead.state }, 'Skipping SMS - lead in terminal/sms state');
    return;
  }

  try {
    // Send SMS via Vapi
    const smsResponse = await vapiClient.sendSms({
      to: lead.phoneE164,
      name: lead.name,
      preferredCar: lead.preferredCar || 'vehicle',
      bookingLink: SMS_BOOKING_LINK,
      dealerName: DEALER_NAME,
    });

    // Record SMS in database
    await prisma.smsMessage.create({
      data: {
        leadId: lead.id,
        direction: 'outbound',
        messageId: smsResponse.id,
        body: `Hi ${lead.name}, we tried calling about the ${lead.preferredCar || 'vehicle'} you viewed. Reply or visit ${SMS_BOOKING_LINK} to schedule a test drive. - ${DEALER_NAME}`,
        status: smsResponse.status,
      },
    });

    // Update lead state
    await prisma.lead.update({
      where: { id: leadId },
      data: { state: 'sms_sent' },
    });

    logger.info({
      leadId,
      messageId: smsResponse.id,
    }, 'SMS sent successfully');
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({
      leadId,
      error: errorMessage,
    }, 'Failed to send SMS');
    throw error; // Let BullMQ handle retry
  }
}

/**
 * Create and start the SMS worker
 */
export function createSmsWorker(): Worker {
  const worker = new Worker<SmsFallbackJobData>(
    'sms-fallback',
    processSmsJob,
    {
      connection: createRedisConnection(),
      concurrency: 5, // Process up to 5 SMS jobs concurrently
    }
  );

  worker.on('completed', (job) => {
    logger.info({ jobId: job.id, leadId: job.data.leadId }, 'SMS job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error({
      jobId: job?.id,
      leadId: job?.data.leadId,
      error: err.message,
    }, 'SMS job failed');
  });

  worker.on('error', (err) => {
    logger.error({ error: err.message }, 'SMS worker error');
  });

  logger.info('SMS worker started');

  return worker;
}
