// Role/service names that read wrong in a personal greeting — most notably a
// bootstrap admin account.
const NON_PERSON_NAMES = new Set([
  'admin',
  'administrator',
  'root',
  'test',
  'user',
  'users',
  'support',
  'sales',
  'info',
  'hello',
  'team',
  'noreply',
  'no-reply',
  'demo',
  'account',
  'quote',
  'quotes',
]);

/**
 * The first name to greet the user by, or undefined when nothing about the
 * account reads like a person's name (e.g. a bootstrap "Admin" account) — the
 * greeting then falls back to a plain "Good afternoon." with no name.
 */
export function personFirstName(name: string | null, email: string): string | undefined {
  const fromName = name?.trim().split(/\s+/)[0];
  const fromEmail = email.split('@')[0];
  const candidate = (fromName && fromName.length > 0 ? fromName : fromEmail)?.trim();
  if (!candidate || candidate.length < 2) return undefined;
  // A person's name: starts with a letter, then only letters, apostrophes, or
  // hyphens (no digits, dots, or underscores that mark a handle or service).
  if (!/^\p{L}[\p{L}'-]*$/u.test(candidate)) return undefined;
  if (NON_PERSON_NAMES.has(candidate.toLowerCase())) return undefined;
  return candidate;
}
