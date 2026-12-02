import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { generateBoardPackage, type SlideType } from "@/lib/export/board-package";

const VALID_SLIDES: SlideType[] = [
  "arr-bridge",
  "pipeline-coverage",
  "nrr-trend",
  "win-rate",
  "forecast-accuracy",
  "team-performance",
  "cohort-retention",
];

/**
 * POST /api/export/board-package
 *
 * Body: { slides: SlideType[], companyName?: string }
 * Returns the board package data as JSON.
 */
// audit-exempt: read-only export generation — builds a file from existing data, mutates nothing
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = await request.json();
    const { slides = [], companyName } = body;

    const validSlides = (slides as string[]).filter((s): s is SlideType =>
      VALID_SLIDES.includes(s as SlideType)
    );

    if (validSlides.length === 0) {
      return NextResponse.json(
        { error: "No valid slide types provided", validTypes: VALID_SLIDES },
        { status: 400 }
      );
    }

    const pkg = await generateBoardPackage(ctx.orgId, validSlides, companyName);

    return NextResponse.json(pkg);
  } catch (e) {
    console.error("Board package generation failed:", e);
    return NextResponse.json(
      { error: "Failed to generate board package" },
      { status: 500 }
    );
  }
}
