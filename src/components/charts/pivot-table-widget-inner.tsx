"use client";

import { useState, useCallback } from "react";
import PivotTableUI from "react-pivottable/PivotTableUI";
import type { PivotTableUIProps } from "react-pivottable/PivotTableUI";
import "react-pivottable/pivottable.css";
import "./pivot-table-widget.css";

export interface PivotTableState {
  rows: string[];
  cols: string[];
  vals: string[];
  aggregatorName: string;
  rendererName: string;
}

export interface PivotTableWidgetInnerProps {
  data: Record<string, unknown>[];
  state: PivotTableState;
  onStateChange: (state: PivotTableState) => void;
}

const DEFAULT_STATE: PivotTableState = {
  rows: [],
  cols: [],
  vals: [],
  aggregatorName: "Count",
  rendererName: "Table",
};

export function PivotTableWidgetInner({ data, state, onStateChange }: PivotTableWidgetInnerProps) {
  const [localState, setLocalState] = useState<PivotTableState>({ ...DEFAULT_STATE, ...state });

  const handleChange = useCallback(
    (next: PivotTableUIProps) => {
      const nextState: PivotTableState = {
        rows: next.rows ?? [],
        cols: next.cols ?? [],
        vals: next.vals ?? [],
        aggregatorName: next.aggregatorName ?? "Count",
        rendererName: next.rendererName ?? "Table",
      };
      setLocalState(nextState);
      onStateChange(nextState);
    },
    [onStateChange],
  );

  return (
    <div className="pivot-table-widget">
      <PivotTableUI
        data={data as PivotTableUIProps["data"]}
        onChange={handleChange}
        {...localState}
      />
    </div>
  );
}
