import { beforeEach, describe, expect, it, vi } from "vitest";
import { NAV_REGISTRY } from "@/lib/navigation/registry";

const mockHeaders = vi.fn();
const mockRedirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT:${to}`);
});
const mockLoad = vi.fn();
vi.mock("next/headers", () => ({ headers: async () => ({ get: (k: string) => mockHeaders(k) }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => mockRedirect(to) }));
vi.mock("@/lib/navigation/server", () => ({ loadNavigationContext: () => mockLoad() }));
vi.mock("./sidebar-view", () => ({ SidebarView: () => null }));

import { Sidebar } from "./sidebar";

const nav = (over: Record<string, unknown> = {}) => ({
  orgId: "o1", userId: "u1", role: "viewer", userType: "revops", userName: "Vic", userEmail: "v@x.com",
  enabledModules: ["revops"], roleRestrictions: ["/settings"], typeLayout: {}, userOverrides: {}, ...over,
});

describe("the server sidebar enforces access on page load", () => {
  beforeEach(() => {
    mockRedirect.mockClear();
    mockHeaders.mockReset();
  });

  it("redirects a role-restricted page", async () => {
    mockHeaders.mockReturnValue("/settings");
    mockLoad.mockResolvedValue(nav());
    await expect(Sidebar()).rejects.toThrow("NEXT_REDIRECT:/?notice=restricted");
  });

  it("redirects a page of a module that is off", async () => {
    mockHeaders.mockReturnValue("/gtm/plays");
    mockLoad.mockResolvedValue(nav());
    await expect(Sidebar()).rejects.toThrow("NEXT_REDIRECT:/?notice=module-disabled");
  });

  it("renders the menu for an open page", async () => {
    mockHeaders.mockReturnValue("/pipeline");
    mockLoad.mockResolvedValue(nav());
    const el = await Sidebar();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(el.props.sections.length).toBeGreaterThan(0);
    expect(el.props.user).toMatchObject({ name: "Vic", roleLabel: "Viewer, RevOps" });
    expect(el.props.sections.flatMap((s: { items: { href: string }[] }) => s.items.map((i) => i.href))).not.toContain("/settings");
    expect(NAV_REGISTRY.items.length).toBeGreaterThan(0);
  });

  it("shows an error state, not an empty menu or a redirect, when the menu cannot be resolved", async () => {
    mockHeaders.mockReturnValue("/settings");
    mockLoad.mockRejectedValue(new Error("db down"));
    const el = await Sidebar();
    expect(el.props.loadError).toMatch(/could not be loaded/);
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});
