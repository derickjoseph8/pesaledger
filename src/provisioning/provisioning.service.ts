import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { EVENT_BUS, EventBus, EventTypes, Topics, DomainEvent } from '../common/events/event-bus';
import { RadiusService } from './radius.service';

interface PaymentCompletedPayload {
  paymentId: string;
  subscriberId: string;
  billingCycleId?: string | null;
  amountCents: number;
}

/**
 * The completion handler that bridges a confirmed payment to subscriber activation —
 * the exact seam called out in the JD. It subscribes to payment.completed (it does NOT
 * get called inline by PaymentsService), so payment confirmation and network activation
 * are decoupled and independently retryable.
 *
 * Activation = flip the subscriber to ACTIVE and write the FreeRADIUS login (radcheck +
 * radusergroup) so the PPPoE session authenticates against the plan's group. The actual
 * rlm_sql writes live in RadiusService.
 */
@Injectable()
export class ProvisioningService implements OnModuleInit {
  private readonly logger = new Logger(ProvisioningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly radius: RadiusService,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  onModuleInit(): void {
    this.bus.subscribe<PaymentCompletedPayload>(EventTypes.PaymentCompleted, (e) => this.onPaymentCompleted(e));
  }

  private async onPaymentCompleted(event: DomainEvent<PaymentCompletedPayload>): Promise<void> {
    const { subscriberId, paymentId } = event.payload;
    const subscriber = await this.prisma.subscriber.findUnique({
      where: { id: subscriberId },
      include: { subscriptions: { include: { plan: true }, orderBy: { startedAt: 'desc' }, take: 1 } },
    });
    if (!subscriber) {
      this.logger.error(`activation skipped: subscriber ${subscriberId} not found (payment ${paymentId})`);
      return;
    }

    const subscription = subscriber.subscriptions[0];
    const profile = subscription?.plan.radiusProfile ?? 'default';

    await this.prisma.$transaction([
      this.prisma.subscriber.update({ where: { id: subscriber.id }, data: { status: 'ACTIVE' } }),
      ...(subscription
        ? [this.prisma.subscription.update({ where: { id: subscription.id }, data: { status: 'ACTIVE' } })]
        : []),
    ]);

    await this.radius.provisionUser(subscriber.radiusUser, subscriber.pppoePassword, profile);

    await this.bus.emit({
      topic: Topics.Provisioning,
      key: subscriber.id,
      type: EventTypes.SubscriberActivated,
      payload: { subscriberId: subscriber.id, radiusUser: subscriber.radiusUser, profile },
    });
    this.logger.log(`subscriber ${subscriber.accountNo} ACTIVE — RADIUS login written, group '${profile}'`);
  }
}
