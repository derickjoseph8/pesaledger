import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Consumer, Kafka, Producer } from 'kafkajs';
import { DomainEvent, EventBus, EventHandler } from './event-bus';

/**
 * Kafka-backed event bus. `emit` produces with the event key as the message key so all
 * events for one subscriber land on the same partition and stay ordered. Handlers are
 * registered by event type and dispatched from a single consumer group.
 */
@Injectable()
export class KafkaEventBus implements EventBus, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KafkaEventBus.name);
  private producer!: Producer;
  private consumer!: Consumer;
  private readonly handlers = new Map<string, EventHandler[]>();
  private started = false;

  constructor(
    private readonly kafka: Kafka,
    private readonly groupId: string,
  ) {}

  async onModuleInit(): Promise<void> {
    this.producer = this.kafka.producer({ allowAutoTopicCreation: true, idempotent: true });
    this.consumer = this.kafka.consumer({ groupId: this.groupId });
    await this.producer.connect();
    await this.consumer.connect();
    await this.startConsumer();
    this.started = true;
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.started) return;
    await this.consumer.disconnect();
    await this.producer.disconnect();
  }

  async emit<T>(event: Omit<DomainEvent<T>, 'occurredAt'>): Promise<void> {
    const full: DomainEvent<T> = { ...event, occurredAt: new Date().toISOString() };
    await this.producer.send({
      topic: full.topic,
      messages: [{ key: full.key, value: JSON.stringify(full), headers: { type: full.type } }],
    });
  }

  subscribe<T>(type: string, handler: EventHandler<T>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as EventHandler);
    this.handlers.set(type, list);
  }

  private async startConsumer(): Promise<void> {
    const topics = new Set<string>(['payments.events', 'billing.events', 'provisioning.events']);
    await this.consumer.subscribe({ topics: [...topics], fromBeginning: false });
    await this.consumer.run({
      eachMessage: async ({ message }) => {
        if (!message.value) return;
        const event = JSON.parse(message.value.toString()) as DomainEvent;
        const list = this.handlers.get(event.type) ?? [];
        for (const h of list) {
          try {
            await h(event);
          } catch (err) {
            this.logger.error(`handler for ${event.type} failed: ${(err as Error).message}`);
            throw err; // surface to Kafka retry/DLQ rather than silently dropping
          }
        }
      },
    });
  }
}
