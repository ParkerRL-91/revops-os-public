"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ALLOWED_LOGO_TYPES, MAX_LOGO_BYTES } from "@/lib/quoting/branding-shared";
import { errorText, quotingFetch, useLoad } from "./api";
import { ErrorBox, Loading, Panel, SavedNote } from "./ui";

interface BrandingMeta {
  hasLogo: boolean;
  mimeType: string | null;
  updatedAt: number | null;
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The logo file could not be read."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

export function BrandingPage({ onChanged }: { onChanged?: () => void }) {
  const { data, error, reload } = useLoad(() => quotingFetch<BrandingMeta>("branding"));
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function upload(file: File) {
    setProblem(null);
    setNote(null);
    if (!(ALLOWED_LOGO_TYPES as readonly string[]).includes(file.type)) return setProblem(`The logo must be a PNG, JPEG, WebP or SVG file. This file is ${file.type || "of an unknown type"}.`);
    if (file.size > MAX_LOGO_BYTES) return setProblem(`The logo is ${Math.round(file.size / 1024)} KB and the limit is ${Math.round(MAX_LOGO_BYTES / 1024)} KB.`);
    setBusy(true);
    try {
      await quotingFetch("branding", { method: "POST", body: { dataBase64: await toBase64(file), mimeType: file.type } });
      setNote("Logo saved. New quote PDFs print it on the letterhead.");
      reload();
      onChanged?.();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function clear() {
    setBusy(true);
    setProblem(null);
    setNote(null);
    try {
      await quotingFetch("branding", { method: "DELETE" });
      setNote("Logo removed.");
      reload();
      onChanged?.();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Branding" description="The logo printed on the quote letterhead and the exported PDF. PNG, JPEG, WebP or SVG, up to 1 MB.">
      {(error || problem) && <ErrorBox>{error ?? problem}</ErrorBox>}
      {note && <SavedNote>{note}</SavedNote>}
      {!data && !error && <Loading what="branding" />}
      {data && (
        <div className="space-y-4">
          {data.hasLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/api/quoting/branding/logo?v=${data.updatedAt ?? 0}`} alt="Current quote logo" className="max-h-24 rounded-lg border border-border bg-white p-3" />
          ) : (
            <p className="text-sm text-foreground-secondary">No logo is set, so quote PDFs print without a letterhead logo.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <input ref={input} type="file" accept={ALLOWED_LOGO_TYPES.join(",")} className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <Button onClick={() => input.current?.click()} disabled={busy}>
              {data.hasLogo ? "Replace the logo" : "Upload a logo"}
            </Button>
            {data.hasLogo && (
              <Button variant="outline" onClick={clear} disabled={busy}>
                Remove the logo
              </Button>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
