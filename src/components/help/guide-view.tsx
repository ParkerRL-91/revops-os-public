import Link from "next/link";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { getGuide, guidePath, HELP_PATH, type Guide, type GuideBlock } from "@/lib/help";
import { GuideText } from "./guide-text";

function Block({ block }: { block: GuideBlock }) {
  switch (block.type) {
    case "paragraph":
      return (
        <p className="text-sm leading-relaxed text-foreground-secondary">
          <GuideText text={block.text} />
        </p>
      );
    case "note":
      return (
        <p className="rounded-lg border border-border bg-background-secondary px-4 py-3 text-sm leading-relaxed text-foreground-secondary">
          <GuideText text={block.text} />
        </p>
      );
    case "steps":
      return (
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-foreground-secondary">
          {block.items.map((item, i) => (
            <li key={i}>
              <GuideText text={item} />
            </li>
          ))}
        </ol>
      );
    case "list":
      return (
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-foreground-secondary">
          {block.items.map((item, i) => (
            <li key={i}>
              <GuideText text={item} />
            </li>
          ))}
        </ul>
      );
    case "definitions":
      return (
        <dl className="space-y-3 text-sm leading-relaxed">
          {block.items.map((item) => (
            <div key={item.term}>
              <dt className="font-medium text-foreground">{item.term}</dt>
              <dd className="text-foreground-secondary">
                <GuideText text={item.text} />
              </dd>
            </div>
          ))}
        </dl>
      );
  }
}

export function GuideView({ guide, variant = "page" }: { guide: Guide; variant?: "page" | "modal" }) {
  const inModal = variant === "modal";
  const related = guide.related.map(getGuide).filter((g): g is Guide => g !== undefined);
  return (
    <div className={inModal ? "space-y-6" : "mx-auto max-w-3xl space-y-6"}>
      {!inModal && (
      <Link href={HELP_PATH} className="inline-flex items-center gap-1.5 text-sm text-foreground-secondary hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" />
        All help guides
      </Link>
      )}

      <div className="space-y-2">
        {!inModal && <h1 className="text-2xl font-bold text-foreground">{guide.title}</h1>}
        <p className="text-sm text-foreground-secondary">{guide.summary}</p>
      </div>

      <Card>
        <CardContent className="p-4">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-foreground-muted">Open the pages in this guide</p>
          <ul className="flex flex-wrap gap-2">
            {guide.openLinks.map((l) => (
              <li key={l.href + l.label}>
                <Link
                  href={l.href}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-surface-hover"
                >
                  {l.label}
                  <ArrowUpRight className="h-3 w-3 text-foreground-muted" />
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {!inModal && guide.sections.length > 2 && (
        <nav aria-label="On this page" className="text-sm">
          <ul className="space-y-1">
            {guide.sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="text-foreground-secondary hover:text-foreground">
                  {s.heading}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {guide.sections.map((section) => (
        <section key={section.id} id={section.id} className="scroll-mt-6 space-y-3">
          <h2 className="text-lg font-semibold text-foreground">{section.heading}</h2>
          {section.blocks.map((block, i) => (
            <Block key={i} block={block} />
          ))}
        </section>
      ))}

      {related.length > 0 && (
        <section className="space-y-3 border-t border-border pt-6">
          <h2 className="text-lg font-semibold text-foreground">Related guides</h2>
          <ul className="space-y-1.5 text-sm">
            {related.map((g) => (
              <li key={g.slug}>
                <Link href={guidePath(g.slug)} className="font-medium text-accent underline-offset-2 hover:underline">
                  {g.title}
                </Link>
                <span className="text-foreground-secondary"> — {g.summary}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
