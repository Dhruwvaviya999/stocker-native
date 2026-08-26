/**
 * A fixed-window counter, in this process's memory.
 *
 * ================== READ THIS BEFORE RELYING ON IT ==================
 * THIS IS NOT A DISTRIBUTED RATE LIMITER.
 *
 * The counters live in one Node process. Run two API instances behind a load
 * balancer and each keeps its own tally, so the effective limit is the
 * configured one multiplied by the number of instances. Restarting the process
 * clears every counter.
 *
 * That is an acceptable trade for the current architecture — one instance, no
 * Redis, and the brief explicitly rules Redis out — but it must never be
 * described as production-safe for a horizontally scaled deployment. A real
 * multi-instance limiter needs shared state, and adding it is a deployment-phase
 * decision, not a code change to this file.
 * ====================================================================
 *
 * A FIXED window rather than a sliding one, deliberately. A sliding window needs
 * a timestamp list per key, which is unbounded memory driven by request volume —
 * exactly the resource-exhaustion problem a limiter is supposed to prevent. The
 * cost of a fixed window is that an attacker can send `limit` requests at the
 * very end of one window and `limit` again at the start of the next. For the
 * numbers in `RATE_LIMITS` that is a factor of two, which does not change any
 * of the conclusions those numbers were chosen for.
 */

export interface RateLimitDecision {
  readonly allowed: boolean;
  /** Requests still available in the current window. */
  readonly remaining: number;
  /** Seconds until the window resets. Used for `Retry-After`. */
  readonly retryAfterSeconds: number;
}

interface Counter {
  count: number;
  /** Epoch millisecond at which this window ends. */
  expiresAt: number;
}

/**
 * Ceiling on distinct keys held at once.
 *
 * A limiter that grows a map entry per client address IS a memory-exhaustion
 * vector if left unbounded — an attacker spoofing source addresses through a
 * proxy chain could fill it. Past this size the store is emptied wholesale
 * rather than evicted cleverly: the correctness cost is that some counters
 * restart early under an attack that is already anomalous, and the benefit is a
 * hard ceiling with no per-entry bookkeeping.
 */
const MAX_KEYS = 10_000;

/** How often expired entries are swept, in number of writes. */
const SWEEP_EVERY = 500;

export class RateLimitStore {
  private readonly counters = new Map<string, Counter>();
  private writesSinceSweep = 0;

  /**
   * Records a hit against `key` and says whether it is allowed.
   *
   * `now` is a parameter rather than a `Date.now()` call so the whole window
   * behaviour — including expiry and reset — is testable without a fake clock.
   */
  hit(key: string, limit: number, windowMs: number, now: number): RateLimitDecision {
    this.maybeSweep(now);

    const existing = this.counters.get(key);

    if (existing === undefined || existing.expiresAt <= now) {
      this.counters.set(key, { count: 1, expiresAt: now + windowMs });
      return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0 };
    }

    existing.count += 1;

    const retryAfterSeconds = Math.max(1, Math.ceil((existing.expiresAt - now) / 1_000));

    if (existing.count > limit) {
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    return { allowed: true, remaining: limit - existing.count, retryAfterSeconds };
  }

  /**
   * Gives one request back.
   *
   * Used for the policies that count only failures: the guard records the hit
   * before the handler runs — so the budget is spent before any expensive work,
   * which is the point — and refunds it when the handler succeeds.
   */
  refund(key: string): void {
    const existing = this.counters.get(key);
    if (existing === undefined) return;
    existing.count = Math.max(0, existing.count - 1);
  }

  private maybeSweep(now: number): void {
    this.writesSinceSweep += 1;

    if (this.counters.size >= MAX_KEYS) {
      // See MAX_KEYS: a hard ceiling beats clever eviction here.
      this.counters.clear();
      this.writesSinceSweep = 0;
      return;
    }

    if (this.writesSinceSweep < SWEEP_EVERY) return;
    this.writesSinceSweep = 0;

    for (const [key, counter] of this.counters) {
      if (counter.expiresAt <= now) this.counters.delete(key);
    }
  }

  /** Live key count. For the memory-bound test only. */
  size(): number {
    return this.counters.size;
  }

  /** Test seam. */
  clear(): void {
    this.counters.clear();
    this.writesSinceSweep = 0;
  }
}

export const rateLimitStoreLimits = { MAX_KEYS, SWEEP_EVERY } as const;
