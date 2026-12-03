"use client";

import { useEffect, useState } from "react";
import { HelpCircle } from "lucide-react";
import { PARAMS, propertyCandidates } from "@/lib/guided-metrics/params";
import { valueOptions } from "@/lib/guided-metrics/readiness";
import { jsonOrThrow } from "@/lib/guided-metrics/client";
import type { Answers, ParamId, ReadinessContext } from "@/lib/guided-metrics/types";

/** "Not sure? Here's what this means": a toggle that shows plain-English help. */
export function NotSure({ text, testId }: { text: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1">
      <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline" onClick={() => setOpen((o) => !o)} data-testid={testId}>
        <HelpCircle className="h-3.5 w-3.5" />
        {open ? "Hide the explanation" : "Not sure? Here's what this means"}
      </button>
      {open && <p className="mt-1 rounded-md bg-background-secondary p-2 text-xs text-foreground-secondary">{text}</p>}
    </div>
  );
}

const selectClass = "mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm";

/**
 * One definition question. Property questions list populated properties (most
 * filled first); value questions list the property's values, fetched from the
 * schema route when the property was changed in this session.
 */
export function QuestionField({
  param,
  value,
  answers,
  ctx,
  onChange,
}: {
  param: ParamId;
  value: string | undefined;
  answers: Answers;
  ctx: ReadinessContext;
  onChange: (value: string) => void;
}) {
  const def = PARAMS[param];
  const [fetched, setFetched] = useState<{ key: string; values: string[] } | null>(null);
  const [valuesError, setValuesError] = useState<{ key: string; message: string } | null>(null);
  const valuesProp = def.kind === "values" && def.valuesOf ? (typeof def.valuesOf === "string" ? def.valuesOf : answers[def.valuesOf.param] ?? "") : "";
  const known = valueOptions(param, ctx, answers);
  const needsFetch = def.kind === "values" && valuesProp && known.length === 0;
  const fetchKey = `${def.object ?? "deals"}.${valuesProp}`;

  useEffect(() => {
    if (!needsFetch || fetched?.key === fetchKey || valuesError?.key === fetchKey) return;
    let cancelled = false;
    fetch(`/api/schema/properties?objectType=${encodeURIComponent(def.object ?? "deals")}&field=${encodeURIComponent(valuesProp)}`)
      .then((res) => jsonOrThrow<{ options?: { value: string }[] }>(res, "Could not load the values"))
      .then((body) => {
        if (!cancelled) setFetched({ key: fetchKey, values: (body.options ?? []).map((o) => String(o.value)) });
      })
      .catch((e: unknown) => {
        if (!cancelled) setValuesError({ key: fetchKey, message: e instanceof Error ? e.message : "Could not load the values" });
      });
    return () => {
      cancelled = true;
    };
  }, [needsFetch, fetchKey, fetched?.key, valuesError?.key, def.object, valuesProp]);

  const id = `gm-q-${param}`;
  let control: React.ReactNode;
  if (def.kind === "pipeline") {
    control = (
      <select id={id} className={selectClass} value={value ?? ""} onChange={(e) => onChange(e.target.value)} data-testid={id}>
        <option value="">Choose a pipeline</option>
        <option value="all">All pipelines</option>
        {ctx.pipelines.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
    );
  } else if (def.kind === "property") {
    const candidates = propertyCandidates(ctx, def);
    const total = ctx.objectCounts[def.object ?? "deals"] ?? 0;
    control =
      candidates.length === 0 ? (
        <p className="mt-1 text-sm text-warning" data-testid={`${id}-none`}>
          None of the synced properties fit this question yet. Add the property to your HubSpot sync in Settings, Integrations.
        </p>
      ) : (
        <select id={id} className={selectClass} value={value ?? ""} onChange={(e) => onChange(e.target.value)} data-testid={id}>
          <option value="">Choose a property</option>
          {candidates.map((c) => (
            <option key={c.name} value={c.name}>
              {c.label} ({c.name}), filled on {c.populated.toLocaleString("en-US")} of {total.toLocaleString("en-US")}
            </option>
          ))}
        </select>
      );
  } else if (def.kind === "values") {
    const options = known.length > 0 ? known : fetched?.key === fetchKey ? fetched.values : [];
    const selected = new Set(String(value ?? "").split(",").map((v) => v.trim()).filter(Boolean));
    control = !valuesProp ? (
      <p className="mt-1 text-sm text-foreground-secondary">Answer which property holds the deal type first.</p>
    ) : valuesError?.key === fetchKey ? (
      <p className="mt-1 text-sm text-danger" data-testid={`${id}-error`}>{valuesError.message}</p>
    ) : options.length === 0 ? (
      <p className="mt-1 text-sm text-foreground-secondary">{needsFetch && fetched?.key !== fetchKey ? "Loading the values..." : "No values found on synced records."}</p>
    ) : (
      <div className="mt-1 flex flex-wrap gap-2" data-testid={id}>
        {options.map((o) => {
          const on = selected.has(o);
          return (
            <button
              key={o}
              type="button"
              onClick={() => {
                const next = new Set(selected);
                if (on) next.delete(o);
                else next.add(o);
                onChange([...next].join(","));
              }}
              className={`rounded-full border px-3 py-1 text-xs ${on ? "border-accent bg-accent-light text-accent" : "border-border text-foreground-secondary hover:bg-surface-hover"}`}
              aria-pressed={on}
            >
              {o}
            </button>
          );
        })}
      </div>
    );
  } else if (def.kind === "number") {
    control = (
      <input
        id={id}
        type="number"
        min={0}
        className={selectClass}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        data-testid={id}
      />
    );
  } else {
    control = (
      <div className="mt-1 space-y-1" data-testid={id}>
        {(def.choices ?? []).map((c) => (
          <label key={c.value} className="flex items-center gap-2 text-sm text-foreground">
            <input type="radio" name={id} checked={value === c.value} onChange={() => onChange(c.value)} />
            {c.label}
          </label>
        ))}
      </div>
    );
  }

  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {def.question}
      </label>
      {control}
      <NotSure text={def.help} testId={`${id}-help`} />
    </div>
  );
}
