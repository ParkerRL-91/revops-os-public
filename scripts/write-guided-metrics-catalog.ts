/**
 * Regenerates docs/guided-metrics-catalog.md from the guided
 * metrics catalog. Run: npx tsx scripts/write-guided-metrics-catalog.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderCatalogMarkdown } from "../src/lib/guided-metrics/catalog-doc";

const target = join(__dirname, "..", "docs", "guided-metrics-catalog.md");
writeFileSync(target, renderCatalogMarkdown());
console.log(`Wrote ${target}`);
