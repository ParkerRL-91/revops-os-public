/**
 * Per-org company logo for the quote letterhead (one row per org).
 * Served on screen by URL and inlined as a base64 data URI in the PDF, like fonts.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { quotingBranding } from "@/lib/db/quoting-schema";
import type { BrandingMeta, LogoMimeType } from "./branding-shared";

export * from "./branding-shared";

export async function getBrandingMeta(orgId: string): Promise<BrandingMeta> {
  const [row] = await db
    .select({ logoMimeType: quotingBranding.logoMimeType, updatedAt: quotingBranding.updatedAt, logoData: quotingBranding.logoData })
    .from(quotingBranding)
    .where(eq(quotingBranding.orgId, orgId));
  if (!row?.logoData || !row.logoMimeType) return { hasLogo: false, mimeType: null, updatedAt: null };
  return { hasLogo: true, mimeType: row.logoMimeType, updatedAt: row.updatedAt.getTime() };
}

export async function getBrandingBytes(orgId: string): Promise<{ bytes: Buffer; mimeType: string; updatedAt: Date } | null> {
  const [row] = await db.select().from(quotingBranding).where(eq(quotingBranding.orgId, orgId));
  if (!row?.logoData || !row.logoMimeType) return null;
  return { bytes: Buffer.from(row.logoData), mimeType: row.logoMimeType, updatedAt: row.updatedAt };
}

export async function getBrandingDataUri(orgId: string): Promise<string | null> {
  const logo = await getBrandingBytes(orgId);
  return logo ? `data:${logo.mimeType};base64,${logo.bytes.toString("base64")}` : null;
}

export async function setLogo(orgId: string, logo: { bytes: Buffer; mimeType: LogoMimeType }): Promise<void> {
  const now = new Date();
  await db
    .insert(quotingBranding)
    .values({ orgId, logoData: logo.bytes, logoMimeType: logo.mimeType })
    .onConflictDoUpdate({ target: quotingBranding.orgId, set: { logoData: logo.bytes, logoMimeType: logo.mimeType, updatedAt: now } });
}

export async function clearLogo(orgId: string): Promise<void> {
  await db
    .update(quotingBranding)
    .set({ logoData: null, logoMimeType: null, updatedAt: new Date() })
    .where(eq(quotingBranding.orgId, orgId));
}
