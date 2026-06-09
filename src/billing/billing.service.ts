import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { EVENT_BUS, EventBus, EventTypes, Topics } from '../common/events/event-bus';

const GRACE_DAYS = 3;

/**
 * Subscription / billing-cycle lifecycle: open the next cycle on renewal, enforce a grace
 * window when a cycle goes unpaid, and suspend after grace. All driven off cycle.dueAt so
 * the renewal cron is a pure function of time + payment state.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  /** Open the next billing cycle for an active subscription. Idempotent per period. */
  async openNextCycle(subscriptionId: string, from: Date = new Date()): Promise<string> {
    const subscription = await this.prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      include: { plan: true },
    });
    const periodStart = from;
    const periodEnd = new Date(from.getTime() + subscription.plan.cycleDays * 86_400_000);

    const cycle = await this.prisma.billingCycle.create({
      data: {
        subscriptionId,
        periodStart,
        periodEnd,
        dueAt: periodEnd,
        amountCents: subscription.plan.priceCents,
        currency: subscription.plan.currency,
        status: 'OPEN',
      },
    });
    await this.bus.emit({
      topic: Topics.Billing,
      key: subscription.subscriberId,
      type: EventTypes.CycleRenewed,
      payload: { subscriptionId, cycleId: cycle.id, amountCents: subscription.plan.priceCents },
    });
    return cycle.id;
  }

  /**
   * Sweep due cycles: OPEN+past-due → GRACE; GRACE+past grace window → OVERDUE + suspend.
   * Returns counts so the cron can log a one-line summary.
   */
  async runDueSweep(now: Date = new Date()): Promise<{ toGrace: number; suspended: number }> {
    const overdue = await this.prisma.billingCycle.findMany({
      where: { status: { in: ['OPEN', 'GRACE'] }, dueAt: { lt: now } },
      include: { subscription: true },
    });

    let toGrace = 0;
    let suspended = 0;
    for (const cycle of overdue) {
      const graceDeadline = new Date(cycle.dueAt.getTime() + GRACE_DAYS * 86_400_000);
      if (cycle.status === 'OPEN') {
        await this.prisma.billingCycle.update({ where: { id: cycle.id }, data: { status: 'GRACE' } });
        await this.prisma.subscription.update({
          where: { id: cycle.subscriptionId },
          data: { status: 'GRACE' },
        });
        toGrace += 1;
        await this.bus.emit({
          topic: Topics.Billing,
          key: cycle.subscription.subscriberId,
          type: EventTypes.CycleOverdue,
          payload: { cycleId: cycle.id, phase: 'grace' },
        });
      } else if (now >= graceDeadline) {
        await this.prisma.billingCycle.update({ where: { id: cycle.id }, data: { status: 'OVERDUE' } });
        await this.prisma.subscription.update({
          where: { id: cycle.subscriptionId },
          data: { status: 'SUSPENDED' },
        });
        await this.prisma.subscriber.update({
          where: { id: cycle.subscription.subscriberId },
          data: { status: 'SUSPENDED' },
        });
        suspended += 1;
        await this.bus.emit({
          topic: Topics.Billing,
          key: cycle.subscription.subscriberId,
          type: EventTypes.CycleOverdue,
          payload: { cycleId: cycle.id, phase: 'suspended' },
        });
      }
    }
    return { toGrace, suspended };
  }
}
