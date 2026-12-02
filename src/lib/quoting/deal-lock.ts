/** Advisory-lock key for every write that changes what a deal's quotes, exports or primary look like. */
export function dealLockKey(orgId: string, dealId: string): string {
  return `quoting:${orgId}:${dealId}`;
}
