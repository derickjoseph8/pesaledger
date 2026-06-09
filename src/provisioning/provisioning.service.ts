import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { EVENT_BUS, EventBus, EventTypes, Topics, DomainEvent } from '../common/events/event-bus';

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
 * Activation = flip the subscriber to ACTIVE and push the plan's RADIUS profile to the
 * NAS (FreeRADIUS). Provisioning is modelled here; the radiusUser + radiusProfile are
 * the attributes a real CoA / rlm_rest push would carry.
 */
@Injectable()
export class ProvisioningService implements OnModuleInit {
  private readonly logger = new Logger(ProvisioningService.name);

  constructor(
    private readonly prisma: PrismaService,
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

    await this.pushRadiusProfile(subscriber.radiusUser, profile);

    await this.bus.emit({
      topic: Topics.Provisioning,
      key: subscriber.id,
      type: EventTypes.SubscriberActivated,
      payload: { subscriberId: subscriber.id, radiusUser: subscriber.radiusUser, profile },
    });
    this.logger.log(`subscriber ${subscriber.accountNo} ACTIVE — RADIUS profile '${profile}' applied`);
  }

  /**
   * Apply the rate-limit/plan profile to the NAS. In production this is an rlm_rest write
   * + a RADIUS CoA (Change-of-Authorization) so an already-online session picks up the
   * new plan without reconnecting. Modelled here as the provisioning boundary.
   */
  private async pushRadiusProfile(radiusUser: string, profile: string): Promise<void> {
    this.logger.debug(`RADIUS: set ${radiusUser} → group '${profile}', sending CoA`);
    // await this.radius.upsertUser(radiusUser, profile); await this.radius.coa(radiusUser);
  }
}
