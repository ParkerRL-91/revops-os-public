/**
 * A token bucket, shared by every external API client in the app.
 *
 * Provider-agnostic on purpose: the limits belong to each provider's client. `now` and `sleep`
 * are injectable so tests run on a fake clock and never actually wait. The HubSpot sync engine
 * still uses its own older limiter in src/lib/sync/engine.ts.
 */

export interface RateLimiterOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RateLimiter {
  private tokens: number;
  private readonly maxTokens: number;
  private readonly refillRate: number; // tokens per ms
  private lastRefill: number;
  private blockedUntil = 0;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(maxRequests: number = 100, windowMs: number = 10_000, opts: RateLimiterOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? defaultSleep;
    this.tokens = maxRequests;
    this.maxTokens = maxRequests;
    this.refillRate = maxRequests / windowMs;
    this.lastRefill = this.now();
  }

  /**
   * Waits for a token. Every caller re-checks after sleeping, so concurrent
   * callers can never drive the bucket negative.
   */
  async acquire(): Promise<void> {
    for (;;) {
      const now = this.now();
      if (now < this.blockedUntil) {
        await this.sleep(this.blockedUntil - now);
        continue;
      }
      this.refill(now);
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await this.sleep(Math.max(1, Math.ceil((1 - this.tokens) / this.refillRate)));
    }
  }

  /**
   * Blocks every caller sharing this limiter for `ms` (called on a 429) and
   * empties the bucket; tokens accrue again only once the pause has ended.
   */
  pause(ms: number): void {
    const now = this.now();
    this.blockedUntil = Math.max(this.blockedUntil, now + Math.max(0, ms));
    this.tokens = 0;
    this.lastRefill = Math.max(now, this.blockedUntil);
  }

  private refill(now: number) {
    if (now <= this.lastRefill) return;
    this.tokens = Math.min(this.maxTokens, this.tokens + (now - this.lastRefill) * this.refillRate);
    this.lastRefill = now;
  }
}
