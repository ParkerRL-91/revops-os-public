// @vitest-environment node
/**
 * Letterhead branding is one row per org; one org's logo never reaches another
 * org's PDF, and validation enforces type and size.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/lib/quoting/branding.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";
import { MAX_LOGO_BYTES, validateLogoInput } from "./branding-shared";

describe("validateLogoInput", () => {
  const png = Buffer.from("png-bytes").toString("base64");

  it("accepts an allowed type and decodes the bytes", () => {
    const result = validateLogoInput({ dataBase64: png, mimeType: "image/png" });
    expect(result.errors).toEqual({});
    expect(result.value?.bytes.toString()).toBe("png-bytes");
  });

  it("rejects an unknown type, a missing file and an oversized file", () => {
    expect(validateLogoInput({ dataBase64: png, mimeType: "image/gif" }).errors.mimeType).toBeTruthy();
    expect(validateLogoInput({ mimeType: "image/png" }).errors.dataBase64).toBeTruthy();
    const big = Buffer.alloc(MAX_LOGO_BYTES + 1).toString("base64");
    expect(validateLogoInput({ dataBase64: big, mimeType: "image/png" }).errors.dataBase64).toMatch(/too large/);
  });
});

describe.skipIf(!hasTestDb)("Quoting branding is per org", () => {
  let t: TestDatabase;
  let branding: typeof import("./branding");
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_brand");
    await bindAppDb(t.url);
    branding = await import("./branding");
    orgA = await seedOrg(t.sql);
    orgB = await seedOrg(t.sql);
  }, 60_000);

  afterAll(async () => {
    const { client } = await import("@/lib/db");
    await client.end({ timeout: 5 });
    await t?.drop();
  });

  it("an org with no logo has none, even when another org has one", async () => {
    await branding.setLogo(orgA, { bytes: Buffer.from("logo-a"), mimeType: "image/png" });
    expect(await branding.getBrandingDataUri(orgB)).toBeNull();
    expect(await branding.getBrandingMeta(orgB)).toEqual({ hasLogo: false, mimeType: null, updatedAt: null });
  });

  it("each org gets its own logo as a data URI", async () => {
    await branding.setLogo(orgB, { bytes: Buffer.from("logo-b"), mimeType: "image/svg+xml" });
    expect(await branding.getBrandingDataUri(orgA)).toBe(`data:image/png;base64,${Buffer.from("logo-a").toString("base64")}`);
    expect(await branding.getBrandingDataUri(orgB)).toBe(`data:image/svg+xml;base64,${Buffer.from("logo-b").toString("base64")}`);
  });

  it("replacing a logo keeps one row per org and clearing removes only that org's logo", async () => {
    await branding.setLogo(orgA, { bytes: Buffer.from("logo-a2"), mimeType: "image/jpeg" });
    expect(await t.sql`SELECT 1 FROM quoting_branding WHERE org_id = ${orgA}`).toHaveLength(1);
    expect((await branding.getBrandingMeta(orgA)).mimeType).toBe("image/jpeg");
    await branding.clearLogo(orgA);
    expect(await branding.getBrandingDataUri(orgA)).toBeNull();
    expect(await branding.getBrandingDataUri(orgB)).not.toBeNull();
  });
});
