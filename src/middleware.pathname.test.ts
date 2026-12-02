import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/env", () => ({ env: { NODE_ENV: "development" } }));

import { middleware } from "./middleware";

// Next forwards request-header overrides to the app as x-middleware-request-<name> on the response.
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

describe("middleware forwards the requested path", () => {
  it("sets x-pathname for a page request", () => {
    const res = middleware(new NextRequest("http://localhost:3001/settings?tab=modules"));
    expect(forwarded(res, "x-pathname")).toBe("/settings");
  });

  it("overwrites a client-supplied x-pathname", () => {
    const res = middleware(new NextRequest("http://localhost:3001/pipeline", { headers: { "x-pathname": "/login" } }));
    expect(forwarded(res, "x-pathname")).toBe("/pipeline");
  });

  it("sets it on public paths too", () => {
    const res = middleware(new NextRequest("http://localhost:3001/login"));
    expect(forwarded(res, "x-pathname")).toBe("/login");
  });
});
