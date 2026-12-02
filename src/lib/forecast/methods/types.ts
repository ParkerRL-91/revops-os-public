/**
 * Multi-method forecast registry — shared types.
 *
 * See src/app/api/forecast/multi-method/route.ts for the
 * consumer and src/lib/config/registry.ts's `multiMethodSchema` for the
 * config shape. Each method in `src/lib/forecast/methods/*.ts` is a pure(ish)
 * async function of `(orgId, window)` that resolves one forecast number
 * mirroring the two hardcoded blocks the pre-registry route computed inline.
 */

/** Matches `multiMethodSchema.window` in src/lib/config/registry.ts. */
export type MultiMethodWindow = "current_quarter" | "current_month" | "current_year";

export interface MethodResult {
  name: string;
  value: number;
  dealCount?: number;
}

export interface MethodContext {
  orgId: string;
  window: MultiMethodWindow;
}

export type MethodFn = (ctx: MethodContext) => Promise<MethodResult>;
