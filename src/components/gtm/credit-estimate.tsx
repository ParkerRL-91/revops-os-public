import type { CreditEstimate as Estimate } from "@/lib/gtm/providers/types";
import { formatCount } from "@/lib/format";

/**
 * The cost of a paid GTM action, shown before it can be started. States the most
 * it can cost and whether every rate behind the number is confirmed by Apollo or our own reading.
 */
export function CreditEstimate({ estimate, className }: { estimate: Estimate; className?: string }) {
  if (estimate.max === 0) {
    return <p className={`text-xs text-foreground-secondary ${className ?? ""}`}>This uses no credits.</p>;
  }
  return (
    <div className={`text-xs ${className ?? ""}`} data-testid="credit-estimate">
      <p className="text-foreground">
        Costs up to <span className="font-semibold">{formatCount(estimate.max)} {estimate.max === 1 ? "credit" : "credits"}</span>
        {estimate.min !== estimate.max && <> (at least {formatCount(estimate.min)})</>}.{" "}
        <span className={estimate.verified ? "text-success" : "text-warning"}>
          {estimate.verified ? "Rate confirmed by Apollo." : "Includes a rate Apollo has not confirmed."}
        </span>
      </p>
      {estimate.notes.length > 0 && (
        <ul className="mt-1 list-disc pl-4 text-foreground-secondary">
          {estimate.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
