/**
 * Pluggable rate-limiter contract for `/api/analyze`.
 *
 * The default implementation is an in-memory sliding window: a courtesy brake on a single instance
 * rather than a shared security control. Extracting the interface lets a multi-instance deployment
 * swap in a Redis / KV store without rewriting route logic.
 */

export type RateLimitDecision = {
  limited: boolean;
  retryAfterSeconds: number;
};

export type RateLimiter = {
  check(key: string): RateLimitDecision | Promise<RateLimitDecision>;
};

export type SlidingWindowOptions = {
  windowMs: number;
  maxRequests: number;
  maxKeys?: number;
};

export function createInMemoryRateLimiter(options: SlidingWindowOptions): RateLimiter {
  const { windowMs, maxRequests, maxKeys = 500 } = options;
  const hits = new Map<string, number[]>();

  return {
    check(key: string): RateLimitDecision {
      const now = Date.now();
      const recent = (hits.get(key) ?? []).filter((at) => now - at < windowMs);
      recent.push(now);
      hits.set(key, recent);

      if (hits.size > maxKeys) {
        for (const [existing, timestamps] of hits) {
          if (timestamps.every((at) => now - at >= windowMs)) hits.delete(existing);
        }
      }

      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));

      return { limited: recent.length > maxRequests, retryAfterSeconds };
    },
  };
}

let activeRateLimiter: RateLimiter = createInMemoryRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
});

export function getRateLimiter(): RateLimiter {
  return activeRateLimiter;
}

/** Allows a deployment or test harness to swap in a shared store (e.g. Redis / KV). */
export function setRateLimiter(next: RateLimiter): void {
  activeRateLimiter = next;
}

