import { createHash } from "node:crypto";

/**
 * Every field GET /api/recipes/datasets/[id] serves besides `data`. The tag must
 * cover the recipe-side fields too: a failed run changes lastRunStatus without
 * touching recipe_results, and a 304 would otherwise replay the old banner.
 */
export interface DatasetEtagFields {
  id: string;
  updatedAt: Date;
  executedAt: Date;
  rowCount: number;
  truncated: boolean;
  recipeName: string;
  lastRunStatus: string | null;
  lastRunError: string | null;
}

export function datasetEtag(f: DatasetEtagFields): string {
  const hash = createHash("sha1")
    .update(
      JSON.stringify([
        f.id,
        f.updatedAt.toISOString(),
        f.executedAt.toISOString(),
        f.rowCount,
        f.truncated,
        f.recipeName,
        f.lastRunStatus,
        f.lastRunError,
      ])
    )
    .digest("hex");
  return `W/"${hash}"`;
}

const opaque = (tag: string) => tag.trim().replace(/^W\//, "");

/** Weak comparison (RFC 9110 13.1.2): `*`, or any listed tag equal ignoring W/. */
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  if (ifNoneMatch.trim() === "*") return true;
  const target = opaque(etag);
  return ifNoneMatch.split(",").some((t) => opaque(t) === target);
}
