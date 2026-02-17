import Redis, { RedisOptions } from 'ioredis';
import { createLogger } from './logger.js';

const logger = createLogger('redis');

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

// Parse the URL to check if it's using TLS (rediss://)
const isTLS = redisUrl.startsWith('rediss://');

// Common Redis options for BullMQ compatibility
export const redisOptions: RedisOptions = {
  maxRetriesPerRequest: null, // Required for BullMQ
  enableReadyCheck: false,
  tls: isTLS ? { rejectUnauthorized: false } : undefined,
  retryStrategy: (times) => {
    if (times > 10) {
      logger.error('Redis connection failed after 10 retries');
      return null;
    }
    return Math.min(times * 100, 3000);
  },
};

// Create a new Redis connection (for BullMQ workers that need their own connection)
export function createRedisConnection(): Redis {
  const connection = new Redis(redisUrl, redisOptions);
  
  connection.on('connect', () => {
    logger.info('Redis connected');
  });

  connection.on('error', (err) => {
    logger.error({ error: err.message }, 'Redis error');
  });

  connection.on('close', () => {
    logger.warn('Redis connection closed');
  });

  return connection;
}

// Default shared connection
export const redis = createRedisConnection();

export default redis;
