import pino from 'pino';

/**
 * Structured JSON logger using Pino.
 * All logs are output as JSON for easy parsing in production.
 * Sensitive data (API keys, etc.) should never be logged.
 */

const isDev = process.env.NODE_ENV !== 'production';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport: isDev
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
  formatters: {
    level: (label) => ({ level: label }),
  },
  base: {
    service: 'zol-vapi-outbound',
    env: process.env.NODE_ENV || 'development',
  },
  // Redact sensitive fields
  redact: {
    paths: ['apiKey', 'authorization', 'password', 'secret', '*.apiKey', '*.authorization'],
    censor: '[REDACTED]',
  },
});

// Create child loggers for different modules
export const createLogger = (module: string) => logger.child({ module });

export default logger;
