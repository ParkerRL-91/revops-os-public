"use client";

import { useCallback, useEffect, useState } from "react";
import { quotingFetch, QuotingApiError, type QuotingCaps } from "./api";
import { AccessPage } from "./access-page";
import { ApprovalsPage } from "./approvals-page";
import { BrandingPage } from "./branding-page";
import { ClaimsPage } from "./claims-page";
import type { QuotingGate, QuotingPageKey } from "./nav";
import { PricingPage } from "./pricing-page";
import { ProductsPage } from "./products-page";
import { SectionsPage } from "./sections-page";
import { SetupGuide } from "./setup-guide";
import { TemplatesPage } from "./templates-page";
import { VariablesPage } from "./variables-page";

/** Reads the module gate: 404 means Quoting is off for this org; any other failure is an error, never "off". */
export function useQuotingGate(): { gate: QuotingGate; retry: () => void } {
  const [gate, setGate] = useState<QuotingGate>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    quotingFetch<QuotingCaps>("capabilities")
      .then((caps) => !cancelled && setGate(caps.quotingEnabled ? { status: "on", pricingEnabled: caps.pricingEnabled } : { status: "off" }))
      .catch((e) => !cancelled && setGate(e instanceof QuotingApiError && e.status === 404 ? { status: "off" } : { status: "error" }));
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const retry = useCallback(() => {
    setGate({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);
  return { gate, retry };
}

export function QuotingTab({ pageKey }: { pageKey: QuotingPageKey }) {
  switch (pageKey) {
    case "quoting":
      return <SetupGuide />;
    case "quoting-sections":
      return <SectionsPage />;
    case "quoting-templates":
      return <TemplatesPage />;
    case "quoting-branding":
      return <BrandingPage />;
    case "quoting-variables":
      return <VariablesPage />;
    case "quoting-approvals":
      return <ApprovalsPage />;
    case "quoting-pricing":
      return <PricingPage />;
    case "quoting-products":
      return <ProductsPage />;
    case "quoting-access":
      return <AccessPage />;
    case "quoting-claims":
      return <ClaimsPage />;
  }
}
