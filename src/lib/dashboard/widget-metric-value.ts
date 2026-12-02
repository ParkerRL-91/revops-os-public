import { fetchJson } from "@/lib/fetch-json";

export function resolveMetricValue(body: unknown): number {
  const value = (body as { metric?: { value?: unknown } } | null)?.metric?.value;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("The metric response did not include a numeric value");
  }
  return value;
}

export async function loadWidgetMetricValue(metricKey: string): Promise<number> {
  return resolveMetricValue(await fetchJson(`/api/metrics/${encodeURIComponent(metricKey)}`));
}
