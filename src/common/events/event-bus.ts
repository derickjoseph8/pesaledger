/**
 * Event-bus port. Domain code depends on this interface, never on kafkajs directly,
 * so the transport is swappable and the whole platform runs in tests / local demo on
 * the in-memory implementation with zero infra.
 *
 * `emit` is fire-and-forget (domain notifications: payment.completed, subscriber.activated).
 * Request-reply belongs on the REST/gateway layer, not here — that boundary is deliberate.
 */
export interface DomainEvent<T = unknown> {
  topic: string;
  key: string; // partition key — keep per-subscriber ordering
  type: string; // e.g. "payment.completed"
  payload: T;
  occurredAt: string;
}

export type EventHandler<T = unknown> = (event: DomainEvent<T>) => Promise<void> | void;

export const EVENT_BUS = Symbol('EVENT_BUS');

export interface EventBus {
  emit<T>(event: Omit<DomainEvent<T>, 'occurredAt'>): Promise<void>;
  subscribe<T>(type: string, handler: EventHandler<T>): void;
}

/** Canonical topic + event-type names, kept in one place so contracts stay stable. */
export const Topics = {
  Payments: 'payments.events',
  Billing: 'billing.events',
  Provisioning: 'provisioning.events',
} as const;

export const EventTypes = {
  PaymentCompleted: 'payment.completed',
  PaymentFailed: 'payment.failed',
  RevenueSplitPosted: 'revenue.split.posted',
  SubscriberActivated: 'subscriber.activated',
  CycleRenewed: 'billing.cycle.renewed',
  CycleOverdue: 'billing.cycle.overdue',
} as const;
