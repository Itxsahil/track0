import { describe, expect, test } from "bun:test";

import { createRateLimiter, rateLimitHeaders } from "../src/rate-limit";

describe("rate limiting", () => {
  test("allows a burst up to the limit, then refuses", () => {
    const limiter = createRateLimiter({ limit: 3 });
    const now = 1_000_000;
    const results = [1, 2, 3, 4].map(() => limiter.take("key", now));
    expect(results.map((result) => result.allowed)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(results.map((result) => result.remaining)).toEqual([2, 1, 0, 0]);
    // 3 a minute is one every 20 seconds.
    expect(results[3]?.retryAfter).toBe(20);
  });

  test("refills over time, never above the limit", () => {
    const limiter = createRateLimiter({ limit: 60 });
    const start = 1_000_000;
    for (let i = 0; i < 60; i += 1) {
      limiter.take("key", start);
    }
    expect(limiter.take("key", start).allowed).toBe(false);
    // 60 a minute is one a second.
    expect(limiter.take("key", start + 1000).allowed).toBe(true);
    expect(limiter.take("key", start + 1000).allowed).toBe(false);
    // An hour later the bucket is full again, not 3,600 requests deep.
    expect(limiter.take("key", start + 3_600_000).remaining).toBe(59);
  });

  test("keys are separate, and old keys are forgotten past the cap", () => {
    const limiter = createRateLimiter({ limit: 1, maxKeys: 2 });
    const now = 1_000_000;
    expect(limiter.take("a", now).allowed).toBe(true);
    expect(limiter.take("b", now).allowed).toBe(true);
    expect(limiter.take("a", now).allowed).toBe(false);
    // "c" pushes out the least recently used key, which is "b".
    expect(limiter.take("c", now).allowed).toBe(true);
    expect(limiter.take("b", now).allowed).toBe(true);
  });

  test("headers follow the RateLimit draft, with Retry-After when refused", () => {
    const limiter = createRateLimiter({ limit: 1 });
    const ok = rateLimitHeaders(limiter.take("key", 0));
    expect(Object.fromEntries(ok)).toEqual({
      "ratelimit-limit": "1",
      "ratelimit-remaining": "0",
      "ratelimit-reset": "60",
    });
    const refused = rateLimitHeaders(limiter.take("key", 0));
    expect(refused.get("retry-after")).toBe("60");
  });
});
