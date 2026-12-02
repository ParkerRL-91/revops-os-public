/**
 * fetchJson — ok-checked JSON fetch, the standard for every client-side data
 * load in the app (research D-F11: an HTTP error must never
 * silently render as "no data").
 *
 * Usage:
 *   const data = await fetchJson<MyType>("/api/some-route");
 *
 * On non-2xx responses it throws FetchJsonError (an Error subclass, so
 * existing `catch (e) { e.message }` callers keep working) carrying:
 *   status  — the HTTP status code
 *   code    — the machine-readable `error` field from the JSON body when
 *             present (the app's route convention, e.g. "dataset_deleted")
 *   message — human-readable: body.message, else body.error, else statusText
 */
export class FetchJsonError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "FetchJsonError";
    this.status = status;
    this.code = code;
  }
}

export async function fetchJson<T = unknown>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  const res = await fetch(url, options);

  // Always try to parse the body — even errors often return JSON
  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    // Body is not JSON — that's fine, we fall back to statusText
  }

  if (!res.ok) {
    const code = typeof body?.error === "string" ? body.error : undefined;
    const message =
      (typeof body?.message === "string" && body.message) ||
      code ||
      res.statusText ||
      `Request failed (${res.status})`;
    throw new FetchJsonError(res.status, message, code);
  }

  return body as T;
}
