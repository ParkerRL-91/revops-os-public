export type GuideBlock =
  | { type: "paragraph"; text: string }
  | { type: "steps"; items: string[] }
  | { type: "list"; items: string[] }
  | { type: "definitions"; items: { term: string; text: string }[] }
  | { type: "note"; text: string };

export interface GuideSection {
  id: string;
  heading: string;
  blocks: GuideBlock[];
}

export interface GuideLink {
  label: string;
  href: string;
}

/**
 * Text fields may contain inline links written as `[label](/path)`; only internal paths are allowed.
 * `pages` lists the path prefixes whose small "Help" link points at this guide.
 */
export interface Guide {
  slug: string;
  title: string;
  summary: string;
  keywords: string[];
  openLinks: GuideLink[];
  pages: string[];
  related: string[];
  sections: GuideSection[];
}
