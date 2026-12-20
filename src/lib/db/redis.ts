import Redis from 'ioredis';
import { logOutage } from './logOutage';

let redis: Redis | null = null;

export function getRedis(): Redis {
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
      lazyConnect: false,
      maxRetriesPerRequest: 2,
    });
    const outage = logOutage('Redis');
    redis.on('error', outage.down);
    redis.on('ready', outage.up);
  }
  return redis;
}
