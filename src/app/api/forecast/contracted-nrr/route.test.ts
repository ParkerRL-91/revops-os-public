import { describe, it, expect, vi, beforeEach } from "vitest";

const withTenantMock = vi.fn();
const getOrgConfigSectionMock = vi.fn();
const writeValidatedConfigSectionMock = vi.fn();
const getEffectiveContractedNrrMock = vi.fn();
const logAuditEventMock = vi.fn();

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

vi.mock("@/lib/config/registry", () => ({
  getOrgConfigSection: getOrgConfigSectionMock,
}));

vi.mock("@/lib/config/write-section", () => ({
  writeValidatedConfigSection: writeValidatedConfigSectionMock,
}));

vi.mock("@/lib/forecast/policy", () => ({
  getEffectiveContractedNrr: getEffectiveContractedNrrMock,
}));

vi.mock("@/lib/audit", () => ({
  logAuditEvent: logAuditEventMock,
  AUDIT_ACTIONS: { FORECAST_CONTRACTED_NRR_UPDATE: "forecast_contracted_nrr.update" },
}));

const { GET, PUT } = await import("./route");

const ctx = {
  orgId: "org-1",
  userId: "user-1",
  hubId: "hub-1",
  role: "admin" as const,
  ownerHubspotId: null,
};

beforeEach(() => {
  withTenantMock.mockReset();
  getOrgConfigSectionMock.mockReset();
  writeValidatedConfigSectionMock.mockReset();
  getEffectiveContractedNrrMock.mockReset();
  logAuditEventMock.mockReset();
  withTenantMock.mockResolvedValue(ctx);
});

describe("GET /api/forecast/contracted-nrr", () => {
  it("returns the org-scoped effective default (no per-scenario override resolved here)", async () => {
    getEffectiveContractedNrrMock.mockResolvedValue(1.08);
    const res = await GET();
    const body = await res.json();

    expect(body.nrr).toBe(1.08);
    expect(getEffectiveContractedNrrMock).toHaveBeenCalledWith("org-1", null);
  });

  it("falls back to 1.0 when nothing is configured anywhere", async () => {
    getEffectiveContractedNrrMock.mockResolvedValue(1.0);
    const res = await GET();
    const body = await res.json();
    expect(body.nrr).toBe(1.0);
  });
});

describe("PUT /api/forecast/contracted-nrr", () => {
  // ─── Validation guard ───────────────────────────────────────────
  it("rejects a non-numeric nrr and never writes", async () => {
    const req = new Request("http://localhost/api/forecast/contracted-nrr", {
      method: "PUT",
      body: JSON.stringify({ nrr: "not-a-number" }),
    });
    const res = await PUT(req);

    expect(res.status).toBe(400);
    expect(writeValidatedConfigSectionMock).not.toHaveBeenCalled();
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects an out-of-range nrr (> 5) and never writes", async () => {
    const req = new Request("http://localhost/api/forecast/contracted-nrr", {
      method: "PUT",
      body: JSON.stringify({ nrr: 12 }),
    });
    const res = await PUT(req);

    expect(res.status).toBe(400);
    expect(writeValidatedConfigSectionMock).not.toHaveBeenCalled();
  });

  it("rejects a negative nrr and never writes", async () => {
    const req = new Request("http://localhost/api/forecast/contracted-nrr", {
      method: "PUT",
      body: JSON.stringify({ nrr: -0.5 }),
    });
    const res = await PUT(req);

    expect(res.status).toBe(400);
    expect(writeValidatedConfigSectionMock).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON", async () => {
    const req = new Request("http://localhost/api/forecast/contracted-nrr", {
      method: "PUT",
      body: "{not json",
    });
    const res = await PUT(req);
    expect(res.status).toBe(400);
    expect(writeValidatedConfigSectionMock).not.toHaveBeenCalled();
  });

  it("propagates a validation failure from writeValidatedConfigSection", async () => {
    getOrgConfigSectionMock.mockResolvedValue({ contractedNrr: null });
    writeValidatedConfigSectionMock.mockResolvedValue({
      ok: false,
      fieldErrors: { contractedNrr: ["out of range"] },
    });

    const req = new Request("http://localhost/api/forecast/contracted-nrr", {
      method: "PUT",
      body: JSON.stringify({ nrr: 1.1 }),
    });
    const res = await PUT(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.fieldErrors).toBeTruthy();
    expect(logAuditEventMock).not.toHaveBeenCalled();
  });

  // ─── Audit guard ────────────────────────────────────────────────
  it("writes org-scoped config via writeValidatedConfigSection and fires both audit rows with before/after and actor", async () => {
    getOrgConfigSectionMock.mockResolvedValue({ contractedNrr: 1.0 });
    writeValidatedConfigSectionMock.mockResolvedValue({
      ok: true,
      merged: { contractedNrr: 1.15 },
    });

    const req = new Request("http://localhost/api/forecast/contracted-nrr", {
      method: "PUT",
      body: JSON.stringify({ nrr: 1.15 }),
    });
    const res = await PUT(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.nrr).toBe(1.15);

    // writeValidatedConfigSection is where the generic settings.update audit
    // row + revision are written (see write-section.ts) — this route also
    // preserves the pre-existing, more specific FORECAST_CONTRACTED_NRR_UPDATE
    // action for continuity with any existing dashboards/queries.
    expect(writeValidatedConfigSectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "forecast",
        partial: { contractedNrr: 1.15 },
      })
    );
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        action: "forecast_contracted_nrr.update",
        changes: { nrr: { before: 1.0, after: 1.15 } },
      })
    );
  });

  it("records `before: 1.0` when no org default was previously set", async () => {
    getOrgConfigSectionMock.mockResolvedValue({ contractedNrr: null });
    writeValidatedConfigSectionMock.mockResolvedValue({ ok: true, merged: { contractedNrr: 1.05 } });

    const req = new Request("http://localhost/api/forecast/contracted-nrr", {
      method: "PUT",
      body: JSON.stringify({ nrr: 1.05 }),
    });
    await PUT(req);

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ changes: { nrr: { before: 1.0, after: 1.05 } } })
    );
  });
});
