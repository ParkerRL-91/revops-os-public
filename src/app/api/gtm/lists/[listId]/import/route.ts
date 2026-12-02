import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { getList, importAccountCsv, importPeopleCsv } from "@/lib/gtm/lists/service";
import { canEditLists, listErrorResponse } from "@/lib/gtm/lists/http";
import { withModule } from "@/lib/modules/guards";

/** About 5 MB of CSV text; far beyond any list someone builds by hand. */
const MAX_CSV_CHARS = 5_000_000;

// POST /api/gtm/lists/[listId]/import { csv, commit } — preview (commit false) or import a CSV.
// The preview lists every rejected row with its reason.
export async function POST(request: Request, { params }: { params: Promise<{ listId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  if (!canEditLists(ctx.role)) return NextResponse.json({ error: "Only an admin or manager can change a list" }, { status: 403 });
  const { listId } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  if (typeof body.csv !== "string" || !body.csv.trim()) return NextResponse.json({ error: "Choose a CSV file with a header row" }, { status: 400 });
  if (body.csv.length > MAX_CSV_CHARS) return NextResponse.json({ error: "That file is too large; split it into smaller files" }, { status: 400 });
  const commit = body.commit === true;
  try {
    const list = await getList(ctx.orgId, listId);
    const result =
      list.kind === "account"
        ? await importAccountCsv(ctx.orgId, listId, ctx.userId, body.csv, commit)
        : await importPeopleCsv(ctx.orgId, listId, ctx.userId, body.csv, commit);
    if (commit) {
      await logAuditEvent({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: AUDIT_ACTIONS.GTM_LIST_MEMBERS_ADD,
        entityType: "gtm_list",
        entityId: listId,
        changes: { members: { before: null, after: { source: "csv", added: result.added, rejected: result.preview.rejected } } },
        request,
      });
    }
    return NextResponse.json(result);
  } catch (e) {
    return listErrorResponse(e, "import the CSV", ctx.orgId);
  }
}
