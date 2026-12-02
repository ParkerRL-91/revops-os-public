/**
 * Logo validation shared by the branding routes and PDF export.
 * Pure: no database import, so it is safe in client bundles and unit tests.
 */
export const ALLOWED_LOGO_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
] as const;

export type LogoMimeType = (typeof ALLOWED_LOGO_TYPES)[number];

/** Logos are letterhead-scale; 1 MB is generous and keeps PDF data URIs small. */
export const MAX_LOGO_BYTES = 1_000_000;

export interface BrandingMeta {
  hasLogo: boolean;
  mimeType: string | null;
  /** Millisecond timestamp for cache-busting the on-screen logo URL. */
  updatedAt: number | null;
}

export interface LogoValidationResult {
  value?: { bytes: Buffer; mimeType: LogoMimeType };
  errors: Record<string, string>;
}

/**
 * Validates an uploaded logo posted as `{ dataBase64, mimeType }`. `dataBase64`
 * is the raw base64 (no `data:` prefix). Enforces the allowed types and size cap.
 */
export function validateLogoInput(body: unknown): LogoValidationResult {
  const errors: Record<string, string> = {};
  const input = (body ?? {}) as { dataBase64?: unknown; mimeType?: unknown };

  const mimeType = typeof input.mimeType === "string" ? input.mimeType : "";
  if (!ALLOWED_LOGO_TYPES.includes(mimeType as LogoMimeType)) {
    errors.mimeType = `Logo must be one of: ${ALLOWED_LOGO_TYPES.join(", ")}.`;
  }

  const dataBase64 = typeof input.dataBase64 === "string" ? input.dataBase64 : "";
  if (!dataBase64) {
    errors.dataBase64 = "Logo file is required.";
  }

  if (Object.keys(errors).length) return { errors };

  let bytes: Buffer;
  try {
    bytes = Buffer.from(dataBase64, "base64");
  } catch {
    return { errors: { dataBase64: "Logo could not be decoded." } };
  }
  if (bytes.length === 0) {
    return { errors: { dataBase64: "Logo file is empty." } };
  }
  if (bytes.length > MAX_LOGO_BYTES) {
    return {
      errors: {
        dataBase64: `Logo is too large (${Math.round(bytes.length / 1024)} KB). Max ${Math.round(
          MAX_LOGO_BYTES / 1024,
        )} KB.`,
      },
    };
  }

  return { value: { bytes, mimeType: mimeType as LogoMimeType }, errors: {} };
}
