/**
 * Seeds a minimal but complete topology so the service runs end-to-end immediately:
 *   1 partner → 1 BNG → 1 plan → 2 subscribers (+ subscriptions + open cycles),
 *   the four ledger accounts, and a 70/30 revenue split (partner / platform).
 *
 * Run: npm run prisma:seed
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  // ── Ledger chart of accounts ──
  const accounts = [
    { code: 'CASH:SASAPAY', name: 'SasaPay settlement clearing', type: 'ASSET' as const, ownerType: 'platform' },
    { code: 'REVENUE:BANDWIDTH', name: 'Bandwidth revenue', type: 'REVENUE' as const, ownerType: 'platform' },
    { code: 'EXPENSE:GATEWAY_FEES', name: 'Gateway fees', type: 'EXPENSE' as const, ownerType: 'platform' },
  ];
  for (const a of accounts) {
    await prisma.account.upsert({ where: { code: a.code }, update: {}, create: a });
  }

  // ── Partner / BNG / plan ──
  const partner = await prisma.partner.upsert({
    where: { code: 'FASTNET' },
    update: {},
    create: { code: 'FASTNET', name: 'FastNet ISP' },
  });
  await prisma.account.upsert({
    where: { code: `PAYABLE:PARTNER:${partner.id}` },
    update: {},
    create: {
      code: `PAYABLE:PARTNER:${partner.id}`,
      name: 'Payable to FastNet ISP',
      type: 'LIABILITY',
      ownerType: 'partner',
      ownerId: partner.id,
    },
  });

  const bng = await prisma.bng.upsert({
    where: { code: 'FASTNET-BNG-01' },
    update: {},
    create: { code: 'FASTNET-BNG-01', name: 'FastNet Nairobi BNG', partnerId: partner.id },
  });

  const plan = await prisma.plan.create({
    data: {
      partnerId: partner.id,
      name: 'Home 20Mbps',
      priceCents: 250000, // KES 2,500.00
      currency: 'KES',
      cycleDays: 30,
      radiusProfile: 'home-20mbps',
      rateLimit: '20M/20M',
    },
  });

  // ── Push the plan's attributes onto its FreeRADIUS group (radgroupreply) ──
  // Every subscriber on 'home-20mbps' inherits these; a rate-limit change is one write here.
  await prisma.radGroupReply.createMany({
    data: [
      { groupname: 'home-20mbps', attribute: 'Service-Type', op: ':=', value: 'Framed-User' },
      { groupname: 'home-20mbps', attribute: 'Framed-Protocol', op: ':=', value: 'PPP' },
      { groupname: 'home-20mbps', attribute: 'Mikrotik-Rate-Limit', op: ':=', value: '20M/20M' },
      { groupname: 'home-20mbps', attribute: 'Acct-Interim-Interval', op: ':=', value: '300' },
    ],
  });

  // ── 70/30 split: 70% to partner payable, 30% retained as platform revenue ──
  await prisma.revenueSplitRule.createMany({
    data: [
      { partnerId: partner.id, beneficiaryAcc: `PAYABLE:PARTNER:${partner.id}`, percentageBps: 7000, priority: 10 },
      { partnerId: partner.id, beneficiaryAcc: 'REVENUE:BANDWIDTH', percentageBps: 3000, priority: 10 },
    ],
  });

  // ── Subscribers ──
  for (let i = 1; i <= 2; i++) {
    const sub = await prisma.subscriber.create({
      data: {
        partnerId: partner.id,
        bngId: bng.id,
        accountNo: `FN-100${i}`,
        msisdn: `25471234567${i}`,
        radiusUser: `fn100${i}@fastnet`,
        pppoePassword: `pppoe-secret-100${i}`, // encrypted-at-rest in production
        status: 'PENDING',
      },
    });
    const subscription = await prisma.subscription.create({
      data: { subscriberId: sub.id, planId: plan.id, status: 'SUSPENDED' },
    });
    await prisma.billingCycle.create({
      data: {
        subscriptionId: subscription.id,
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 30 * 86_400_000),
        dueAt: new Date(Date.now() + 30 * 86_400_000),
        amountCents: plan.priceCents,
        status: 'OPEN',
      },
    });
  }

  console.log('Seed complete: 1 partner, 1 BNG, 1 plan (RADIUS group synced), 2 subscribers, 70/30 split, 4 accounts.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
