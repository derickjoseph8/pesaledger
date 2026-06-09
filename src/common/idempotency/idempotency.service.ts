import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Two-layer idempotency:
 *  - Redis SET NX EX gives a fast in-flight lock so two concurrent IPN deliveries for the
 *    same event can't both enter the critical section.
 *  - The durable ProcessedWebhook unique constraint (checked in PaymentsService) is the
 *    source of truth that survives a Redis flush.
 *
 * Redis is the optimisation; Postgres is the guarantee.
 */
@Injectable()
export class IdempotencyService implements OnModuleDestroy {
  private readonly logger = new Logger(IdempotencyService.name);
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    this.redis = new Redis(config.get<string>('redisUrl')!, { maxRetriesPerRequest: 2, lazyConnect: true });
    this.redis.connect().catch((e) => this.logger.warn(`Redis connect deferred: ${e.message}`));
  }

  /** Acquire a short-lived processing lock. Returns false if another worker holds it. */
  async acquire(key: string, ttlSeconds = 60): Promise<boolean> {
    const res = await this.redis.set(`idem:${key}`, '1', 'EX', ttlSeconds, 'NX');
    return res === 'OK';
  }

  async release(key: string): Promise<void> {
    await this.redis.del(`idem:${key}`);
  }

  /** Run `fn` at most once for `key`; concurrent callers get `null`. */
  async once<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    if (!(await this.acquire(key))) {
      this.logger.debug(`idempotency lock busy for ${key}`);
      return null;
    }
    try {
      return await fn();
    } finally {
      await this.release(key);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }
}
