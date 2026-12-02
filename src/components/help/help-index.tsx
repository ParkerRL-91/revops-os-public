"use client";

import { useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { GUIDES, guidePath, searchGuides } from "@/lib/help";
import { useGetStartedStore } from "@/lib/help/get-started";

export function HelpIndex() {
  const [query, setQuery] = useState("");
  const results = searchGuides(query, GUIDES);
  const openGetStarted = useGetStartedStore((s) => s.setOpen);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold text-foreground">Help center</h1>
        <p className="text-sm text-foreground-secondary">
          Each guide explains one area of RevOps OS, defines the measures on its pages and links to the pages themselves. Pages in the app have a Help link that opens the matching guide.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3">
        <p className="text-sm text-foreground-secondary">The five first setup steps are also available as a short checklist.</p>
        <Button size="sm" variant="outline" onClick={() => openGetStarted(true)}>
          Reopen the get started window
        </Button>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-foreground-muted" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search the guides, for example stage velocity or quota"
          aria-label="Search the guides"
          className="pl-9"
        />
      </div>

      {results.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-foreground-muted">
            No guide mentions every word in that search. Try fewer words or a different term.
          </CardContent>
        </Card>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {results.map((g) => (
            <li key={g.slug}>
              <Link href={guidePath(g.slug)} className="block h-full">
                <Card className="h-full transition-colors hover:bg-surface-hover">
                  <CardContent className="space-y-1.5 p-4">
                    <h2 className="text-sm font-semibold text-foreground">{g.title}</h2>
                    <p className="text-xs leading-relaxed text-foreground-secondary">{g.summary}</p>
                  </CardContent>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
