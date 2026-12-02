import "@testing-library/jest-dom/vitest";

/**
 * Tests never reach the network.
 *
 * The Apollo client takes an injectable `fetchImpl` (src/lib/gtm/providers/apollo/client.ts), so
 * a test that reaches a real host has forgotten to inject one. That is a bug worth failing on:
 * Apollo calls cost real credits, and a forgotten injection would spend them on every run of the
 * suite, silently, forever.
 *
 * A test that wants fetch replaces this with `vi.stubGlobal("fetch", …)`, which is the pattern
 * already used throughout the component tests.
 */
const blockedFetch: typeof fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  throw new Error(
    `Blocked a real network request to ${url} from a test. Inject a fake through the client's ` +
      `fetchImpl option, or stub it with vi.stubGlobal("fetch", …). Tests must not reach the network.`
  );
};

globalThis.fetch = blockedFetch;
