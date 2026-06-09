import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { LedgerService } from '../ledger/ledger.service';

export interface ReconReport {
  asOf: string;
  completedPaymentsCents: number; // what the gateway told us settled
  cashLedgerCents: number; // what the ledger says landed in CASH:SASAPAY
  driftCents: number; // must be 0
  trialBalanceCents: number; // global Σ entries — must be 0
  stuckPending: number; // payments PENDING beyond the callback SLA
  balanced: boolean;
}

const ACC_CASH = 'CASH:SASAPAY';
const PENDING_SLA_MIN = 15;

/**
 * Daily gateway↔ledger reconciliation. Two independent invariants:
 *   1. Σ(completed payments) === balance(CASH:SASAPAY)  — gateway agrees with the book.
 *   2. global trial balance === 0                        — the book agrees with itself.
 * Anything non-zero is surfaced (and in production would page) before finance ever sees it.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  async reconcile(now: Date = new Date()): Promise<ReconReport> {
    const completed = await this.prisma.payment.aggregate({
      where: { status: 'COMPLETED' },
      _sum: { amountCents: true },
    });
    const completedPaymentsCents = completed._sum.amountCents ?? 0;
    const cashLedgerCents = await this.ledger.balanceOf(ACC_CASH);
    const trialBalanceCents = await this.ledger.trialBalance();

    const slaCutoff = new Date(now.getTime() - PENDING_SLA_MIN * 60_000);
    const stuckPending = await this.prisma.payment.count({
      where: { status: { in: ['INITIATED', 'PENDING'] }, createdAt: { lt: slaCutoff } },
    });

    const driftCents = completedPaymentsCents - cashLedgerCents;
    const balanced = driftCents === 0 && trialBalanceCents === 0;

    const report: ReconReport = {
      asOf: now.toISOString(),
      completedPaymentsCents,
      cashLedgerCents,
      driftCents,
      trialBalanceCents,
      stuckPending,
      balanced,
    };
    if (!balanced) {
      this.logger.error(`RECONCILIATION DRIFT: ${JSON.stringify(report)}`);
    } else {
      this.logger.log(`reconciliation clean: ${completedPaymentsCents}c settled, trial balance 0`);
    }
    return report;
  }
}
