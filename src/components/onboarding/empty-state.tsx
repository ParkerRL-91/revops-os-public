"use client";

/**
 * The rich empty state built for is now the canonical `SetupGate`
 * (`src/components/setup-gate.tsx`). This module re-exports it under
 * the historical `EmptyState` name so any existing import path keeps working;
 * new code should import `SetupGate` directly.
 */
export { SetupGate as EmptyState } from "@/components/setup-gate";
