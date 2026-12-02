import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockEnv = { NODE_ENV: "production" as string };
vi.mock("@/lib/env", () => ({
  get env() {
    return mockEnv;
  },
}));

async function importMiddleware() {
  const mod = await import("./middleware");
  return mod.middleware;
}

function makeRequest(path: string, cookies?: Record<string, string>) {
  const req = new NextRequest(new URL(path, "http://localhost:3000"));
  if (cookies) {
    for (const [name, value] of Object.entries(cookies)) {
      req.cookies.set(name, value);
    }
  }
  return req;
}

describe("middleware", () => {
  beforeEach(() => {
    vi.resetModules();
    mockEnv.NODE_ENV = "production";
  });

  it("allows public paths through with no session cookie", async () => {
    const middleware = await importMiddleware();
    const res = middleware(makeRequest("/login"));
    expect(res.status).toBe(200);
  });

  it("blocks a non-public API route with no session cookie (401 JSON) in production", async () => {
    mockEnv.NODE_ENV = "production";
    const middleware = await importMiddleware();
    const res = middleware(makeRequest("/api/pipelines"));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body).toEqual({ error: "Unauthorized" });
  });

  it("redirects a non-public page route with no session cookie to /login in production", async () => {
    mockEnv.NODE_ENV = "production";
    const middleware = await importMiddleware();
    const res = middleware(makeRequest("/pipeline"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("allows a non-public API route through when a session cookie is present", async () => {
    mockEnv.NODE_ENV = "production";
    const middleware = await importMiddleware();
    const res = middleware(
      makeRequest("/api/pipelines", { "authjs.session-token": "token-value" })
    );
    expect(res.status).toBe(200);
  });

  it("allows a non-public route through when the secure session cookie is present", async () => {
    mockEnv.NODE_ENV = "production";
    const middleware = await importMiddleware();
    const res = middleware(
      makeRequest("/api/pipelines", {
        "__Secure-authjs.session-token": "token-value",
      })
    );
    expect(res.status).toBe(200);
  });

  it("does not block requests with no session cookie outside production (dev fallback)", async () => {
    mockEnv.NODE_ENV = "development";
    const middleware = await importMiddleware();
    const res = middleware(makeRequest("/api/pipelines"));
    expect(res.status).toBe(200);
  });

  it("does not block requests with no session cookie in test env", async () => {
    mockEnv.NODE_ENV = "test";
    const middleware = await importMiddleware();
    const res = middleware(makeRequest("/pipeline"));
    expect(res.status).toBe(200);
  });
});
