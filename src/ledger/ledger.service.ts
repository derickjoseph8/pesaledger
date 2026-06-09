import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';

export interface EntryInput {
  accountCode: string;
  direction: 'DEBIT' | 'CREDIT';
  amountCents: number;
}

export interface TransferInput {
  reference: string; // idempotency key for the posting
  description: string;
  paymentId?: string;
  entries: EntryInput[];
}

/**
 * The double-entry ledger. Every posting goes through `post()`, which:
 *   1. validates Σ(debits) === Σ(credits) and rejects an unbalanced set up front;
 *   2. runs inside a Serializable transaction so concurrent postings can't interleave
 *      into a torn write;
 *   3. is idempotent on `reference` — a retried post returns the existing transfer
 *      instead of double-booking.
 *
 * Nothing in the system is allowed to write to account_ledger_entries except through here.
 */
@Injectable()
export class LedgerService {
  private readonly logger = new Logger(LedgerService.name);

  constructor(private readonly prisma: PrismaService) {}

  async post(input: TransferInput): Promise<{ transferId: string; reused: boolean }> {
    this.assertBalanced(input.entries);

    return this.prisma.$transaction(
      async (tx) => {
        // Idempotency: reference is unique. If it exists, this is a retry — reuse it.
        const existing = await tx.accountTransfer.findUnique({ where: { reference: input.reference } });
        if (existing) {
          this.logger.debug(`transfer ${input.reference} already posted — reusing`);
          return { transferId: existing.id, reused: true };
        }

        const accounts = await this.resolveAccounts(tx, input.entries);

        const transfer = await tx.accountTransfer.create({
          data: {
            reference: input.reference,
            description: input.description,
            paymentId: input.paymentId,
            entries: {
              create: input.entries.map((e) => ({
                accountId: accounts[e.accountCode].id,
                direction: e.direction,
                amountCents: e.amountCents,
                currency: accounts[e.accountCode].currency,
              })),
            },
          },
        });

        return { transferId: transfer.id, reused: false };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  /** Current balance of an account = Σdebits − Σcredits (asset-normal sign convention). */
  async balanceOf(accountCode: string): Promise<number> {
    const account = await this.prisma.account.findUnique({ where: { code: accountCode } });
    if (!account) throw new BadRequestException(`unknown account ${accountCode}`);
    const grouped = await this.prisma.accountLedgerEntry.groupBy({
      by: ['direction'],
      where: { accountId: account.id },
      _sum: { amountCents: true },
    });
    const sum = (d: 'DEBIT' | 'CREDIT') =>
      grouped.find((g) => g.direction === d)?._sum.amountCents ?? 0;
    return sum('DEBIT') - sum('CREDIT');
  }

  /** Global trial balance — Σ of every entry in the book must be exactly zero. */
  async trialBalance(): Promise<number> {
    const grouped = await this.prisma.accountLedgerEntry.groupBy({
      by: ['direction'],
      _sum: { amountCents: true },
    });
    const sum = (d: 'DEBIT' | 'CREDIT') =>
      grouped.find((g) => g.direction === d)?._sum.amountCents ?? 0;
    return sum('DEBIT') - sum('CREDIT');
  }

  private assertBalanced(entries: EntryInput[]): void {
    if (entries.length < 2) {
      throw new BadRequestException('a transfer needs at least two entries');
    }
    let net = 0;
    for (const e of entries) {
      if (!Number.isInteger(e.amountCents) || e.amountCents <= 0) {
        throw new BadRequestException('entry amounts must be positive integer minor units');
      }
      net += e.direction === 'DEBIT' ? e.amountCents : -e.amountCents;
    }
    if (net !== 0) {
      throw new BadRequestException(`unbalanced transfer: debits − credits = ${net}`);
    }
  }

  private async resolveAccounts(
    tx: Prisma.TransactionClient,
    entries: EntryInput[],
  ): Promise<Record<string, { id: string; currency: string }>> {
    const codes = [...new Set(entries.map((e) => e.accountCode))];
    const rows = await tx.account.findMany({ where: { code: { in: codes } } });
    const map: Record<string, { id: string; currency: string }> = {};
    for (const r of rows) map[r.code] = { id: r.id, currency: r.currency };
    const missing = codes.filter((c) => !map[c]);
    if (missing.length) throw new BadRequestException(`unknown account(s): ${missing.join(', ')}`);
    return map;
  }
}
