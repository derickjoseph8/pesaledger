# Architecture

PesaLedger is a single NestJS service organised into domain modules with hard boundaries,
sized so the seams are visible without the noise of a 7-service deployment. The seams are
where the JD's real architecture questions live, so they're explicit here.

## Module map

```
src/
├── common/
│   ├── prisma/            PrismaService (global) — single connection pool
│   ├── events/            EVENT_BUS port + Kafka adapter + in-memory adapter
│   ├── idempotency/       Redis SET NX lock (the durable guarantee is in Postgres)
│   ├── crypto/            HMAC signature verify (constant-time) + payload hash
│   └── circuit-breaker/   CLOSED → OPEN → HALF_OPEN breaker for outbound providers
├── ledger/                double-entry posting + revenue split  ← the core invariant
├── payments/              SasaPay client, collection initiation, IPN handler
├── provisioning/          payment.completed → subscriber ACTIVE + FreeRADIUS rlm_sql write
├── billing/               cycle lifecycle, renewal cron, grace → suspend
└── reconciliation/        gateway ↔ ledger drift report
```

## Data model (Prisma / PostgreSQL)

- **Tenancy:** `Partner → Bng → Subscriber`. Revenue is split per-partner *and* per-BNG, so
  both sit on the subscriber and flow into the split context.
- **Catalogue & billing:** `Plan → Subscription → BillingCycle`. The cycle carries `dueAt`
  and `amountCents`; the renewal cron is a pure function of `dueAt` + payment state.
- **Ledger:** `Account` (ASSET/LIABILITY/REVENUE/EXPENSE) ← `AccountLedgerEntry` →
  `AccountTransfer`. Entries carry a positive `amountCents` and a `direction`; sign is
  never stored as a negative number. `AccountRevenueSplit` materialises how each payment
  was apportioned for audit/reporting.
- **Idempotency:** `ProcessedWebhook(provider, eventId)` unique — the durable dedupe.

### Why integer cents

Floating-point money is a latent corruption bug. Everything is minor units. The only place
division happens is the revenue split; the remainder is allocated deterministically to the
largest share so `Σ splits == payment` exactly. This is unit-tested.

### Transaction isolation

`LedgerService.post` runs at **Serializable**. A settlement posting and a concurrent split
posting for the same payment must not interleave into a torn write, and two workers racing
the same `reference` must not both create a transfer. Serializable + the unique `reference`
constraint give that without advisory locks. Under contention the loser retries (the post
is idempotent, so a retry is safe).

## Event flow

`emit` is fire-and-forget for domain notifications:

| Event | Producer | Consumer |
|---|---|---|
| `payment.completed` | PaymentsService | ProvisioningService → activation |
| `revenue.split.posted` | PaymentsService | (reporting / comms) |
| `subscriber.activated` | ProvisioningService | (comms) |
| `billing.cycle.renewed` | BillingService | (comms) |
| `billing.cycle.overdue` | BillingService | (comms / dunning) |

The event key is always the subscriber id, so all events for one subscriber land on the
same Kafka partition and stay ordered. Request-reply (does this subscriber exist? what's
the balance?) stays on the REST layer — putting it on the bus would be the wrong tool.

## Failure handling

- **Outbound (SasaPay):** circuit breaker opens after consecutive failures; this is the
  seam where a ChoiceBank/secondary-gateway failover hangs.
- **Inbound (IPN):** signature-verified, durably deduped, Redis-serialised. A non-zero
  `ResultCode` marks the payment FAILED and emits `payment.failed` rather than throwing.
- **Reconciliation:** independent of the happy path. It recomputes settled-from-gateway vs
  cash-in-ledger and the global trial balance; any non-zero drift is logged at error level
  (production: page) before finance ever sees it.

## What's modelled vs built

Built and exercised: the payments pipeline, ledger, split engine, billing lifecycle,
reconciliation, event bus (both transports), idempotency, signature verification, and the
FreeRADIUS provisioning writes (`RadiusService` populates the real `rlm_sql` tables —
`radcheck`, `radusergroup`, `radgroupreply` — so a live FreeRADIUS authenticates a PPPoE
subscriber off this DB with no translation layer).

Modelled at the boundary (clearly marked in code): the RADIUS **NAS control plane** — the
CoA / Disconnect-Message packets sent to the BNG on udp/3799 (RFC 5176) in
`RadiusService.sendCoA` / `disconnect` — and the ChoiceBank treasury failover path. Those
are network/integration endpoints, not logic — the seams are in place and named. I have not
run FreeRADIUS in production; the SQL contract is built and tested, the packet I/O is stubbed.
