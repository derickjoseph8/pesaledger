import { RevenueSplitService } from '../src/ledger/revenue-split.service';

/**
 * The split engine must always reconcile to the payment to the last cent, even when the
 * basis-point math doesn't divide cleanly. That's the bug these tests guard.
 */
describe('RevenueSplitService', () => {
  function makePrisma(rules: Array<Record<string, unknown>>) {
    return {
      revenueSplitRule: { findMany: jest.fn().mockResolvedValue(rules) },
    } as never;
  }

  const ctx = {
    paymentId: 'p1',
    partnerId: 'partner1',
    bngId: 'bng1',
    planId: 'plan1',
    revenueAccountCode: 'REVENUE:BANDWIDTH',
  };

  it('splits 70/30 exactly when it divides cleanly', async () => {
    const svc = new RevenueSplitService(
      makePrisma([
        { beneficiaryAcc: 'PAYABLE:PARTNER:partner1', percentageBps: 7000, priority: 10 },
        { beneficiaryAcc: 'REVENUE:BANDWIDTH', percentageBps: 3000, priority: 10 },
      ]),
    );
    const splits = await svc.computeSplits({ ...ctx, amountCents: 250000 });
    expect(splits.map((s) => s.amountCents)).toEqual([175000, 75000]);
    expect(splits.reduce((s, x) => s + x.amountCents, 0)).toBe(250000);
  });

  it('pushes the rounding remainder onto the largest share so it reconciles to the cent', async () => {
    const svc = new RevenueSplitService(
      makePrisma([
        { beneficiaryAcc: 'PAYABLE:PARTNER:partner1', percentageBps: 6667, priority: 10 },
        { beneficiaryAcc: 'REVENUE:BANDWIDTH', percentageBps: 3333, priority: 10 },
      ]),
    );
    const splits = await svc.computeSplits({ ...ctx, amountCents: 1000 });
    // 666.7 / 333.3 → floor 666 / 333 = 999; remainder 1 → onto the 666 share.
    expect(splits.reduce((s, x) => s + x.amountCents, 0)).toBe(1000);
    expect(Math.max(...splits.map((s) => s.amountCents))).toBe(667);
  });

  it('returns no splits when no rules are configured (revenue stays put)', async () => {
    const svc = new RevenueSplitService(makePrisma([]));
    const splits = await svc.computeSplits({ ...ctx, amountCents: 250000 });
    expect(splits).toEqual([]);
  });

  it('emits balanced ledger entries (each split = one debit + one credit of equal value)', async () => {
    const svc = new RevenueSplitService(makePrisma([]));
    const entries = svc.toLedgerEntries('REVENUE:BANDWIDTH', [
      { beneficiaryAcc: 'PAYABLE:PARTNER:partner1', partnerId: 'partner1', bngId: 'bng1', planId: 'plan1', percentageBps: 7000, amountCents: 175000 },
    ]);
    const debit = entries.filter((e) => e.direction === 'DEBIT').reduce((s, e) => s + e.amountCents, 0);
    const credit = entries.filter((e) => e.direction === 'CREDIT').reduce((s, e) => s + e.amountCents, 0);
    expect(debit).toBe(credit);
  });
});
