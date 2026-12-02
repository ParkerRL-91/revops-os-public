import NextAuth from "next-auth";
import type { Account, Profile, Session } from "@auth/core/types";
import type { JWT } from "@auth/core/jwt";
import HubSpotProvider from "./hubspot-provider";
import { getHubSpotCredentials } from "./credentials";
import { db } from "@/lib/db";
import { organizations, users } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { encrypt } from "@/lib/crypto";
import {
  createDefaultRecipes,
  createDefaultReports,
} from "@/lib/recipes/defaults";
import { env } from "@/lib/env";
import { resolveNewUserType } from "./user-types";
import { parseGrantedScopes } from "@/lib/hubspot/quoting-scopes";

/** HubSpot OAuth profile shape — hub_id is a custom field not in the standard Profile type */
type HubSpotProfile = Profile & { hub_id?: unknown; scopes?: unknown };

// Shared JWT + session callbacks
export const callbacks = {
  async jwt({ token, account, profile }: { token: JWT; account?: Account | null; profile?: HubSpotProfile }) {
    if (account && profile) {
      token.accessToken = account.access_token;
      token.refreshToken = account.refresh_token;
      token.expiresAt = account.expires_at;

      const hubId = String(profile.hub_id ?? "");
      token.hubId = hubId;
      token.accessToken = account.access_token as string;
      token.refreshToken = account.refresh_token as string;
      token.expiresAt = account.expires_at as number;

      // Null when the profile carries no scopes, so a re-login never wipes a recorded grant.
      const grantedScopes = parseGrantedScopes(profile.scopes ?? account.scope);

      try {
        // Look up org by hubId
        const existingOrg = await db.query.organizations.findFirst({
          where: eq(organizations.hubId, hubId),
        });

        let orgId: string;
        let isNewOrg = false;
        let orgDefaultUserType: unknown;

        if (existingOrg) {
          orgId = existingOrg.id;
          orgDefaultUserType = existingOrg.defaultUserType;

          // Update tokens on every login
          await db
            .update(organizations)
            .set({
              accessTokenEncrypted: encrypt(token.accessToken),
              refreshTokenEncrypted: encrypt(token.refreshToken!),
              tokenExpiresAt: new Date(token.expiresAt! * 1000),
              ...(grantedScopes ? { hubspotGrantedScopes: grantedScopes } : {}),
              updatedAt: new Date(),
            })
            .where(eq(organizations.id, orgId));
        } else {
          // Create new org with encrypted tokens
          const [newOrg] = await db
            .insert(organizations)
            .values({
              name: `HubSpot ${hubId}`,
              hubId,
              accessTokenEncrypted: encrypt(token.accessToken),
              refreshTokenEncrypted: encrypt(token.refreshToken!),
              tokenExpiresAt: new Date(token.expiresAt! * 1000),
              hubspotGrantedScopes: grantedScopes,
            })
            .returning();

          orgId = newOrg.id;
          orgDefaultUserType = newOrg.defaultUserType;
          isNewOrg = true;
        }

        // Upsert user record
        const email = (profile.email as string | undefined) ?? token.email ?? "";
        const userName = (profile.name as string | undefined) ?? token.name ?? "";

        const existingUser = await db.query.users.findFirst({
          where: and(eq(users.orgId, orgId), eq(users.email, email)),
        });

        let userRole = "viewer";

        if (existingUser) {
          userRole = existingUser.role;
          await db
            .update(users)
            .set({ lastLoginAt: new Date(), updatedAt: new Date() })
            .where(eq(users.id, existingUser.id));
          token.sub = existingUser.id;
        } else {
          // First user in a new org is admin
          const role = isNewOrg ? "admin" : "viewer";
          const [newUser] = await db
            .insert(users)
            .values({
              orgId,
              email,
              name: userName,
              role,
              userType: resolveNewUserType(orgDefaultUserType),
              lastLoginAt: new Date(),
            })
            .returning();
          userRole = role;
          token.sub = newUser.id;
        }

        token.orgId = orgId;
        token.role = userRole;

        // Create default recipes and reports for new orgs
        if (isNewOrg) {
          try {
            const recipeIds = await createDefaultRecipes(orgId);
            await createDefaultReports(orgId, recipeIds);
          } catch (e) {
            // Non-fatal: log but don't block login
            console.error("Failed to create default recipes/reports:", e);
          }
        }
      } catch (e) {
        // DB not available — continue without org context
        console.error("Auth DB lookup failed:", e);
      }
    }
    return token;
  },
  async session({ session, token }: { session: Session; token: JWT }) {
    if (session.user) session.user.id = token.sub!;
    session.hubId = token.hubId;
    session.orgId = token.orgId;
    session.role = token.role as Session["role"];
    return session;
  },
};

// Static export used for session verification in server components + middleware.
export const { auth, signIn, signOut } = NextAuth({
  providers: [],
  callbacks,
  pages: { signIn: "/login" },
  trustHost: true,
});

// Lazy-initialized NextAuth for the [...nextauth] route handler.
// Loads HubSpot credentials dynamically from DB on each request.
const dynamicAuth = NextAuth(async () => {
  const creds = await getHubSpotCredentials();
  return {
    // HubSpotProvider is a custom OAuth2 provider — cast required for v5 beta compatibility
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    providers: creds ? [HubSpotProvider(creds) as any] : [],
    callbacks,
    pages: { signIn: "/login" },
    trustHost: true,
    debug: env.NODE_ENV === "development",
  };
});

export const authHandlers = dynamicAuth.handlers;
