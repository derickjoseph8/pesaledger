import { Injectable, Logger } from '@nestjs/common';
import { DomainEvent, EventBus, EventHandler } from './event-bus';

/**
 * In-memory event bus used when no Kafka brokers are configured. Same contract as the
 * Kafka adapter so handlers are identical; dispatch is async and isolated so one failing
 * handler does not break the others.
 */
@Injectable()
export class InMemoryEventBus implements EventBus {
  private readonly logger = new Logger(InMemoryEventBus.name);
  private readonly handlers = new Map<string, EventHandler[]>();

  async emit<T>(event: Omit<DomainEvent<T>, 'occurredAt'>): Promise<void> {
    const full: DomainEvent<T> = { ...event, occurredAt: new Date().toISOString() };
    const list = this.handlers.get(full.type) ?? [];
    await Promise.all(
      list.map(async (h) => {
        try {
          await h(full as DomainEvent);
        } catch (err) {
          this.logger.error(`handler for ${full.type} failed: ${(err as Error).message}`);
        }
      }),
    );
  }

  subscribe<T>(type: string, handler: EventHandler<T>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as EventHandler);
    this.handlers.set(type, list);
  }
}
