"use client";

import { useEffect, useState } from "react";

interface BrandingMeta {
  hasLogo: boolean;
  updatedAt: number | null;
}

/**
 * Company logo letterhead at the top of the on-screen quote document, above the `.q-brand` name
 * block. Renders nothing when no logo is uploaded; the PDF emits its own `.q-logo` from a data URI.
 * A failed branding read hides the logo only: the quote content does not depend on it.
 */
export function QuoteLogo() {
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/quoting/branding", { credentials: "include" })
      .then((res) => (res.ok ? (res.json() as Promise<BrandingMeta>) : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((meta) => {
        if (!cancelled) setLogoUrl(meta.hasLogo ? `/api/quoting/branding/logo?v=${meta.updatedAt ?? 0}` : null);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (failed || !logoUrl) return null;
  return (
    <div className="q-logo">
      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin dynamic route */}
      <img src={logoUrl} alt="Company logo" />
    </div>
  );
}
