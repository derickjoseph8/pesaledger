import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BillingService } from './billing.service';

/**
 * Hourly due-sweep. Kept thin on purpose: the cron only schedules, the lifecycle logic
 * lives in BillingService so it stays unit-testable without waiting on wall-clock time.
 */
@Injectable()
export class RenewalCron {
  private readonly logger = new Logger(RenewalCron.name);

  constructor(private readonly billing: BillingService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async sweep(): Promise<void> {
    const { toGrace, suspended } = await this.billing.runDueSweep();
    if (toGrace || suspended) {
      this.logger.log(`due-sweep: ${toGrace} → grace, ${suspended} suspended`);
    }
  }
}
