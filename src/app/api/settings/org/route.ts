import { NextRequest } from "next/server";
import { GET as sectionGET, PUT as sectionPUT } from "@/app/api/settings/section/[key]/route";

const KEY_PARAMS = Promise.resolve({ key: "orgSettings" });

/**
 * GET /api/settings/org
 *
 * Reference migration onto the generic org-config section handler
 * (src/lib/config/registry.ts). No behavior change: this route
 * still returns org settings merged with defaults, still stored in
 * organizations.orgConfig.orgSettings.
 */
export async function GET() {
  return sectionGET(new NextRequest("http://internal/api/settings/section/orgSettings"), {
    params: KEY_PARAMS,
  });
}

/**
 * PUT /api/settings/org
 *
 * Reference migration onto the generic org-config section handler. Still
 * admin-only, still validated the same way (field-level errors on bad
 * input), still audit-logged with entityType "org_settings" (preserved via
 * the registry's `auditEntityType` override) so existing audit-log queries
 * filtering on that string keep working unchanged.
 */
// audit-exempt: delegates to settings/section/[key]/route.ts PUT, which
// imports logAuditEvent from "@/lib/audit" and is called with this request.
export async function PUT(request: NextRequest) {
  return sectionPUT(request, { params: KEY_PARAMS });
}
