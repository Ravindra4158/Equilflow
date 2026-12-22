/**
 * Per-client Token Bucket rate limiter.
 * Allows short bursts up to `capacity`, then sustains `refillPerSecond`.
 * Amortized O(1) time per request.
 */
export class TokenBucketRateLimiter {
  constructor(options = {}) {
    this.enabled = Boolean(options.enabled ?? false);
    this.capacity = Math.max(1, Number(options.capacity) || 25);
    this.refillPerSecond = Math.max(0.1, Number(options.refillPerSecond) || 10);
    this.now = options.now || (() => Date.now());
    this.buckets = new Map();
    this.totalAllowed = 0;
    this.totalRejected = 0;
  }

  configure(options = {}) {
    if (options.enabled !== undefined) this.enabled = Boolean(options.enabled);
    if (options.capacity !== undefined) this.capacity = Math.max(1, Number(options.capacity) || 1);
    if (options.refillPerSecond !== undefined) {
      this.refillPerSecond = Math.max(0.1, Number(options.refillPerSecond) || 0.1);
    }
    this.buckets.clear();
  }

  consume(clientKey = 'unknown', cost = 1) {
    if (!this.enabled) {
      this.totalAllowed += 1;
      return { allowed: true, remaining: this.capacity, retryAfterMs: 0 };
    }

    const now = this.now();
    let bucket = this.buckets.get(clientKey);
    if (!bucket) {
      bucket = { tokens: this.capacity, lastRefill: now };
      this.buckets.set(clientKey, bucket);
    }

    const elapsedSec = Math.max(0, (now - bucket.lastRefill) / 1000);
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSecond);
    bucket.lastRefill = now;

    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      this.totalAllowed += 1;
      return {
        allowed: true,
        remaining: Math.floor(bucket.tokens),
        retryAfterMs: 0,
      };
    }

    const deficit = cost - bucket.tokens;
    const retryAfterMs = Math.ceil((deficit / this.refillPerSecond) * 1000);
    this.totalRejected += 1;
    return {
      allowed: false,
      remaining: 0,
      retryAfterMs,
    };
  }

  prune(maxIdleMs = 60000) {
    const cutoff = this.now() - maxIdleMs;
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.lastRefill < cutoff && bucket.tokens >= this.capacity) {
        this.buckets.delete(key);
      }
    }
  }

  snapshot() {
    return {
      enabled: this.enabled,
      capacity: this.capacity,
      refillPerSecond: this.refillPerSecond,
      activeClients: this.buckets.size,
      totalAllowed: this.totalAllowed,
      totalRejected: this.totalRejected,
    };
  }
}
