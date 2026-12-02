import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { env } from "@/lib/env";

/**
 * Middleware for authentication and routing.
 *
 * This is a presence-only session check — a fail-closed backstop for routes
 * that forget to call withTenant(). It does NOT verify the session token
 * (edge middleware can't reach the Node-only DB-backed auth() call used by
 * withTenant()); real org resolution and role checks still happen there.
 *
 * In non-production environments withTenant() has a DB-backed dev fallback
 * that works with no session at all, so middleware must not block requests
 * here when NODE_ENV !== "production" — otherwise local dev without a
 * logged-in session would be locked out.
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Forwarded so server components can see the requested page (the server sidebar enforces role and module access with it).
  // Always overwritten, so a client-supplied value is never trusted.
  const forwarded = new Headers(request.headers);
  forwarded.set("x-pathname", pathname);
  const next = () => NextResponse.next({ request: { headers: forwarded } });

  // Public routes that don't require auth
  const publicPaths = ["/login", "/api/auth", "/onboarding", "/setup", "/api/setup", "/api/health", "/api/data-quality/cron", "/api/recipes/cron", "/api/cron/forecast-snapshot", "/api/cron/dashboard-delivery", "/api/cron/report-delivery", "/api/sync/cron", "/api/notifications/detect", "/api/notifications/digest", "/api/notifications/slack-digest"];
  const isPublicPath =
    pathname !== "/api/setup/hubspot" &&
    publicPaths.some((p) => pathname.startsWith(p));

  if (isPublicPath) {
    return next();
  }

  // Dev/test fallback: withTenant() resolves a session-less request to the
  // first org in the DB. Mirror that here so middleware doesn't block it.
  if (env.NODE_ENV !== "production") {
    return next();
  }

  const sessionToken =
    request.cookies.get("authjs.session-token")?.value ||
    request.cookies.get("__Secure-authjs.session-token")?.value;

  if (!sessionToken) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    return NextResponse.redirect(loginUrl);
  }

  return next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization)
     * - favicon.ico
     * - public assets
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
