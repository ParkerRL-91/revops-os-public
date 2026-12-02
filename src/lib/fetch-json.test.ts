import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchJson, FetchJsonError } from "./fetch-json";

function mockResponse(
  status: number,
  body: unknown,
  { json = true }: { json?: boolean } = {}
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText:
      { 200: "OK", 400: "Bad Request", 404: "Not Found", 500: "Internal Server Error" }[
        status
      ] ?? "",
    json: json
      ? async () => body
      : async () => {
          throw new SyntaxError("Unexpected token");
        },
  } as Response;
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchJson", () => {
  it("returns the parsed JSON body on 2xx", async () => {
    fetchMock.mockResolvedValue(mockResponse(200, { datasets: [{ id: "a" }] }));
    const data = await fetchJson<{ datasets: { id: string }[] }>("/api/x");
    expect(data.datasets).toEqual([{ id: "a" }]);
  });

  it("passes url and init through to fetch", async () => {
    fetchMock.mockResolvedValue(mockResponse(200, {}));
    await fetchJson("/api/x", { method: "POST", body: "{}" });
    expect(fetchMock).toHaveBeenCalledWith("/api/x", {
      method: "POST",
      body: "{}",
    });
  });

  it("throws FetchJsonError with status + code from the body's error field", async () => {
    fetchMock.mockResolvedValue(
      mockResponse(404, {
        error: "dataset_deleted",
        message: "This dataset no longer exists.",
      })
    );
    const err = (await fetchJson("/api/recipes/datasets/dead").catch((e: unknown) => e)) as FetchJsonError;
    expect(err).toBeInstanceOf(FetchJsonError);
    expect(err.status).toBe(404);
    expect(err.code).toBe("dataset_deleted");
    expect(err.message).toBe("This dataset no longer exists.");
  });

  it("falls back to the error code as message when body.message is absent", async () => {
    fetchMock.mockResolvedValue(mockResponse(400, { error: "Recipe not found" }));
    const err = (await fetchJson("/api/x").catch((e: unknown) => e)) as FetchJsonError;
    expect(err).toBeInstanceOf(FetchJsonError);
    expect(err.status).toBe(400);
    expect(err.code).toBe("Recipe not found");
    expect(err.message).toBe("Recipe not found");
  });

  it("falls back to statusText for non-JSON error bodies, with no code", async () => {
    fetchMock.mockResolvedValue(mockResponse(500, null, { json: false }));
    const err = (await fetchJson("/api/x").catch((e: unknown) => e)) as FetchJsonError;
    expect(err).toBeInstanceOf(FetchJsonError);
    expect(err.status).toBe(500);
    expect(err.code).toBeUndefined();
    expect(err.message).toBe("Internal Server Error");
  });

  it("is an Error subclass so message-only callers keep working", async () => {
    fetchMock.mockResolvedValue(mockResponse(400, { error: "bad input" }));
    try {
      await fetchJson("/api/x");
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(Error);
      expect((e as Error).message).toBe("bad input");
    }
  });

  it("does NOT throw on 2xx even when the body contains an error-shaped field", async () => {
    fetchMock.mockResolvedValue(mockResponse(200, { error: "soft-warning", rows: [] }));
    await expect(fetchJson("/api/x")).resolves.toEqual({
      error: "soft-warning",
      rows: [],
    });
  });
});
