/**
 * Orders work so every org gets a turn before any org gets a second one: each
 * org's items are sorted by nextRunAt (nulls last), orgs are ordered by their
 * earliest item, and the result takes one item per org per round. A tick that
 * runs out of time budget then defers the tail of the largest backlogs rather
 * than every org behind the first one. Ties on nextRunAt break by
 * id, so the order never depends on the order the rows came back in.
 */
export function interleaveByOrg<T extends { id: string; orgId: string; nextRunAt: Date | null }>(items: T[]): T[] {
  const time = (item: T) => item.nextRunAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const byTimeThenId = (a: T, b: T) => time(a) - time(b) || a.id.localeCompare(b.id);
  const byOrg = new Map<string, T[]>();
  for (const item of items) {
    const queue = byOrg.get(item.orgId);
    if (queue) queue.push(item);
    else byOrg.set(item.orgId, [item]);
  }
  const queues = [...byOrg.values()].map((queue) => queue.sort(byTimeThenId));
  queues.sort((a, b) => byTimeThenId(a[0], b[0]));

  const out: T[] = [];
  for (let round = 0; out.length < items.length; round++) {
    for (const queue of queues) {
      if (round < queue.length) out.push(queue[round]);
    }
  }
  return out;
}
