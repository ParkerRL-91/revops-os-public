/**
 * Module augmentation for NextAuth v5 (auth.js v5 beta).
 * Extends the Session and JWT interfaces with RevOps OS–specific fields.
 *
 * These augmentations are picked up globally by TypeScript; no import is needed.
 * See: https://authjs.dev/getting-started/typescript
 */

import type { UserRole } from "@/types";

declare module "next-auth" {
  /** Augmented Session — includes org context populated in the `session` callback */
  interface Session {
    orgId?: string;
    hubId?: string;
    role?: UserRole;
  }
}

declare module "@auth/core/jwt" {
  /** Augmented JWT — custom fields written in the `jwt` callback */
  interface JWT {
    orgId?: string;
    hubId?: string;
    role?: string;
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number;
  }
}
