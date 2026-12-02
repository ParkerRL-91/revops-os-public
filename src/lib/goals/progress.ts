export interface OwnerFilter {
  clause: string;
  params: string[];
}

/**
 * Builds the optional `AND properties->>'hubspot_owner_id' = $N` clause for a
 * goal-progress query. Returns an empty clause (org-wide) when ownerId is null,
 * so the same query works for both team goals and per-rep goals.
 */
export function buildOwnerFilter(
  ownerId: string | null | undefined,
  nextParamIndex: number
): OwnerFilter {
  if (!ownerId) {
    return { clause: "", params: [] };
  }
  return {
    clause: ` AND properties->>'hubspot_owner_id' = $${nextParamIndex}`,
    params: [ownerId],
  };
}

export function calculateGoalPercentage(
  currentValue: number,
  targetValue: number
): number {
  return targetValue > 0 ? Math.round((currentValue / targetValue) * 100) : 0;
}
