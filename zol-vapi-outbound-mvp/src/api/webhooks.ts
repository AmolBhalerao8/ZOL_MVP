import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { prisma } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { smsFallbackQueue, retryCallsQueue } from '../worker/queues.js';

const logger = createLogger('webhooks');

/**
 * Vapi Webhook Handler
 * 
 * Handles incoming webhook events from Vapi:
 * - no_answer / voicemail: Increment attempts, trigger SMS fallback
 * - call.completed: Store recording URL, update state to contacted
 * - transcript.ready: Attach transcript, run NLU for intent extraction
 * - sms.reply: Handle inbound SMS, mark for manual takeover
 * 
 * Security:
 * - Validates X-API-KEY header
 * - Supports HMAC signature validation as fallback
 */

const router = Router();

const API_KEY = process.env.API_KEY || '';
const SIGNING_SECRET = process.env.SIGNING_SECRET || '';
const MAX_ATTEMPTS = parseInt(process.env.MAX_ATTEMPTS || '3', 10);
const RETRY_BACKOFF_HOURS = parseInt(process.env.RETRY_BACKOFF_HOURS || '24', 10);

// Vapi webhook event types (actual format from Vapi)
type VapiEventType = 
  | 'assistant-request'
  | 'status-update'
  | 'speech-update'
  | 'conversation-update'
  | 'transcript'
  | 'end-of-call-report'
  | 'hang'
  | 'function-call'
  | 'tool-calls';

// Legacy event types (for backwards compatibility)
type LegacyEventType = 
  | 'no_answer'
  | 'voicemail'
  | 'call.completed'
  | 'call.ended'
  | 'transcript.ready'
  | 'recording.ready'
  | 'sms.reply';

type WebhookEventType = VapiEventType | LegacyEventType;

// Vapi message structure
interface VapiMessage {
  type: VapiEventType;
  call?: {
    id: string;
    status?: string;
    endedReason?: string;
  };
  transcript?: string;
  artifact?: {
    transcript?: string;
    recordingUrl?: string;
    messages?: Array<{ role: string; message: string }>;
  };
  status?: string;
  endedReason?: string;
  recordingUrl?: string;
  stereoRecordingUrl?: string;
}

interface WebhookPayload {
  type?: WebhookEventType;
  message?: VapiMessage;
  call_id?: string;
  lead_id?: string;
  phone?: string;
  recording_url?: string;
  transcript?: string;
  from?: string;
  timestamp?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Validate webhook signature using HMAC-SHA256
 */
function validateSignature(payload: string, signature: string | undefined): boolean {
  if (!signature || !SIGNING_SECRET) {
    return false;
  }

  const expectedSignature = crypto
    .createHmac('sha256', SIGNING_SECRET)
    .update(payload)
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(expectedSignature)
  );
}

/**
 * Authentication middleware for webhooks
 * Supports both API key and HMAC signature validation
 * Also allows Vapi webhooks through (they use server URL secret validation on their end)
 */
function authenticateWebhook(req: Request, res: Response, next: () => void): void {
  const apiKey = req.headers['x-api-key'] as string | undefined;
  const signature = req.headers['x-signature'] as string | undefined;
  const vapiSecret = req.headers['x-vapi-secret'] as string | undefined;

  // Check API key first
  if (apiKey && apiKey === API_KEY) {
    return next();
  }

  // Check Vapi secret header
  if (vapiSecret && vapiSecret === SIGNING_SECRET) {
    return next();
  }

  // Fallback to HMAC signature validation
  if (signature) {
    const rawBody = JSON.stringify(req.body);
    if (validateSignature(rawBody, signature)) {
      return next();
    }
  }

  // Allow Vapi webhooks in development (they come from Vapi's servers)
  // In production, configure Vapi to send x-vapi-secret header
  if (process.env.NODE_ENV === 'development') {
    logger.info({ ip: req.ip }, 'Allowing unauthenticated webhook in development mode');
    return next();
  }

  logger.warn({
    ip: req.ip,
    path: req.path,
  }, 'Webhook authentication failed');

  res.status(401).json({ error: 'Unauthorized' });
}

/**
 * Check if transcript indicates voicemail/answering machine
 */
function isVoicemailTranscript(transcript: string): boolean {
  const lowerTranscript = transcript.toLowerCase();
  
  // Common voicemail/answering machine phrases
  const voicemailPatterns = [
    'leave a message',
    'leave your message',
    'record your message',
    'press one for more options',
    'press 1 for more options',
    'you may hang up',
    'after the beep',
    'after the tone',
    'mailbox is full',
    'voicemail',
    'not available',
    'cannot take your call',
    'please leave',
    'save your message',
    'erase and rerecord',
    'cancel your message',
    'maximum number of attempts',
    'call cannot be processed',
    'the person you are calling',
    'is not available right now',
    'at the tone please record',
  ];
  
  return voicemailPatterns.some((pattern) => lowerTranscript.includes(pattern));
}

/**
 * Extract intent and slots from transcript using simple NLU
 * In production, replace with a proper NLU service (Dialogflow, Rasa, etc.)
 */
function extractIntentFromTranscript(transcript: string): {
  intent: 'book_appointment' | 'not_interested' | 'callback' | 'voicemail' | 'unknown';
  appointmentDate?: Date;
  appointmentNotes?: string;
} {
  const lowerTranscript = transcript.toLowerCase();

  // Check for voicemail FIRST - this takes priority
  if (isVoicemailTranscript(transcript)) {
    return { intent: 'voicemail' };
  }

  // Check for booking intent
  const bookingKeywords = ['book', 'schedule', 'appointment', 'come in', 'test drive', 'visit'];
  const hasBookingIntent = bookingKeywords.some((kw) => lowerTranscript.includes(kw));

  // Check for not interested
  const notInterestedKeywords = ['not interested', 'no thanks', 'stop calling', 'remove me', 'unsubscribe'];
  const isNotInterested = notInterestedKeywords.some((kw) => lowerTranscript.includes(kw));

  // Check for callback request
  const callbackKeywords = ['call back', 'callback', 'call me later', 'busy right now'];
  const wantsCallback = callbackKeywords.some((kw) => lowerTranscript.includes(kw));

  if (isNotInterested) {
    return { intent: 'not_interested' };
  }

  if (hasBookingIntent) {
    // Try to extract date/time (simplified - use a proper date parser in production)
    const dateMatch = transcript.match(/(\d{1,2}[\/\-]\d{1,2}[\/\-]?\d{0,4}|\d{1,2}(?:am|pm)?|\btomorrow\b|\btoday\b|\bnext week\b)/i);
    
    return {
      intent: 'book_appointment',
      appointmentNotes: dateMatch ? `Mentioned: ${dateMatch[0]}` : undefined,
    };
  }

  if (wantsCallback) {
    return { intent: 'callback' };
  }

  return { intent: 'unknown' };
}

/**
 * Handle no_answer or voicemail events
 * - Increment attempts
 * - Set state to no_answer
 * - Trigger SMS fallback if under max attempts
 */
async function handleNoAnswer(payload: WebhookPayload): Promise<void> {
  const callId = payload.call_id;
  
  if (!callId) {
    logger.warn('No call_id in no_answer webhook');
    return;
  }

  // Find lead by call ID
  const lead = await prisma.lead.findFirst({
    where: { vapiCallId: callId },
  });

  if (!lead) {
    logger.warn({ callId }, 'Lead not found for no_answer webhook');
    return;
  }

  logger.info({
    leadId: lead.id,
    callId,
    attempts: lead.attempts,
  }, 'Processing no_answer event');

  // Log the event
  await prisma.callEvent.create({
    data: {
      leadId: lead.id,
      vapiCallId: callId,
      eventType: payload.type || 'no_answer',
      payload: JSON.parse(JSON.stringify(payload)),
    },
  });

  // Update lead state
  await prisma.lead.update({
    where: { id: lead.id },
    data: {
      state: 'no_answer',
      lastAttemptAt: new Date(),
    },
  });

  // Trigger SMS fallback if under max attempts
  if (lead.attempts < MAX_ATTEMPTS) {
    logger.info({ leadId: lead.id }, 'Enqueueing SMS fallback');
    
    await smsFallbackQueue.add(
      'send-sms-fallback',
      { leadId: lead.id },
      { priority: 1 }
    );

    // Schedule retry with exponential backoff
    const backoffMs = RETRY_BACKOFF_HOURS * Math.pow(2, lead.attempts - 1) * 60 * 60 * 1000;
    const nextAttemptAt = new Date(Date.now() + backoffMs);

    await prisma.lead.update({
      where: { id: lead.id },
      data: { nextAttemptAt },
    });

    // Schedule retry job
    await retryCallsQueue.add(
      'scheduled-retry',
      { leadId: lead.id },
      { delay: backoffMs }
    );

    logger.info({
      leadId: lead.id,
      nextAttemptAt: nextAttemptAt.toISOString(),
      backoffHours: backoffMs / (60 * 60 * 1000),
    }, 'Scheduled retry call');
  } else {
    logger.info({ leadId: lead.id, attempts: lead.attempts }, 'Max attempts reached, no retry');
  }
}

/**
 * Handle call.completed event
 * - Store recording URL
 * - Update state to contacted (unless already booked)
 */
async function handleCallCompleted(payload: WebhookPayload): Promise<void> {
  const callId = payload.call_id;
  
  if (!callId) {
    logger.warn('No call_id in call.completed webhook');
    return;
  }

  const lead = await prisma.lead.findFirst({
    where: { vapiCallId: callId },
  });

  if (!lead) {
    logger.warn({ callId }, 'Lead not found for call.completed webhook');
    return;
  }

  logger.info({
    leadId: lead.id,
    callId,
    hasRecording: !!payload.recording_url,
  }, 'Processing call.completed event');

  // Log the event
  await prisma.callEvent.create({
    data: {
      leadId: lead.id,
      vapiCallId: callId,
      eventType: 'call.completed',
      payload: JSON.parse(JSON.stringify(payload)),
    },
  });

  // Update lead - don't overwrite booked state
  const updateData: Record<string, unknown> = {};
  
  if (payload.recording_url) {
    updateData.recordingUrl = payload.recording_url;
  }

  // Only update state if not already booked or not_interested
  if (!['booked', 'not_interested'].includes(lead.state)) {
    updateData.state = 'contacted';
  }

  if (Object.keys(updateData).length > 0) {
    await prisma.lead.update({
      where: { id: lead.id },
      data: updateData,
    });
  }

  logger.info({ leadId: lead.id, state: updateData.state || lead.state }, 'Call completed processed');
}

/**
 * Handle transcript.ready event
 * - Attach transcript to lead
 * - Run NLU to extract intent
 * - Update state based on intent (book_appointment -> booked, not_interested -> not_interested)
 */
async function handleTranscriptReady(payload: WebhookPayload): Promise<void> {
  const callId = payload.call_id;
  const transcript = payload.transcript;
  
  if (!callId) {
    logger.warn('No call_id in transcript.ready webhook');
    return;
  }

  if (!transcript) {
    logger.warn({ callId }, 'No transcript in transcript.ready webhook');
    return;
  }

  const lead = await prisma.lead.findFirst({
    where: { vapiCallId: callId },
  });

  if (!lead) {
    logger.warn({ callId }, 'Lead not found for transcript.ready webhook');
    return;
  }

  logger.info({
    leadId: lead.id,
    callId,
    transcriptLength: transcript.length,
  }, 'Processing transcript.ready event');

  // Log the event
  await prisma.callEvent.create({
    data: {
      leadId: lead.id,
      vapiCallId: callId,
      eventType: 'transcript.ready',
      payload: JSON.parse(JSON.stringify(payload)),
    },
  });

  // Extract intent from transcript
  const nluResult = extractIntentFromTranscript(transcript);
  
  logger.info({
    leadId: lead.id,
    intent: nluResult.intent,
  }, 'NLU intent extracted');

  // Update lead with transcript and intent-based state
  const updateData: Record<string, unknown> = {
    transcript,
  };

  if (nluResult.intent === 'book_appointment') {
    updateData.state = 'booked';
    if (nluResult.appointmentNotes) {
      updateData.appointmentNotes = nluResult.appointmentNotes;
    }
    logger.info({ leadId: lead.id }, 'Lead marked as booked based on transcript');
  } else if (nluResult.intent === 'not_interested') {
    updateData.state = 'not_interested';
    logger.info({ leadId: lead.id }, 'Lead marked as not_interested based on transcript');
  }

  await prisma.lead.update({
    where: { id: lead.id },
    data: updateData,
  });
}

/**
 * Handle recording.ready event
 * - Store recording URL
 */
async function handleRecordingReady(payload: WebhookPayload): Promise<void> {
  const callId = payload.call_id;
  const recordingUrl = payload.recording_url;
  
  if (!callId || !recordingUrl) {
    logger.warn('Missing call_id or recording_url in recording.ready webhook');
    return;
  }

  const lead = await prisma.lead.findFirst({
    where: { vapiCallId: callId },
  });

  if (!lead) {
    logger.warn({ callId }, 'Lead not found for recording.ready webhook');
    return;
  }

  logger.info({
    leadId: lead.id,
    callId,
  }, 'Processing recording.ready event');

  // Log the event
  await prisma.callEvent.create({
    data: {
      leadId: lead.id,
      vapiCallId: callId,
      eventType: 'recording.ready',
      payload: JSON.parse(JSON.stringify(payload)),
    },
  });

  await prisma.lead.update({
    where: { id: lead.id },
    data: { recordingUrl },
  });

  logger.info({ leadId: lead.id }, 'Recording URL saved');
}

/**
 * Handle sms.reply event
 * - Create SMS thread entry
 * - Mark state as sms_replied
 * - Check for STOP keyword for unsubscribe
 */
async function handleSmsReply(payload: WebhookPayload): Promise<void> {
  const phone = payload.from || payload.phone;
  const smsBody = payload.transcript; // SMS body comes in transcript field for legacy format
  
  if (!phone || !smsBody) {
    logger.warn('Missing phone or message in sms.reply webhook');
    return;
  }

  // Find lead by phone
  const lead = await prisma.lead.findFirst({
    where: { phoneE164: phone },
  });

  if (!lead) {
    logger.warn({ phone: phone.slice(0, -4) + '****' }, 'Lead not found for SMS reply');
    return;
  }

  logger.info({
    leadId: lead.id,
    messageLength: smsBody.length,
  }, 'Processing sms.reply event');

  // Check for STOP/unsubscribe
  const stopKeywords = ['stop', 'unsubscribe', 'cancel', 'quit', 'end'];
  const isStopRequest = stopKeywords.some((kw) => smsBody.toLowerCase().trim() === kw);

  // Record the SMS
  await prisma.smsMessage.create({
    data: {
      leadId: lead.id,
      direction: 'inbound',
      body: smsBody,
      status: 'received',
    },
  });

  if (isStopRequest) {
    // Handle unsubscribe - TCPA compliance
    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        state: 'not_interested',
        consentForCall: false,
      },
    });
    logger.info({ leadId: lead.id }, 'Lead unsubscribed via SMS STOP');
  } else {
    // Mark for manual takeover or autopilot
    await prisma.lead.update({
      where: { id: lead.id },
      data: { state: 'sms_replied' },
    });
    logger.info({ leadId: lead.id }, 'Lead marked as sms_replied for follow-up');
  }
}

/**
 * Handle Vapi end-of-call-report event
 * This contains the transcript, recording URL, and call summary
 */
async function handleEndOfCallReport(message: VapiMessage): Promise<void> {
  const callId = message.call?.id;
  
  if (!callId) {
    logger.warn('No call_id in end-of-call-report webhook');
    return;
  }

  const lead = await prisma.lead.findFirst({
    where: { vapiCallId: callId },
  });

  if (!lead) {
    logger.warn({ callId }, 'Lead not found for end-of-call-report webhook');
    return;
  }

  logger.info({
    leadId: lead.id,
    callId,
    endedReason: message.endedReason,
    hasRecording: !!message.recordingUrl || !!message.artifact?.recordingUrl,
    hasTranscript: !!message.transcript || !!message.artifact?.transcript,
  }, 'Processing end-of-call-report event');

  // Log the event
  await prisma.callEvent.create({
    data: {
      leadId: lead.id,
      vapiCallId: callId,
      eventType: 'end-of-call-report',
      payload: JSON.parse(JSON.stringify(message)),
    },
  });

  // Extract data from message
  const recordingUrl = message.recordingUrl || message.artifact?.recordingUrl;
  const transcript = message.transcript || message.artifact?.transcript;
  const endedReason = message.endedReason || message.call?.endedReason;

  logger.info({ leadId: lead.id, endedReason }, 'Call ended reason');

  // Build update data
  const updateData: Record<string, unknown> = {};

  if (recordingUrl) {
    updateData.recordingUrl = recordingUrl;
  }

  // Check endedReason FIRST - this takes priority over transcript analysis
  // Vapi endedReason values for no answer scenarios:
  // - 'customer-did-not-answer' - call rang but wasn't picked up
  // - 'customer-busy' - customer declined/busy
  // - 'customer-ended-call' - customer hung up/declined quickly
  // - 'voicemail' - went to voicemail
  // - 'no-answer' - alternative format
  // - 'machine-detected' - answering machine
  const noAnswerReasons = [
    'customer-did-not-answer',
    'customer-busy', 
    'customer-ended-call',
    'voicemail',
    'no-answer',
    'machine-detected',
    'assistant-error',
    'phone-call-provider-closed-websocket',
    // SIP/connection errors - invalid/disconnected numbers
    'call.in-progress.error-sip-outbound-call-failed-to-connect',
    'sip-outbound-call-failed-to-connect',
    'call-failed',
    'failed',
    'error'
  ];
  
  // Also check if endedReason contains error patterns
  const isErrorReason = endedReason && (
    endedReason.includes('error') || 
    endedReason.includes('failed') ||
    endedReason.includes('invalid')
  );

  if (endedReason && (noAnswerReasons.includes(endedReason) || isErrorReason)) {
    updateData.state = 'no_answer';
    updateData.attempts = lead.attempts + 1;
    
    // Trigger SMS fallback
    if (lead.attempts < MAX_ATTEMPTS) {
      await smsFallbackQueue.add('send-sms-fallback', { leadId: lead.id }, { priority: 1 });
      logger.info({ leadId: lead.id, endedReason }, 'SMS fallback enqueued after no answer');
    }
    
    logger.info({ leadId: lead.id, endedReason }, 'Lead marked as no_answer');
  } else if (transcript) {
    // Analyze transcript
    updateData.transcript = transcript;
    
    // Check for very short transcript (indicates call was declined/hung up quickly)
    // A real conversation would have more content - short transcripts mean no real engagement
    const isShortTranscript = transcript.length < 100 || !transcript.includes('User:');
    
    if (isShortTranscript) {
      // Short transcript = no real conversation = treat as no_answer
      updateData.state = 'no_answer';
      updateData.attempts = lead.attempts + 1;
      
      if (lead.attempts < MAX_ATTEMPTS) {
        await smsFallbackQueue.add('send-sms-fallback', { leadId: lead.id }, { priority: 1 });
        logger.info({ leadId: lead.id }, 'SMS fallback enqueued after short/no-engagement call');
      }
      
      logger.info({ leadId: lead.id, transcriptLength: transcript.length }, 'Lead marked as no_answer (short transcript - no real engagement)');
    } else {
      // Run NLU on transcript only if there was real engagement
      const nluResult = extractIntentFromTranscript(transcript);
      logger.info({ leadId: lead.id, intent: nluResult.intent }, 'NLU intent extracted');

      // Handle voicemail detection from transcript
      if (nluResult.intent === 'voicemail') {
        updateData.state = 'no_answer';
        updateData.attempts = lead.attempts + 1;
        
        // Trigger SMS fallback for voicemail
        if (lead.attempts < MAX_ATTEMPTS) {
          await smsFallbackQueue.add('send-sms-fallback', { leadId: lead.id }, { priority: 1 });
          logger.info({ leadId: lead.id }, 'SMS fallback enqueued after voicemail detected');
        }
        
        logger.info({ leadId: lead.id }, 'Lead marked as no_answer (voicemail detected from transcript)');
      } else if (nluResult.intent === 'book_appointment') {
        updateData.state = 'booked';
        if (nluResult.appointmentNotes) {
          updateData.appointmentNotes = nluResult.appointmentNotes;
        }
        logger.info({ leadId: lead.id }, 'Lead marked as booked based on transcript');
      } else if (nluResult.intent === 'not_interested') {
        updateData.state = 'not_interested';
        logger.info({ leadId: lead.id }, 'Lead marked as not_interested based on transcript');
      } else {
        // Default to contacted if call completed normally with real engagement
        if (!['booked', 'not_interested'].includes(lead.state)) {
          updateData.state = 'contacted';
        }
      }
    }
  } else {
    // No transcript and no recognized endedReason - default to contacted
    if (!['booked', 'not_interested'].includes(lead.state)) {
      updateData.state = 'contacted';
    }
  }

  if (Object.keys(updateData).length > 0) {
    await prisma.lead.update({
      where: { id: lead.id },
      data: updateData,
    });
  }

  logger.info({ leadId: lead.id, state: updateData.state || lead.state }, 'End-of-call-report processed');
}

/**
 * Main webhook endpoint
 * POST /webhooks/vapi
 */
router.post('/vapi', authenticateWebhook, async (req: Request, res: Response) => {
  const payload = req.body as WebhookPayload;
  
  // Vapi uses 'message.type' for server messages
  const vapiMessage = payload.message;
  const eventType = payload.type || vapiMessage?.type;
  const callId = payload.call_id || vapiMessage?.call?.id;

  logger.info({
    eventType,
    callId,
  }, 'Webhook received');

  try {
    // Handle Vapi's actual event format
    if (vapiMessage) {
      switch (vapiMessage.type) {
        case 'end-of-call-report':
          await handleEndOfCallReport(vapiMessage);
          break;
        
        case 'status-update':
          // Log status updates but don't process them
          logger.debug({ callId, status: vapiMessage.status }, 'Status update received');
          break;
        
        case 'transcript':
        case 'speech-update':
        case 'conversation-update':
          // These are real-time events, we wait for end-of-call-report for final data
          break;
        
        default:
          logger.debug({ eventType: vapiMessage.type }, 'Unhandled Vapi event type');
      }
    } else {
      // Handle legacy event format
      switch (payload.type) {
        case 'no_answer':
        case 'voicemail':
          await handleNoAnswer(payload);
          break;
        
        case 'call.completed':
        case 'call.ended':
          await handleCallCompleted(payload);
          break;
        
        case 'transcript.ready':
          await handleTranscriptReady(payload);
          break;
        
        case 'recording.ready':
          await handleRecordingReady(payload);
          break;
        
        case 'sms.reply':
          await handleSmsReply(payload);
          break;
        
        default:
          logger.debug({ eventType: payload.type }, 'Unhandled legacy event type');
      }
    }

    res.status(200).json({ success: true });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({
      eventType,
      error: errorMessage,
    }, 'Webhook processing error');
    
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
