/**
 * Minimal three-state circuit breaker (CLOSED → OPEN → HALF_OPEN) for outbound
 * provider calls (SasaPay, ChoiceBank). Keeps a flapping gateway from taking the
 * whole payments pipeline down and gives a clean place to hang failover.
 */
export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BreakerOptions {
  failureThreshold: number; // consecutive failures before opening
  resetTimeoutMs: number; // how long to stay OPEN before probing
  name: string;
}

export class CircuitBreaker {
  private state: BreakerState = 'CLOSED';
  private failures = 0;
  private openedAt = 0;

  constructor(private readonly opts: BreakerOptions) {}

  get currentState(): BreakerState {
    return this.state;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'OPEN') {
      if (Date.now() - this.openedAt >= this.opts.resetTimeoutMs) {
        this.state = 'HALF_OPEN';
      } else {
        throw new Error(`circuit_open:${this.opts.name}`);
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure();
      throw err;
    }
  }

  private onSuccess(): void {
    this.failures = 0;
    this.state = 'CLOSED';
  }

  private onFailure(): void {
    this.failures += 1;
    if (this.state === 'HALF_OPEN' || this.failures >= this.opts.failureThreshold) {
      this.state = 'OPEN';
      this.openedAt = Date.now();
    }
  }
}
