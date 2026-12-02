"use client";

import { useState } from "react";

export interface ChartAnnotation {
  id: string;
  annotationDate: string;
  label: string;
  description?: string | null;
  createdAt: string;
}

interface AnnotationMarkerProps {
  annotation: ChartAnnotation;
  /** X position as percentage (0-100) within the chart area */
  xPercent: number;
}

/**
 * Annotation marker rendered as a vertical line with a hover tooltip.
 * Position via absolute positioning within a relative-positioned chart container.
 */
export function AnnotationMarker({ annotation, xPercent }: AnnotationMarkerProps) {
  const [hovered, setHovered] = useState(false);

  return (
    <div
      className="absolute top-0 bottom-0 z-10"
      style={{ left: `${xPercent}%` }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* Vertical line */}
      <div className="absolute inset-y-0 w-px bg-foreground-muted/50 pointer-events-none" />

      {/* Marker dot at top */}
      <div className="absolute -top-1 -left-1.5 h-3 w-3 rounded-full bg-accent border-2 border-background cursor-pointer" />

      {/* Tooltip */}
      {hovered && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50 w-48 rounded-lg border border-border bg-surface-elevated shadow-lg p-2">
          <p className="text-xs font-semibold text-foreground">{annotation.label}</p>
          {annotation.description && (
            <p className="text-[10px] text-foreground-secondary mt-0.5">{annotation.description}</p>
          )}
          <p className="text-[10px] text-foreground-muted mt-1">
            {new Date(annotation.annotationDate).toLocaleDateString()}
          </p>
        </div>
      )}
    </div>
  );
}

interface AnnotationLayerProps {
  annotations: ChartAnnotation[];
  /** The chart's date range — annotations outside this range are hidden */
  startDate: string;
  endDate: string;
}

/**
 * Overlay layer that positions multiple annotation markers within a chart area.
 * Wrap your chart in a relative-positioned container and place this alongside it.
 */
export function AnnotationLayer({ annotations, startDate, endDate }: AnnotationLayerProps) {
  const start = new Date(startDate).getTime();
  const end = new Date(endDate).getTime();
  const range = end - start;

  if (range <= 0) return null;

  const visible = annotations.filter((a) => {
    const d = new Date(a.annotationDate).getTime();
    return d >= start && d <= end;
  });

  return (
    <>
      {visible.map((a) => {
        const d = new Date(a.annotationDate).getTime();
        const pct = ((d - start) / range) * 100;
        return <AnnotationMarker key={a.id} annotation={a} xPercent={pct} />;
      })}
    </>
  );
}
