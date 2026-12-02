import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

describe("crypto", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("never derives a key from the hardcoded dev literal in production", async () => {
    vi.doMock("@/lib/env", () => ({
      env: {
        NODE_ENV: "production",
        NEXTAUTH_SECRET: undefined,
        AUTH_SECRET: undefined,
        TOKEN_ENCRYPTION_KEY: undefined,
      },
    }));

    const { encrypt } = await import("./crypto");

    expect(() => encrypt("hello")).toThrow();
  });

  it("encrypts and decrypts round-trip when a real secret is configured", async () => {
    vi.doMock("@/lib/env", () => ({
      env: {
        NODE_ENV: "production",
        NEXTAUTH_SECRET: "a-real-production-secret",
        AUTH_SECRET: undefined,
        TOKEN_ENCRYPTION_KEY: undefined,
      },
    }));

    const { encrypt, decrypt } = await import("./crypto");

    const ciphertext = encrypt("super-secret-token");
    expect(decrypt(ciphertext)).toBe("super-secret-token");
  });

  it("still works in development without a configured secret", async () => {
    vi.doMock("@/lib/env", () => ({
      env: {
        NODE_ENV: "development",
        NEXTAUTH_SECRET: undefined,
        AUTH_SECRET: undefined,
        TOKEN_ENCRYPTION_KEY: undefined,
      },
    }));

    const { encrypt, decrypt } = await import("./crypto");

    const ciphertext = encrypt("dev-token");
    expect(decrypt(ciphertext)).toBe("dev-token");
  });
});
