import Link from "next/link";
import { parseInline } from "@/lib/help/inline";

export function GuideText({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((seg, i) =>
        seg.kind === "text" ? (
          <span key={i}>{seg.text}</span>
        ) : (
          <Link key={i} href={seg.href} className="font-medium text-accent underline-offset-2 hover:underline">
            {seg.label}
          </Link>
        )
      )}
    </>
  );
}
