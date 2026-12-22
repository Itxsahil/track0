/**
 * Token buckets for the public API and the MCP server: each key (an API
 * key's hash, or an address for requests without one) holds up to `limit`
 * requests and refills at `limit` per minute, so short bursts are fine and
 * the long-run rate is capped. In memory, per server process.
 */

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  /** Whole requests left right now. */
  remaining: number;
  /** Seconds until the bucket is full again. */
  reset: number;
  /** Seconds until one more request is allowed (0 when one is). */
  retryAfter: number;
}

export interface RateLimiter {
  take: (key: string, now?: number) => RateLimitResult;
}

const MINUTE_MS = 60_000;
/** Past this many keys, the least recently used ones are forgotten. */
const DEFAULT_MAX_KEYS = 10_000;

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export function createRateLimiter(options: {
  /** Requests per minute; also the burst size. */
  limit: number;
  maxKeys?: number;
}): RateLimiter {
  const { limit } = options;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const perMs = limit / MINUTE_MS;
  const buckets = new Map<string, Bucket>();

  return {
    take(key, now = Date.now()) {
      const previous = buckets.get(key);
      const refilled = previous
        ? Math.min(limit, previous.tokens + (now - previous.updatedAt) * perMs)
        : limit;
      const allowed = refilled >= 1;
      const tokens = allowed ? refilled - 1 : refilled;
      // Delete and set again so the Map's order is least recently used first.
      buckets.delete(key);
      buckets.set(key, { tokens, updatedAt: now });
      if (buckets.size > maxKeys) {
        const [oldest] = buckets.keys();
        if (oldest !== undefined) {
          buckets.delete(oldest);
        }
      }
      return {
        allowed,
        limit,
        remaining: Math.floor(tokens),
        retryAfter: allowed ? 0 : Math.ceil((1 - tokens) / perMs / 1000),
        reset: Math.ceil((limit - tokens) / perMs / 1000),
      };
    },
  };
}

/** The standard RateLimit headers, plus Retry-After when refused. */
export function rateLimitHeaders(result: RateLimitResult): Headers {
  const headers = new Headers({
    "RateLimit-Limit": String(result.limit),
    "RateLimit-Remaining": String(result.remaining),
    "RateLimit-Reset": String(result.reset),
  });
  if (!result.allowed) {
    headers.set("Retry-After", String(result.retryAfter));
  }
  return headers;
}
