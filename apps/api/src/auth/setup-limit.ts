/**
 * Server-side rate limit for the public first-run setup endpoint.
 *
 * One token bucket per client key: capacity 10 attempts, refilled at 10 per
 * minute, with a bounded bucket map so spoofed or rotating keys cannot grow
 * memory without bound. Each `createApp()` creates its own limiter instance.
 */

const CAPACITY = 10;
const REFILL_PER_MS = 10 / 60_000;
const IDLE_EVICT_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
const MAX_BUCKETS = 4096;

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export interface SetupLimiter {
  allow(clientKey: string, now?: number): boolean;
}

export function createSetupLimiter(maxBuckets = MAX_BUCKETS): SetupLimiter {
  const buckets = new Map<string, Bucket>();
  let lastSweep = 0;

  function sweep(now: number, force = false): void {
    if (!force && now - lastSweep < SWEEP_INTERVAL_MS) return;

    lastSweep = now;

    for (const [key, bucket] of buckets) {
      if (now - bucket.updatedAt > IDLE_EVICT_MS) buckets.delete(key);
    }
  }

  return {
    allow(clientKey: string, now = Date.now()): boolean {
      sweep(now);

      const bucket = buckets.get(clientKey);

      if (!bucket) {
        if (buckets.size >= maxBuckets) {
          sweep(now, true);

          if (buckets.size >= maxBuckets) {
            const oldest = buckets.keys().next().value;

            if (oldest !== undefined) buckets.delete(oldest);
          }
        }

        buckets.set(clientKey, { tokens: CAPACITY - 1, updatedAt: now });

        return true;
      }

      const elapsed = Math.max(0, now - bucket.updatedAt);

      bucket.tokens = Math.min(CAPACITY, bucket.tokens + elapsed * REFILL_PER_MS);
      bucket.updatedAt = now;

      // Refresh insertion order so capacity eviction drops the least-recently-used key.
      buckets.delete(clientKey);
      buckets.set(clientKey, bucket);

      if (bucket.tokens < 1) return false;

      bucket.tokens -= 1;

      return true;
    },
  };
}
