export type InlineSegment = { kind: "text"; text: string } | { kind: "link"; label: string; href: string };

const LINK = /\[([^\]]+)\]\((\/[^)\s]*)\)/g;

export function parseInline(text: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    out.push({ kind: "link", label: m[1], href: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

export function stripInline(text: string): string {
  return parseInline(text)
    .map((s) => (s.kind === "text" ? s.text : s.label))
    .join("");
}
