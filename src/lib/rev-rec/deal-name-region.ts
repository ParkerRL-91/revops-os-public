/**
 * Region hints for the rev-rec schedules filter, read from a deal-naming prefix.
 *
 * Many teams prefix deal names with short uppercase codes separated by " - ",
 * e.g. "EMEA - DE - Acme Renewal" or "NA - Acme". The code closest to the
 * descriptive name is treated as the region hint ("DE" and "NA" above). No
 * codes are hard-coded: any leading segment of 2-4 uppercase letters counts,
 * and a deal name without such a prefix yields no hint. The schedules route
 * filters on the hint with a case-insensitive substring match on deal_name.
 */
const CODE_RE = /^[A-Z]{2,4}$/;

export function regionHintFromDealName(dealName: string): string | null {
  const segments = dealName.split(/\s+-\s+/).map((s) => s.trim());
  // The last segment is the descriptive name, never a code.
  let hint: string | null = null;
  for (let i = 0; i < segments.length - 1; i++) {
    if (!CODE_RE.test(segments[i])) break;
    hint = segments[i];
  }
  return hint;
}
