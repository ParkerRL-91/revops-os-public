"use client";

import { createContext, useContext, type ReactNode } from "react";

const HomeQuoteSlotContext = createContext<ReactNode>(null);

/** Carries the server-resolved home quote widget (or nothing) to the client dashboards page. */
export function HomeQuoteSlotProvider({ slot, children }: { slot: ReactNode; children: ReactNode }) {
  return <HomeQuoteSlotContext.Provider value={slot}>{children}</HomeQuoteSlotContext.Provider>;
}

export function useHomeQuoteSlot(): ReactNode {
  return useContext(HomeQuoteSlotContext);
}
