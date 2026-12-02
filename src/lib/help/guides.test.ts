import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { QUOTING_PAGE_KEYS } from "@/components/settings/quoting/nav";
import { MENU } from "@/lib/navigation/menu";
import { GUIDES, getGuide, guideForPath, guideLinks, searchGuides } from "./index";
import { parseInline } from "./inline";
import type { Guide } from "./types";

const APP_DIR = join(process.cwd(), "src/app");

function pageFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return pageFiles(full);
    return name === "page.tsx" ? [full] : [];
  });
}

/** Every real page path. Route groups vanish from the URL; a [param] segment stays as written. */
const PAGE_PATHS = pageFiles(APP_DIR).map((file) => {
  const segments = file
    .slice(APP_DIR.length)
    .split("/")
    .filter((s) => s && s !== "page.tsx" && !(s.startsWith("(") && s.endsWith(")")));
  return `/${segments.join("/")}`;
});

const toPattern = (path: string) => new RegExp(`^${path.split("/").map((s) => (s.startsWith("[") ? "[^/]+" : s)).join("/")}$`);
const ROUTES = PAGE_PATHS.map(toPattern);

const routeExists = (path: string) => ROUTES.some((r) => r.test(path));

const SETTINGS_SOURCE = readFileSync(join(APP_DIR, "(dashboard)/settings/page.tsx"), "utf8");
const SETTINGS_TABS = new Set<string>([...SETTINGS_SOURCE.matchAll(/\{ key: "([a-z-]+)", label:/g)].map((m) => m[1]).concat([...QUOTING_PAGE_KEYS]));

function allText(guide: Guide): string[] {
  const out: string[] = [guide.title, guide.summary];
  for (const section of guide.sections) {
    out.push(section.heading);
    for (const block of section.blocks) {
      if (block.type === "paragraph" || block.type === "note") out.push(block.text);
      else if (block.type === "definitions") out.push(...block.items.flatMap((i) => [i.term, i.text]));
      else out.push(...block.items);
    }
  }
  return out;
}

describe("help guides", () => {
  it("covers the guides the help center promises, each with a unique slug", () => {
    const slugs = GUIDES.map((g) => g.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs).toEqual(
      expect.arrayContaining(["getting-started", "pipeline", "forecasting", "scenario-planning", "quoting", "gtm-plays", "settings", "admin-and-users", "date-context"])
    );
  });

  it("links every guide to existing pages, and every settings link to a real settings tab", () => {
    const bad: string[] = [];
    for (const guide of GUIDES) {
      const links = guideLinks(guide);
      expect(links.length, `${guide.slug} has no links`).toBeGreaterThan(0);
      for (const href of links) {
        const [path, hash] = href.split("#");
        const slug = path.startsWith("/help/") ? path.slice("/help/".length) : null;
        const ok = slug !== null ? getGuide(slug) !== undefined : routeExists(path);
        if (!ok) bad.push(`${guide.slug}: ${href} is not a page`);
        else if (path === "/settings" && hash && !SETTINGS_TABS.has(hash)) bad.push(`${guide.slug}: ${href} is not a settings tab`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("points every related guide and every back-link page at something that exists", () => {
    for (const guide of GUIDES) {
      for (const slug of guide.related) expect(getGuide(slug), `${guide.slug} relates to ${slug}`).toBeDefined();
      expect(guide.related).not.toContain(guide.slug);
      for (const prefix of guide.pages) {
        expect(PAGE_PATHS.some((p) => p === prefix || p.startsWith(`${prefix}/`)), `${guide.slug} page prefix ${prefix}`).toBe(true);
      }
    }
  });

  it("has a guide for every page in the left menu except Help itself", () => {
    const menuHrefs = MENU.flatMap((s) => s.items.map((i) => i.href)).filter((h) => h !== "/help");
    const uncovered = menuHrefs.filter((h) => !guideForPath(h) && h !== "/dashboards");
    expect(uncovered).toEqual([]);
    expect(guideForPath("/dashboards")?.slug).toBe("dashboards-and-reports");
  });

  it("opens the scenario guide from scenario tabs and the forecast guide from the forecast summary", () => {
    expect(guideForPath("/forecast")?.slug).toBe("forecasting");
    expect(guideForPath("/forecast/cash")?.slug).toBe("scenario-planning");
    expect(guideForPath("/gtm/runs/abc")?.slug).toBe("gtm-plays");
    expect(guideForPath("/help")).toBeUndefined();
    expect(guideForPath(null)).toBeUndefined();
  });

  it("only writes inline links to internal paths", () => {
    for (const guide of GUIDES) {
      for (const text of allText(guide)) {
        expect(text).not.toMatch(/\]\((?!\/)/);
        for (const seg of parseInline(text)) if (seg.kind === "link") expect(seg.href.startsWith("/")).toBe(true);
      }
    }
  });

  it("follows the writing rules: no hype words and no zero-padded numbers in headings", () => {
    const hype = /\b(powerful|seamless|seamlessly|robust|unlock|empower|transform|supercharge|cutting-edge|best-in-class|comprehensive)\b/i;
    for (const guide of GUIDES) {
      for (const text of allText(guide)) expect(text, `${guide.slug}: ${text}`).not.toMatch(hype);
      for (const heading of [guide.title, ...guide.sections.map((s) => s.heading)]) expect(heading).not.toMatch(/\b0\d\b/);
    }
  });

  it("gives every guide at least one section and a task-style step list or definitions", () => {
    for (const guide of GUIDES) {
      expect(guide.sections.length).toBeGreaterThan(0);
      const types = guide.sections.flatMap((s) => s.blocks.map((b) => b.type));
      expect(types.includes("steps") || types.includes("definitions"), guide.slug).toBe(true);
    }
  });
});

describe("help search", () => {
  it("returns every guide for an empty query", () => {
    expect(searchGuides("  ")).toHaveLength(GUIDES.length);
  });

  it("finds a guide from a term that appears only inside its body", () => {
    expect(searchGuides("stage velocity").map((g) => g.slug)).toContain("pipeline");
    expect(searchGuides("lawful basis").map((g) => g.slug)).toEqual(["gtm-plays"]);
  });

  it("requires every word to match", () => {
    expect(searchGuides("quote zzzznotaword")).toEqual([]);
  });
});
