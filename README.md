# PesaLedger

A payments + double-entry ledger microservice built the way a real ISP/fintech platform
team builds: **NestJS + TypeScript end-to-end, PostgreSQL via Prisma, Kafka domain events,
Redis idempotency, SasaPay/M-Pesa STK collections, per-partner revenue splitting, and a
gateway↔ledger reconciliation that has to balance to the cent.**

It is deliberately scoped to the hard parts — the parts that bite in production — rather
than CRUD. Money moves through it correctly under retries, duplicate callbacks, partial
failures, and concurrent delivery, or the tests fail.

---

## Why this repo exists

This is a working reference implementation of the exact domains a payments-platform Staff
Engineer owns: a **payments pipeline**, a **billing engine**, an **integration layer**,
and the **completion handler** that bridges a confirmed payment to subscriber activation.
Clone it, run it, read it.

```bash
cp .env.example .env
docker compose up -d              # postgres + redis + kafka (KRaft, no zookeeper)
npm install
npm run prisma:migrate            # create schema
npm run prisma:seed               # 1 partner, 1 BNG, 1 plan, 2 subscribers, 70/30 split
npm run start:dev                 # Swagger at http://localhost:3000/docs
npm test                          # ledger + split invariants (no infra needed)
```

> No Kafka? Leave `KAFKA_BROKERS` empty and the service transparently uses an in-memory
> event bus — same handler contracts, full pipeline, zero infra. The same switch is what
> lets the test suite run with nothing but Node.

---

## The money path, end to end

```
POST /payments/collections
   └─ create Payment(INITIATED) ─ own merchantRequestId
   └─ SasaPayClient.stkPush()  ── OAuth2 token cache + circuit breaker ──▶ SasaPay
                                                                            │ STK prompt
POST /payments/ipn/sasapay  ◀──────────────────── IPN callback ───────────┘
   1. verifyHmacSignature(rawBody)          reject forgeries (constant-time compare)
   2. ProcessedWebhook unique insert        durable dedupe — replay can't double-post
   3. Redis SET NX lock                     concurrent deliveries serialise
   4. LedgerService.post(settlement)        DEBIT CASH / CREDIT REVENUE  (Serializable)
   5. RevenueSplitService → LedgerService   DEBIT REVENUE / CREDIT PARTNER PAYABLE
   6. Payment→COMPLETED, BillingCycle→PAID
   7. emit payment.completed  ──▶ ProvisioningService: Subscriber→ACTIVE + RADIUS login
                                   └─ RadiusService writes radcheck + radusergroup (rlm_sql)
```

Payments never reaches into provisioning directly — it emits `payment.completed` and the
completion handler reacts. Confirmation and activation are decoupled and independently
retryable. That boundary is the whole point.

**Activation lands on the network.** The completion handler writes the canonical FreeRADIUS
`rlm_sql` tables (`radcheck` for the PPPoE password, `radusergroup` for plan-group
membership; the plan's rate limit lives once on `radgroupreply`), so a real FreeRADIUS can
authenticate the subscriber straight off this database. Mid-cycle plan changes swap the
group and fire a CoA; non-payment rejects at AUTHORISE and drops the live session
(RFC 5176). The NAS packet I/O is the one clearly-marked boundary — everything up to it is real.

---

## How it maps to the role

| JD requirement | Where it lives |
|---|---|
| NestJS microservice from scratch, TS end-to-end | whole repo; modular `src/<domain>` boundaries |
| SasaPay C2B / STK push, IPN handling | `payments/providers/sasapay.client.ts`, `payments.service.ts` |
| Webhook idempotency + signature verification | `common/crypto/signature.ts`, `ProcessedWebhook`, `IdempotencyService` |
| Revenue split engine (per-partner / per-BNG / per-plan) | `ledger/revenue-split.service.ts` |
| Payment completion → subscriber activation handler | `provisioning/provisioning.service.ts` |
| FreeRADIUS provisioning (PPPoE creds, plan attributes, CoA) | `provisioning/radius.service.ts`, `radcheck`/`radusergroup`/`radgroupreply` in `prisma/schema.prisma` |
| Double-entry ledger (AccountTransfer / Entry / RevenueSplit) | `ledger/ledger.service.ts`, `prisma/schema.prisma` |
| PostgreSQL financial schema, transaction isolation, migrations | `prisma/schema.prisma`, Serializable in `LedgerService.post` |
| Billing cycle lifecycle, automated renewal cron, grace period | `billing/billing.service.ts`, `billing/renewal.cron.ts` |
| Event-driven (Kafka), send/emit vs request-reply | `common/events/*` (Kafka + in-memory adapters) |
| Circuit breaker / provider failover | `common/circuit-breaker/circuit-breaker.ts` |
| Reconciliation | `reconciliation/reconciliation.service.ts` (`GET /reconciliation`) |
| Redis (idempotency, locks, rate limiting) | `common/idempotency/idempotency.service.ts` |
| REST + Swagger | `@nestjs/swagger`, `/docs` |

---

## Design decisions worth defending

- **Money is integer cents, never floats.** Every amount is minor units; the only division
  (revenue split) pushes the rounding remainder onto the largest share so the split
  reconciles to the payment exactly. See `RevenueSplitService`.
- **The ledger cannot hold an unbalanced book.** `LedgerService.post` validates
  Σdebits = Σcredits, runs Serializable, and is idempotent on `reference`. Tested directly.
- **Idempotency is durable, not just cached.** Redis is the fast lock; the
  `ProcessedWebhook(provider, eventId)` unique constraint is the guarantee that survives a
  Redis flush. A replayed IPN returns `duplicate` and never re-posts.
- **The transport is a port.** Domain code injects `EVENT_BUS`, never kafkajs. Swapping
  Kafka for the in-memory bus is a config flag, which is also what makes it testable.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the longer write-up and
[`docs/SCREEN_PREP.md`](docs/SCREEN_PREP.md) for the design-discussion notes.

---

## Tests

`npm test` runs the invariant suite with no infra:

- ledger rejects unbalanced / single-entry / non-positive postings
- ledger posts inside a Serializable transaction and is idempotent on `reference`
- revenue split reconciles to the cent including the rounding-remainder case
- split entries are themselves balanced (each split = equal debit + credit)

---

_Built by Derick J. Oluoch. Stdlib-and-mainstream-deps only; no framework magic that isn't
in the box. MIT._
