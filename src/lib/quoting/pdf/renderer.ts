/**
 * PDF rendering behind an interface. Production drives system Chromium through puppeteer-core
 * (the Docker image installs it; CHROME_EXECUTABLE_PATH points at it). Tests inject
 * FakePdfRenderer. Any failure surfaces as a PdfRenderError: a renderer never returns bytes it
 * did not produce, and non-PDF output is rejected here rather than stored as a quote.
 */
import { existsSync } from "fs";

export interface PdfRenderOptions {
  footerTitle?: string;
  /** Stamped as "v<N> · exported <date>" in the page footer. */
  footerVersion?: number;
  footerDate?: string;
}

export interface PdfRenderer {
  render(html: string, options?: PdfRenderOptions): Promise<Buffer>;
}

export type PdfRenderErrorCode = "launch_failed" | "render_failed" | "invalid_output";

export class PdfRenderError extends Error {
  code: PdfRenderErrorCode;
  constructor(code: PdfRenderErrorCode, message: string) {
    super(message);
    this.name = "PdfRenderError";
    this.code = code;
  }
}

const PDF_MAGIC = "%PDF-";

export function assertPdfBytes(bytes: Uint8Array): Buffer {
  const buffer = Buffer.from(bytes);
  if (buffer.length === 0 || buffer.subarray(0, PDF_MAGIC.length).toString("latin1") !== PDF_MAGIC) {
    throw new PdfRenderError("invalid_output", "The renderer returned bytes that are not a PDF.");
  }
  return buffer;
}

export function escapeFooterText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function chromeExecutablePath(): string {
  const configured = process.env.CHROME_EXECUTABLE_PATH?.trim();
  if (configured) return configured;
  if (process.platform === "darwin") return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  for (const candidate of ["/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (existsSync(candidate)) return candidate;
  }
  return "/usr/bin/google-chrome";
}

interface PageLike {
  setContent(html: string, options?: { waitUntil?: "load" }): Promise<unknown>;
  pdf(options: Record<string, unknown>): Promise<Uint8Array>;
}

export interface BrowserLike {
  newPage(): Promise<PageLike>;
  close(): Promise<unknown>;
}

async function launchChromium(): Promise<BrowserLike> {
  const { default: puppeteer } = await import("puppeteer-core");
  return (await puppeteer.launch({
    executablePath: chromeExecutablePath(),
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  })) as unknown as BrowserLike;
}

function footerTemplate(options?: PdfRenderOptions): string {
  const title = escapeFooterText(options?.footerTitle ?? "");
  const version =
    options?.footerVersion != null
      ? escapeFooterText(`v${options.footerVersion}` + (options.footerDate ? ` · exported ${options.footerDate}` : ""))
      : "";
  return (
    `<div style="width:100%;font-size:8px;color:#9ca3af;padding:0 16mm;display:flex;justify-content:space-between;">` +
    `<span>${title}</span><span>${version}</span>` +
    `<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`
  );
}

export function createChromiumRenderer(opts: { launch?: () => Promise<BrowserLike> } = {}): PdfRenderer {
  const launch = opts.launch ?? launchChromium;
  return {
    async render(html, options) {
      let browser: BrowserLike;
      try {
        browser = await launch();
      } catch (err) {
        throw new PdfRenderError("launch_failed", `Chromium could not start: ${err instanceof Error ? err.message : String(err)}`);
      }
      let bytes: Uint8Array;
      try {
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: "load" });
        bytes = await page.pdf({
          format: "Letter",
          printBackground: true,
          displayHeaderFooter: true,
          headerTemplate: "<span></span>",
          footerTemplate: footerTemplate(options),
          margin: { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" },
        });
      } catch (err) {
        throw new PdfRenderError("render_failed", `The PDF could not be rendered: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        await browser.close().catch(() => {});
      }
      return assertPdfBytes(bytes);
    },
  };
}

/** Test double: records every call, returns a minimal PDF, or fails on demand. */
export class FakePdfRenderer implements PdfRenderer {
  calls: Array<{ html: string; options?: PdfRenderOptions }> = [];
  private fail?: Error;
  private output?: Buffer;

  constructor(opts: { fail?: Error; output?: Buffer } = {}) {
    this.fail = opts.fail;
    this.output = opts.output;
  }

  async render(html: string, options?: PdfRenderOptions): Promise<Buffer> {
    this.calls.push({ html, options });
    if (this.fail) throw this.fail;
    return this.output ?? Buffer.from(`%PDF-1.4\n% fake render ${this.calls.length}\n%%EOF`);
  }
}

let activeRenderer: PdfRenderer | null = null;

export function getPdfRenderer(): PdfRenderer {
  activeRenderer ??= createChromiumRenderer();
  return activeRenderer;
}

export function setPdfRenderer(renderer: PdfRenderer): void {
  activeRenderer = renderer;
}

export function resetPdfRenderer(): void {
  activeRenderer = null;
}
