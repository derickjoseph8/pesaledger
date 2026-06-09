import { Module } from '@nestjs/common';
import { BillingService } from './billing.service';
import { BillingController } from './billing.controller';
import { RenewalCron } from './renewal.cron';

@Module({
  controllers: [BillingController],
  providers: [BillingService, RenewalCron],
  exports: [BillingService],
})
export class BillingModule {}
