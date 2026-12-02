"use client";

import { useCallback, useEffect, useState } from "react";

export class QuotingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fieldErrors?: Record<string, string[] | string>,
    readonly code?: string,
    readonly errors?: Array<{ field: string; message: string }>
  ) {
    super(message);
  }
}

type ErrorBody = { error?: string; fieldErrors?: Record<string, string[] | string>; errors?: Array<{ field: string; message: string }> };

function describe(body: ErrorBody, status: number): string {
  const fields = Object.values(body.fieldErrors ?? {}).flat();
  if (fields.length) return fields.join(" ");
  // The price book routes say why something is not valid in an errors list; show the reasons, not only the summary.
  const reasons = Array.isArray(body.errors) ? body.errors.map((e) => e.message).filter(Boolean) : [];
  const summary = body.error ?? `Request failed with status ${status}`;
  return reasons.length ? `${summary} ${reasons.join(" ")}` : summary;
}

export async function quotingFetch<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/quoting/${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new QuotingApiError(describe(body, res.status), res.status, body.fieldErrors, body.code, Array.isArray(body.errors) ? body.errors : undefined);
  return body as T;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

export function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, []);
  useEffect(() => {
    let cancelled = false;
    run()
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [run, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, loading: data === null && error === null, reload };
}

export interface QuotingCaps {
  quotingEnabled: boolean;
  pricingEnabled: boolean;
}
