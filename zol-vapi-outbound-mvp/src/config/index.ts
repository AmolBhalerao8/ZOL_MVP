import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Configuration schema with validation using Zod.
 * All environment variables are validated at startup to fail fast on misconfiguration.
 */
const configSchema = z.object({
  // Vapi Configuration
  vapiApiKey: z.string().min(1, 'VAPI_API_KEY is required'),
  vapiPhoneNumberId: z.string().min(1, 'VAPI_PHONE_NUMBER_ID is required'),
  vapiAssistantId: z.string().default('zol_sales_assistant_v1'),
  vapiBaseUrl: z.string().url().default('https://api.vapi.ai'),

  // Application Configuration
  baseUrl: z.string().url().default('http://localhost:3000'),
  port: z.coerce.number().default(3000),
  nodeEnv: z.enum(['development', 'production', 'test']).default('development'),

  // Concurrency & Timing Configuration
  // MAX_CONCURRENT_CALLS: Controls how many calls can be launched simultaneously.
  // This is critical for the 30-second guarantee - with jitter of 0-5s and 10 concurrent calls,
  // we can process ~60 leads in 30 seconds (6 batches * 10 calls).
  maxConcurrentCalls: z.coerce.number().min(1).max(100).default(10),
  
  // CALL_LAUNCH_JITTER_SECONDS: Random delay (0 to this value) before each call launch.
  // Prevents exact simultaneous bursts which could trigger rate limits.
  // With 5s jitter and 10 concurrent calls, each batch takes ~5s max.
  callLaunchJitterSeconds: z.coerce.number().min(0).max(10).default(5),
  
  // MAX_ATTEMPTS: Maximum call attempts per lead before giving up.
  maxAttempts: z.coerce.number().min(1).max(10).default(3),
  
  // RETRY_BACKOFF_HOURS: Base backoff time in hours (exponential: 24, 48, 96...).
  retryBackoffHours: z.coerce.number().min(1).default(24),

  // Database Configuration
  databaseUrl: z.string().min(1, 'DATABASE_URL is required'),

  // Redis Configuration
  redisUrl: z.string().default('redis://localhost:6379'),

  // Security
  apiKey: z.string().min(1, 'API_KEY is required'),
  signingSecret: z.string().min(1, 'SIGNING_SECRET is required'),

  // S3-Compatible Storage
  s3Endpoint: z.string().optional(),
  s3AccessKey: z.string().optional(),
  s3SecretKey: z.string().optional(),
  s3Bucket: z.string().default('zol-recordings'),
  s3Region: z.string().default('us-east-1'),

  // SMS Configuration
  smsBookingLink: z.string().url().default('https://yourdealership.com/book'),
  dealerName: z.string().default('Your Dealership'),

  // Logging
  logLevel: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
});

type Config = z.infer<typeof configSchema>;

function loadConfig(): Config {
  const result = configSchema.safeParse({
    vapiApiKey: process.env.VAPI_API_KEY,
    vapiPhoneNumberId: process.env.VAPI_PHONE_NUMBER_ID,
    vapiAssistantId: process.env.VAPI_ASSISTANT_ID,
    vapiBaseUrl: process.env.VAPI_BASE_URL,
    baseUrl: process.env.BASE_URL,
    port: process.env.PORT,
    nodeEnv: process.env.NODE_ENV,
    maxConcurrentCalls: process.env.MAX_CONCURRENT_CALLS,
    callLaunchJitterSeconds: process.env.CALL_LAUNCH_JITTER_SECONDS,
    maxAttempts: process.env.MAX_ATTEMPTS,
    retryBackoffHours: process.env.RETRY_BACKOFF_HOURS,
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    apiKey: process.env.API_KEY,
    signingSecret: process.env.SIGNING_SECRET,
    s3Endpoint: process.env.S3_ENDPOINT,
    s3AccessKey: process.env.S3_ACCESS_KEY,
    s3SecretKey: process.env.S3_SECRET_KEY,
    s3Bucket: process.env.S3_BUCKET,
    s3Region: process.env.S3_REGION,
    smsBookingLink: process.env.SMS_BOOKING_LINK,
    dealerName: process.env.DEALER_NAME,
    logLevel: process.env.LOG_LEVEL,
  });

  if (!result.success) {
    console.error('Configuration validation failed:');
    result.error.issues.forEach((issue) => {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    });
    throw new Error('Invalid configuration');
  }

  return result.data;
}

// Export singleton config - validates on first import
export const config = loadConfig();

// Export type for use in other modules
export type { Config };
