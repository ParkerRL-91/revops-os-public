// @vitest-environment node
/**
 * Retention sweep. Only rows past retain_until lose their bytes, only for the org
 * asked about, and the row (hash, version) stays as evidence.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/lib/quoting/pdf/retention.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

describe.skipIf(!hasTestDb)("Quoting PDF retention sweep", () => {
  let t: TestDatabase;
  let retention: typeof import("./retention");
  let orgA: string;
  let orgB: string;
  const now = new Date("2026-11-08T12:00:00Z");
  const past = "2026-10-01T00:00:00";
  const future = "2027-01-01T00:00:00";

  async function insert(orgId: string, version: number, retainUntil: string | null) {
    await t.sql`
      INSERT INTO quoting_pdf_documents (org_id, version, bytes, sha256, size_bytes, retain_until)
      VALUES (${orgId}, ${version}, ${Buffer.from("%PDF-1.4 x")}, ${"c".repeat(64)}, 10, ${retainUntil})`;
  }

  const live = async (orgId: string) =>
    (await t.sql<{ version: number }[]>`SELECT version FROM quoting_pdf_documents WHERE org_id = ${orgId} AND bytes IS NOT NULL ORDER BY version`).map((r) => r.version);

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_ret");
    await bindAppDb(t.url);
    retention = await import("./retention");
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
  }, 60_000);

  beforeEach(async () => {
    await t.sql`DELETE FROM quoting_export_versions`;
    await t.sql`DELETE FROM quoting_quote_builds`;
    await t.sql`DELETE FROM quoting_quotes`;
    await t.sql`DELETE FROM quoting_pdf_documents`;
    await insert(orgA, 1, past);
    await insert(orgA, 2, future);
    await insert(orgA, 3, null);
    await insert(orgB, 1, past);
  });

  afterAll(async () => {
    const { client } = await import("@/lib/db");
    await client.end({ timeout: 5 });
    await t?.drop();
  });

  it("purges only the expired rows of the given org", async () => {
    const out = await retention.retentionSweep(orgA, now);
    expect(out).toEqual({ purged: 1 });
    expect(await live(orgA)).toEqual([2, 3]);
    expect(await live(orgB)).toEqual([1]);
  });

  it("keeps the evidence row: hash, size and version stay and purged_at is set", async () => {
    await retention.retentionSweep(orgA, now);
    const [row] = await t.sql`SELECT sha256, size_bytes, bytes, purged_at FROM quoting_pdf_documents WHERE org_id = ${orgA} AND version = 1`;
    expect(row.bytes).toBeNull();
    expect(row.sha256).toBe("c".repeat(64));
    expect(row.size_bytes).toBe(10);
    expect(row.purged_at).toBeTruthy();
  });

  it("is idempotent", async () => {
    await retention.retentionSweep(orgA, now);
    expect(await retention.retentionSweep(orgA, now)).toEqual({ purged: 0 });
  });

  it("without an org sweeps every org", async () => {
    expect(await retention.retentionSweep(undefined, now)).toEqual({ purged: 2 });
    expect(await live(orgB)).toEqual([]);
  });

  describe("floor: bytes a retry or a reader still needs are never purged", () => {
    let seq = 0;

    async function seedQuote(orgId: string) {
      const userId = await seedUser(t.sql, orgId);
      const [quote] = await t.sql<{ id: string }[]>`
        INSERT INTO quoting_quotes (org_id, deal_id, created_by_user_id, name) VALUES (${orgId}, 'deal-1', ${userId}, 'Quote') RETURNING id`;
      const [build] = await t.sql<{ id: string }[]>`
        INSERT INTO quoting_quote_builds (org_id, build_key, deal_id, quote_id, status, approval_state, created_by_user_id)
        VALUES (${orgId}, ${`bk-${++seq}`}, 'deal-1', ${quote.id}, 'CREATED', 'EXPORTED', ${userId}) RETURNING id`;
      return { quoteId: quote.id, buildId: build.id };
    }

    async function addVersion(
      orgId: string,
      q: { quoteId: string; buildId: string },
      version: number,
      opts: { attached: boolean }
    ) {
      const [pdf] = await t.sql<{ id: string }[]>`
        INSERT INTO quoting_pdf_documents (org_id, quote_id, version, bytes, sha256, size_bytes, retain_until)
        VALUES (${orgId}, ${q.quoteId}, ${version}, ${Buffer.from("%PDF-1.4 x")}, ${"d".repeat(64)}, 10, ${past}) RETURNING id`;
      const [row] = await t.sql<{ id: string }[]>`
        INSERT INTO quoting_export_versions (org_id, deal_id, quote_id, lineage_key, version, build_id, pdf_id, hubspot_file_id)
        VALUES (${orgId}, 'deal-1', ${q.quoteId}, ${`lin-${q.quoteId}`}, ${version}, ${q.buildId}, ${pdf.id}, ${opts.attached ? `file-${version}` : null})
        RETURNING id`;
      return { versionId: row.id, pdfId: pdf.id };
    }

    const purgedAt = async (pdfId: string) =>
      (await t.sql<{ purged_at: Date | null }[]>`SELECT purged_at FROM quoting_pdf_documents WHERE id = ${pdfId}`)[0].purged_at;

    beforeEach(async () => {
      await t.sql`DELETE FROM quoting_export_versions`;
      await t.sql`DELETE FROM quoting_pdf_documents`;
    });

    it("keeps the bytes of a current version that never attached, so retryAttach still works", async () => {
      const q = await seedQuote(orgA);
      const v = await addVersion(orgA, q, 1, { attached: false });
      await retention.retentionSweep(orgA, now);
      expect(await purgedAt(v.pdfId)).toBeNull();
    });

    it("keeps the bytes of a current attached version", async () => {
      const q = await seedQuote(orgA);
      const v = await addVersion(orgA, q, 1, { attached: true });
      await retention.retentionSweep(orgA, now);
      expect(await purgedAt(v.pdfId)).toBeNull();
    });

    it("purges a superseded version whose file is attached to HubSpot", async () => {
      const q = await seedQuote(orgA);
      const old = await addVersion(orgA, q, 1, { attached: true });
      const cur = await addVersion(orgA, q, 2, { attached: true });
      await t.sql`UPDATE quoting_export_versions SET superseded_by_id = ${cur.versionId} WHERE id = ${old.versionId}`;
      await retention.retentionSweep(orgA, now);
      expect(await purgedAt(old.pdfId)).not.toBeNull();
      expect(await purgedAt(cur.pdfId)).toBeNull();
    });

    it("keeps a superseded version that never attached when no newer version attached either", async () => {
      const q = await seedQuote(orgA);
      const old = await addVersion(orgA, q, 1, { attached: false });
      const cur = await addVersion(orgA, q, 2, { attached: false });
      await t.sql`UPDATE quoting_export_versions SET superseded_by_id = ${cur.versionId} WHERE id = ${old.versionId}`;
      await retention.retentionSweep(orgA, now);
      expect(await purgedAt(old.pdfId)).toBeNull();
    });

    it("purges a superseded unattached version once a newer version attached", async () => {
      const q = await seedQuote(orgA);
      const old = await addVersion(orgA, q, 1, { attached: false });
      const cur = await addVersion(orgA, q, 2, { attached: true });
      await t.sql`UPDATE quoting_export_versions SET superseded_by_id = ${cur.versionId} WHERE id = ${old.versionId}`;
      await retention.retentionSweep(orgA, now);
      expect(await purgedAt(old.pdfId)).not.toBeNull();
    });

    it("applies the floor per org and in the all-orgs sweep", async () => {
      const qa = await seedQuote(orgA);
      const qb = await seedQuote(orgB);
      const a = await addVersion(orgA, qa, 1, { attached: false });
      const b = await addVersion(orgB, qb, 1, { attached: true });
      const bOld = await addVersion(orgB, qb, 2, { attached: true });
      await t.sql`UPDATE quoting_export_versions SET superseded_by_id = ${b.versionId} WHERE id = ${bOld.versionId}`;
      await retention.retentionSweep(undefined, now);
      expect(await purgedAt(a.pdfId)).toBeNull();
      expect(await purgedAt(b.pdfId)).toBeNull();
      expect(await purgedAt(bOld.pdfId)).not.toBeNull();
    });
  });
});
