import { describe, it, expect } from "vitest";
import { RateLimiter } from "./rate-limiter";

function fakeClock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("RateLimiter", () => {
  it("hands out the full bucket without waiting", async () => {
    const c = fakeClock();
    const rl = new RateLimiter(3, 1000, c);
    await rl.acquire();
    await rl.acquire();
    await rl.acquire();
    expect(c.sleeps).toEqual([]);
  });

  it("waits for a refill once the bucket is empty", async () => {
    const c = fakeClock();
    const rl = new RateLimiter(2, 1000, c);
    await rl.acquire();
    await rl.acquire();
    await rl.acquire();
    expect(c.sleeps.reduce((a, b) => a + b, 0)).toBe(500);
  });

  it("blocks every caller for the pause window after a 429", async () => {
    const c = fakeClock();
    const rl = new RateLimiter(10, 1000, c);
    rl.pause(2000);
    await rl.acquire();
    expect(c.now()).toBeGreaterThanOrEqual(2000);
  });

  it("never lets concurrent callers drive the bucket negative", async () => {
    const c = fakeClock();
    const rl = new RateLimiter(1, 1000, c);
    await Promise.all([rl.acquire(), rl.acquire(), rl.acquire()]);
    expect(c.now()).toBeGreaterThanOrEqual(2000);
  });
});
