import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka } from 'kafkajs';
import { Logger } from '@nestjs/common';
import { EVENT_BUS } from './event-bus';
import { KafkaEventBus } from './kafka-event-bus';
import { InMemoryEventBus } from './inmemory-event-bus';
import { AppConfig } from '../../config/configuration';

/**
 * Picks the transport at boot: real Kafka when brokers are configured, otherwise the
 * in-memory bus. Domain modules inject EVENT_BUS and never know which one they got.
 */
@Global()
@Module({
  providers: [
    {
      provide: EVENT_BUS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const logger = new Logger('EventsModule');
        const kafkaCfg = config.get<AppConfig['kafka']>('kafka')!;
        if (kafkaCfg.brokers.length === 0) {
          logger.warn('No KAFKA_BROKERS configured — using in-memory event bus.');
          return new InMemoryEventBus();
        }
        logger.log(`Using Kafka event bus (${kafkaCfg.brokers.join(',')}).`);
        const kafka = new Kafka({ clientId: kafkaCfg.clientId, brokers: kafkaCfg.brokers });
        return new KafkaEventBus(kafka, kafkaCfg.groupId);
      },
    },
  ],
  exports: [EVENT_BUS],
})
export class EventsModule {}
