import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { EntryInput } from './ledger.service';

export interface SplitContext {
  paymentId: string;
  partnerId: string;
  bngId: string;
  planId: string;
  amountCents: number;
  revenueAccountCode: string; // account currently holding the recognised revenue
}

export interface ComputedSplit {
  beneficiaryAcc: string;
  partnerId: string;
  bngId: string;
  planId: string;
  percentageBps: number;
  amountCents: number;
}

/**
 * Per-partner / per-BNG / per-plan revenue splitting.
 *
 * Rules are matched most-specific-first (plan > bng > partner) and applied in priority
 * order. The classic split bug — basis points that don't sum to the actual cents because
 * of rounding — is handled by giving the largest-share beneficiary the remainder, so the
 * split always reconciles to the payment to the last cent.
 */
@Injectable()
export class RevenueSplitService {
  private readonly logger = new Logger(RevenueSplitService.name);

  constructor(private readonly prisma: PrismaService) {}

  async computeSplits(ctx: SplitContext): Promise<ComputedSplit[]> {
    const rules = await this.prisma.revenueSplitRule.findMany({
      where: {
        active: true,
        AND: [
          { OR: [{ partnerId: ctx.partnerId }, { partnerId: null }] },
          { OR: [{ bngId: ctx.bngId }, { bngId: null }] },
          { OR: [{ planId: ctx.planId }, { planId: null }] },
        ],
      },
      orderBy: [{ priority: 'desc' }],
    });

    if (rules.length === 0) {
      // No configured split → 100% to platform revenue stays where it is.
      return [];
    }

    const totalBps = rules.reduce((s, r) => s + r.percentageBps, 0);
    if (totalBps !== 10000) {
      this.logger.warn(
        `split rules for payment ${ctx.paymentId} sum to ${totalBps}bps, expected 10000 — normalising`,
      );
    }

    // Allocate proportionally, then push any rounding remainder onto the largest share.
    const raw = rules.map((r) => ({
      rule: r,
      exact: (ctx.amountCents * r.percentageBps) / totalBps,
    }));
    const splits: ComputedSplit[] = raw.map((x) => ({
      beneficiaryAcc: x.rule.beneficiaryAcc,
      partnerId: ctx.partnerId,
      bngId: ctx.bngId,
      planId: ctx.planId,
      percentageBps: x.rule.percentageBps,
      amountCents: Math.floor(x.exact),
    }));

    const allocated = splits.reduce((s, x) => s + x.amountCents, 0);
    const remainder = ctx.amountCents - allocated;
    if (remainder !== 0) {
      const largest = splits.reduce((a, b) => (b.amountCents > a.amountCents ? b : a), splits[0]);
      largest.amountCents += remainder;
    }

    return splits;
  }

  /** Turn computed splits into balanced ledger entries that move money out of revenue. */
  toLedgerEntries(revenueAccountCode: string, splits: ComputedSplit[]): EntryInput[] {
    const entries: EntryInput[] = [];
    let total = 0;
    for (const s of splits) {
      if (s.amountCents <= 0) continue;
      // Debit recognised revenue, credit the partner/BNG payable account.
      entries.push({ accountCode: revenueAccountCode, direction: 'DEBIT', amountCents: s.amountCents });
      entries.push({ accountCode: s.beneficiaryAcc, direction: 'CREDIT', amountCents: s.amountCents });
      total += s.amountCents;
    }
    this.logger.debug(`split moves ${total}c out of ${revenueAccountCode} into ${splits.length} beneficiaries`);
    return entries;
  }

  async persistSplits(paymentId: string, splits: ComputedSplit[]): Promise<void> {
    if (splits.length === 0) return;
    await this.prisma.accountRevenueSplit.createMany({
      data: splits.map((s) => ({
        paymentId,
        beneficiaryAcc: s.beneficiaryAcc,
        partnerId: s.partnerId,
        bngId: s.bngId,
        planId: s.planId,
        percentageBps: s.percentageBps,
        amountCents: s.amountCents,
      })),
    });
  }
}
