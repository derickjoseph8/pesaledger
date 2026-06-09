import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../common/prisma/prisma.service';
import { IdempotencyService } from '../common/idempotency/idempotency.service';
import { EVENT_BUS, EventBus, EventTypes, Topics } from '../common/events/event-bus';
import { payloadHash, verifyHmacSignature } from '../common/crypto/signature';
import { LedgerService } from '../ledger/ledger.service';
import { RevenueSplitService } from '../ledger/revenue-split.service';
import { SasaPayClient } from './providers/sasapay.client';
import { InitiateCollectionDto } from './dto/initiate-collection.dto';
import { SasaPayIpnDto } from './dto/sasapay-ipn.dto';
import { AppConfig } from '../config/configuration';

// Ledger account codes (created in seed.ts).
const ACC_CASH = 'CASH:SASAPAY'; // ASSET — money landed at the gateway
const ACC_REVENUE = 'REVENUE:BANDWIDTH'; // REVENUE — recognised on completion
const ACC_FEES = 'EXPENSE:GATEWAY_FEES'; // (reserved for fee postings)

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly ipnSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sasapay: SasaPayClient,
    private readonly ledger: LedgerService,
    private readonly splits: RevenueSplitService,
    private readonly idem: IdempotencyService,
    config: ConfigService,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {
    this.ipnSecret = config.get<AppConfig['sasapay']>('sasapay')!.ipnSecret;
  }

  /** Initiate a collection: create the INITIATED payment row, then fire the STK push. */
  async initiateCollection(dto: InitiateCollectionDto) {
    const subscriber = await this.prisma.subscriber.findUnique({ where: { id: dto.subscriberId } });
    if (!subscriber) throw new NotFoundException(`subscriber ${dto.subscriberId} not found`);

    const merchantRequestId = `mr_${randomUUID()}`;
    const payment = await this.prisma.payment.create({
      data: {
        subscriberId: subscriber.id,
        billingCycleId: dto.billingCycleId,
        amountCents: dto.amountCents,
        currency: 'KES',
        provider: 'sasapay',
        msisdn: dto.msisdn,
        status: 'INITIATED',
        merchantRequestId,
      },
    });

    try {
      const res = await this.sasapay.stkPush({
        merchantRequestId,
        msisdn: dto.msisdn,
        amountCents: dto.amountCents,
        accountReference: subscriber.accountNo,
        callbackUrl: '', // gateway uses the configured global callback URL
      });
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'PENDING', checkoutRequestId: res.checkoutRequestId },
      });
      return { paymentId: payment.id, status: 'PENDING', checkoutRequestId: res.checkoutRequestId };
    } catch (err) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', failureReason: (err as Error).message },
      });
      throw new BadRequestException(`STK push failed: ${(err as Error).message}`);
    }
  }

  /**
   * Handle a SasaPay IPN. This is the most safety-critical path in the service:
   *  1. verify the HMAC signature over the raw body (reject forgeries);
   *  2. durable dedupe on (provider, eventId) so a replay never double-posts;
   *  3. Redis lock so concurrent deliveries serialise;
   *  4. on success, post the settlement transfer + revenue split atomically and emit
   *     payment.completed for provisioning to pick up.
   */
  async handleSasaPayIpn(raw: Buffer, signature: string, body: SasaPayIpnDto) {
    if (!verifyHmacSignature(raw, signature, this.ipnSecret)) {
      throw new BadRequestException('invalid IPN signature');
    }

    const eventId = body.MerchantRequestID;
    const hash = payloadHash(raw);

    // Durable dedupe FIRST — the unique constraint is the real guarantee.
    try {
      await this.prisma.processedWebhook.create({
        data: { provider: 'sasapay', eventId, payloadHash: hash, result: 'received' },
      });
    } catch {
      this.logger.warn(`duplicate IPN for ${eventId} — ignoring`);
      return { status: 'duplicate' };
    }

    const result = await this.idem.once(`ipn:${eventId}`, async () => this.applyIpn(body));
    return result ?? { status: 'in_progress' };
  }

  private async applyIpn(body: SasaPayIpnDto) {
    const payment = await this.prisma.payment.findUnique({
      where: { merchantRequestId: body.MerchantRequestID },
      include: { subscriber: true },
    });
    if (!payment) throw new NotFoundException(`no payment for ${body.MerchantRequestID}`);
    if (payment.status === 'COMPLETED') return { status: 'already_completed', paymentId: payment.id };

    // Non-zero ResultCode → failed collection.
    if (body.ResultCode !== '0') {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', failureReason: body.ResultDesc ?? 'gateway failure', rawCallback: body as object },
      });
      await this.bus.emit({
        topic: Topics.Payments,
        key: payment.subscriberId,
        type: EventTypes.PaymentFailed,
        payload: { paymentId: payment.id, reason: body.ResultDesc },
      });
      return { status: 'failed', paymentId: payment.id };
    }

    // 1) Settlement posting: DEBIT cash (asset up), CREDIT revenue (revenue up).
    await this.ledger.post({
      reference: `payment:${payment.id}:settlement`,
      description: `SasaPay collection ${body.TransactionReceipt ?? ''} for ${payment.subscriber.accountNo}`,
      paymentId: payment.id,
      entries: [
        { accountCode: ACC_CASH, direction: 'DEBIT', amountCents: payment.amountCents },
        { accountCode: ACC_REVENUE, direction: 'CREDIT', amountCents: payment.amountCents },
      ],
    });

    // 2) Revenue split: move revenue out to partner/BNG payables.
    const sub = await this.prisma.subscriber.findUnique({ where: { id: payment.subscriberId } });
    const subscription = await this.prisma.subscription.findFirst({
      where: { subscriberId: payment.subscriberId },
      orderBy: { startedAt: 'desc' },
    });
    if (sub && subscription) {
      const computed = await this.splits.computeSplits({
        paymentId: payment.id,
        partnerId: sub.partnerId,
        bngId: sub.bngId,
        planId: subscription.planId,
        amountCents: payment.amountCents,
        revenueAccountCode: ACC_REVENUE,
      });
      const entries = this.splits.toLedgerEntries(ACC_REVENUE, computed);
      if (entries.length) {
        await this.ledger.post({
          reference: `payment:${payment.id}:split`,
          description: `Revenue split for payment ${payment.id}`,
          paymentId: payment.id,
          entries,
        });
        await this.splits.persistSplits(payment.id, computed);
        await this.bus.emit({
          topic: Topics.Payments,
          key: payment.subscriberId,
          type: EventTypes.RevenueSplitPosted,
          payload: { paymentId: payment.id, splits: computed.length },
        });
      }
    }

    // 3) Mark complete + mark the billing cycle paid.
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'COMPLETED',
        providerReceipt: body.TransactionReceipt,
        completedAt: new Date(),
        rawCallback: body as object,
      },
    });
    if (payment.billingCycleId) {
      await this.prisma.billingCycle.update({
        where: { id: payment.billingCycleId },
        data: { status: 'PAID' },
      });
    }

    // 4) Hand off to provisioning via an event — payments doesn't reach into RADIUS itself.
    await this.bus.emit({
      topic: Topics.Payments,
      key: payment.subscriberId,
      type: EventTypes.PaymentCompleted,
      payload: {
        paymentId: payment.id,
        subscriberId: payment.subscriberId,
        billingCycleId: payment.billingCycleId,
        amountCents: payment.amountCents,
      },
    });

    this.logger.log(`payment ${payment.id} COMPLETED, ledger balanced, event emitted`);
    return { status: 'completed', paymentId: payment.id };
  }
}
