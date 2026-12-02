// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  FakePdfRenderer,
  PdfRenderError,
  assertPdfBytes,
  chromeExecutablePath,
  createChromiumRenderer,
  getPdfRenderer,
  resetPdfRenderer,
  setPdfRenderer,
} from "./renderer";

const PDF = Buffer.from("%PDF-1.4\nbody\n%%EOF");

function launcher(page: { setContent?: () => Promise<void>; pdf: () => Promise<Uint8Array> }) {
  const close = vi.fn(async () => {});
  const launch = vi.fn(async () => ({
    newPage: async () => ({ setContent: page.setContent ?? (async () => {}), pdf: page.pdf }),
    close,
  }));
  return { launch, close };
}

describe("assertPdfBytes", () => {
  it("accepts bytes that start with the PDF header", () => {
    expect(assertPdfBytes(PDF).equals(PDF)).toBe(true);
  });

  it("rejects empty and non-PDF output", () => {
    expect(() => assertPdfBytes(new Uint8Array())).toThrow(PdfRenderError);
    expect(() => assertPdfBytes(Buffer.from("<html>not a pdf</html>"))).toThrow(PdfRenderError);
  });
});

describe("Chromium renderer never reports success on failure", () => {
  it("fails with launch_failed when the browser cannot start", async () => {
    const renderer = createChromiumRenderer({
      launch: async () => {
        throw new Error("spawn ENOENT");
      },
    });
    await expect(renderer.render("<p>x</p>")).rejects.toMatchObject({ name: "PdfRenderError", code: "launch_failed" });
  });

  it("fails with render_failed and still closes the browser when printing throws", async () => {
    const { launch, close } = launcher({
      pdf: async () => {
        throw new Error("Target closed");
      },
    });
    await expect(createChromiumRenderer({ launch }).render("<p>x</p>")).rejects.toMatchObject({ code: "render_failed" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("fails with invalid_output when the browser returns bytes that are not a PDF", async () => {
    const { launch } = launcher({ pdf: async () => new Uint8Array() });
    await expect(createChromiumRenderer({ launch }).render("<p>x</p>")).rejects.toMatchObject({ code: "invalid_output" });
  });

  it("returns the bytes and closes the browser on success", async () => {
    const { launch, close } = launcher({ pdf: async () => new Uint8Array(PDF) });
    const out = await createChromiumRenderer({ launch }).render("<p>x</p>", { footerTitle: "T", footerVersion: 2 });
    expect(out.subarray(0, 5).toString()).toBe("%PDF-");
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("renderer registry and fake", () => {
  it("swaps and resets the active renderer", async () => {
    const fake = new FakePdfRenderer();
    setPdfRenderer(fake);
    expect(getPdfRenderer()).toBe(fake);
    await getPdfRenderer().render("<p>hello</p>", { footerVersion: 3 });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].options?.footerVersion).toBe(3);
    resetPdfRenderer();
    expect(getPdfRenderer()).not.toBe(fake);
  });

  it("the fake can be told to fail", async () => {
    await expect(new FakePdfRenderer({ fail: new PdfRenderError("render_failed", "boom") }).render("x")).rejects.toThrow("boom");
  });
});

describe("chromeExecutablePath", () => {
  it("prefers CHROME_EXECUTABLE_PATH", () => {
    const prev = process.env.CHROME_EXECUTABLE_PATH;
    process.env.CHROME_EXECUTABLE_PATH = "/opt/chrome";
    expect(chromeExecutablePath()).toBe("/opt/chrome");
    if (prev === undefined) delete process.env.CHROME_EXECUTABLE_PATH;
    else process.env.CHROME_EXECUTABLE_PATH = prev;
  });
});
