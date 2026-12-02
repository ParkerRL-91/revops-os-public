import { describe, expect, it, vi } from "vitest";
import type { HubSpotClient } from "@/lib/hubspot/client";
import { hubspotExportClient } from "./export";

describe("deal line items reader", () => {
  it("reads line items through batch/read, never search, so a just-created line is not dropped", async () => {
    const client = {
      getObjects: vi.fn(),
      batchReadObjects: vi.fn(async (_type: string, ids: string[]) =>
        ids.filter((id) => id !== "404").reverse().map((id) => ({ id, properties: { name: `Line ${id}` } }))
      ),
    } as unknown as HubSpotClient;
    const lines = await hubspotExportClient(client).batchReadLineItems(["2", "1", "404", "3"], ["name"]);
    expect(client.batchReadObjects).toHaveBeenCalledWith("line_items", ["2", "1", "404", "3"], ["name"]);
    expect(client.getObjects).not.toHaveBeenCalled();
    expect(lines.map((l) => l.id)).toEqual(["2", "1", "3"]);
  });

  it("makes no HubSpot call for a deal without line items", async () => {
    const client = { getObjects: vi.fn(), batchReadObjects: vi.fn() } as unknown as HubSpotClient;
    expect(await hubspotExportClient(client).batchReadLineItems([], ["name"])).toEqual([]);
    expect(client.batchReadObjects).not.toHaveBeenCalled();
  });
});
