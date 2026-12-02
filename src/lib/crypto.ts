import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { env } from "@/lib/env";

function getKey(): Buffer {
  const secret =
    env.NEXTAUTH_SECRET || env.AUTH_SECRET || env.TOKEN_ENCRYPTION_KEY;

  if (!secret) {
    if (env.NODE_ENV === "production") {
      throw new Error(
        "NEXTAUTH_SECRET, AUTH_SECRET, or TOKEN_ENCRYPTION_KEY must be set in production to encrypt stored OAuth tokens."
      );
    }
    return scryptSync(
      "revops-os-dev-secret-change-in-production",
      "revops-os-app-config-salt",
      32
    );
  }

  return scryptSync(secret, "revops-os-app-config-salt", 32);
}

export function encrypt(plaintext: string): string {
  const key = getKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  // Layout: iv(12 bytes) + authTag(16 bytes) + encrypted
  return Buffer.concat([iv, authTag, encrypted]).toString("base64");
}

export function decrypt(ciphertext: string): string {
  const key = getKey();
  const buf = Buffer.from(ciphertext, "base64");
  const iv = buf.subarray(0, 12);
  const authTag = buf.subarray(12, 28);
  const encrypted = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  return decipher.update(encrypted) + decipher.final("utf8");
}
