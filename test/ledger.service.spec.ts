import { LedgerService } from '../src/ledger/ledger.service';

/**
 * The ledger's core promise is that it cannot be made to hold an unbalanced book.
 * These tests exercise that invariant directly, plus posting idempotency, with a
 * lightweight Prisma mock (no DB needed).
 */
describe('LedgerService', () => {
  const accounts = [
    { id: 'a_cash', code: 'CASH:SASAPAY', currency: 'KES' },
    { id: 'a_rev', code: 'REVENUE:BANDWIDTH', currency: 'KES' },
  ];

  function makePrisma(existingTransfer: { id: string } | null = null) {
    const tx = {
      accountTransfer: {
        findUnique: jest.fn().mockResolvedValue(existingTransfer),
        create: jest.fn().mockResolvedValue({ id: 't_new' }),
      },
      account: { findMany: jest.fn().mockResolvedValue(accounts) },
    };
    return {
      $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
      _tx: tx,
    } as never;
  }

  const balanced = {
    reference: 'payment:p1:settlement',
    description: 'test',
    entries: [
      { accountCode: 'CASH:SASAPAY', direction: 'DEBIT' as const, amountCents: 250000 },
      { accountCode: 'REVENUE:BANDWIDTH', direction: 'CREDIT' as const, amountCents: 250000 },
    ],
  };

  it('rejects an unbalanced transfer (debits ≠ credits)', async () => {
    const svc = new LedgerService(makePrisma());
    await expect(
      svc.post({
        ...balanced,
        entries: [
          { accountCode: 'CASH:SASAPAY', direction: 'DEBIT', amountCents: 250000 },
          { accountCode: 'REVENUE:BANDWIDTH', direction: 'CREDIT', amountCents: 100000 },
        ],
      }),
    ).rejects.toThrow(/unbalanced/);
  });

  it('rejects a single-entry transfer', async () => {
    const svc = new LedgerService(makePrisma());
    await expect(
      svc.post({ ...balanced, entries: [balanced.entries[0]] }),
    ).rejects.toThrow(/at least two entries/);
  });

  it('rejects non-positive / non-integer amounts', async () => {
    const svc = new LedgerService(makePrisma());
    await expect(
      svc.post({
        ...balanced,
        entries: [
          { accountCode: 'CASH:SASAPAY', direction: 'DEBIT', amountCents: -1 },
          { accountCode: 'REVENUE:BANDWIDTH', direction: 'CREDIT', amountCents: -1 },
        ],
      }),
    ).rejects.toThrow(/positive integer/);
  });

  it('posts a balanced transfer inside a Serializable transaction', async () => {
    const prisma = makePrisma();
    const svc = new LedgerService(prisma);
    const res = await svc.post(balanced);
    expect(res).toEqual({ transferId: 't_new', reused: false });
    expect((prisma as never as { $transaction: jest.Mock }).$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'Serializable' }),
    );
  });

  it('is idempotent on reference — a retry reuses the existing transfer', async () => {
    const svc = new LedgerService(makePrisma({ id: 't_existing' }));
    const res = await svc.post(balanced);
    expect(res).toEqual({ transferId: 't_existing', reused: true });
  });
});
