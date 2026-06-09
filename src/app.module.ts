import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import configuration from './config/configuration';
import { PrismaModule } from './common/prisma/prisma.module';
import { EventsModule } from './common/events/events.module';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { LedgerModule } from './ledger/ledger.module';
import { PaymentsModule } from './payments/payments.module';
import { ProvisioningModule } from './provisioning/provisioning.module';
import { BillingModule } from './billing/billing.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
    ScheduleModule.forRoot(),
    PrismaModule,
    EventsModule,
    IdempotencyModule,
    LedgerModule,
    PaymentsModule,
    ProvisioningModule,
    BillingModule,
    ReconciliationModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
