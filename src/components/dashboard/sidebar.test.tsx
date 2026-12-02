import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const mockPathname = vi.fn(() => "/pipeline");
const mockSignOut = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => mockPathname() }));
vi.mock("next-auth/react", () => ({ signOut: (...a: unknown[]) => mockSignOut(...a) }));
vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));

import { SidebarView, type SidebarUser } from "./sidebar-view";
import { NAV_REGISTRY } from "@/lib/navigation/registry";
import { resolveNavigation, type ResolveInput } from "@/lib/navigation/resolve";

const resolved = (over: Partial<ResolveInput> = {}) =>
  resolveNavigation({ registry: NAV_REGISTRY, enabledModules: ["revops", "gtm"], role: "admin", roleRestrictions: [], typeLayout: {}, userOverrides: {}, ...over });
const user: SidebarUser = { name: "Jane Doe", email: "jane@example.com", roleLabel: "Admin, RevOps" };
const Sidebar = ({ sections = resolved(), u = user, loadError }: { sections?: ReturnType<typeof resolved>; u?: SidebarUser | null; loadError?: string }) => (
  <SidebarView sections={sections} user={u} loadError={loadError} />
);

const groups = {
  premade: [{ id: "p1", name: "Sales overview" }],
  yours: [{ id: "y1", name: "Board pack" }],
  shared: [{ id: "s1", name: "Alex's deals" }],
};

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

describe("the icon rail sidebar", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    mockPathname.mockReturnValue("/pipeline");
    mockSignOut.mockReset();
    fetchMock = vi.fn((url: string) => (url === "/api/dashboards/menu" ? respond(groups) : respond({})));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows seven labeled sections and highlights the current one", () => {
    render(<Sidebar />);
    for (const label of ["Insights", "Dashboards", "Billing", "Data", "Automate", "GTM", "Admin"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Revenue insights (current section)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Data" })).toHaveAttribute("aria-expanded", "false");
  });

  it("opens a flyout of the section's pages and marks the current page", () => {
    render(<Sidebar />);
    fireEvent.click(screen.getByRole("button", { name: /Revenue insights/ }));
    const flyout = screen.getByRole("dialog", { name: "Revenue insights" });
    expect(within(flyout).getByRole("link", { name: "Pipeline" })).toHaveAttribute("aria-current", "page");
    expect(within(flyout).getByRole("link", { name: "Forecast" })).toHaveAttribute("href", "/forecast");
  });

  it("navigates straight to a one-page section without a flyout", () => {
    render(<Sidebar />);
    expect(screen.getByRole("link", { name: "GTM" })).toHaveAttribute("href", "/gtm/plays");
  });

  it("closes on Escape, on an outside click and after choosing a page", () => {
    render(
      <div>
        <Sidebar />
        <p>Page content</p>
      </div>
    );
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Data" }));
    open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.mouseDown(screen.getByText("Page content"));
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("link", { name: "Recipes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves focus into the flyout so it can be used from the keyboard", () => {
    render(<Sidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Close the menu" })).toHaveFocus();
  });

  it("lists premade, your and shared dashboards by name, with links to each", async () => {
    render(<Sidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Dashboards and reports" }));
    const flyout = screen.getByRole("dialog");
    expect(await within(flyout).findByRole("link", { name: "Board pack" })).toHaveAttribute("href", "/dashboards?dashboardId=y1");
    expect(within(flyout).getByText("Premade dashboards")).toBeInTheDocument();
    expect(within(flyout).getByRole("link", { name: "Sales overview" })).toBeInTheDocument();
    expect(within(flyout).getByText("Shared with the team")).toBeInTheDocument();
    expect(within(flyout).getByRole("link", { name: "All dashboards" })).toHaveAttribute("href", "/dashboards");
    expect(within(flyout).getByRole("link", { name: "Reports" })).toHaveAttribute("href", "/reports");
  });

  it("says when dashboards fail to load, unlike the empty state, and still offers All dashboards", async () => {
    fetchMock.mockImplementation(() => respond({ error: "Failed to load dashboards" }, 500));
    render(<Sidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Dashboards and reports" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load your dashboards: Failed to load dashboards");
    expect(screen.queryByText("You have not built a dashboard yet.")).toBeNull();
    expect(screen.getByRole("link", { name: "All dashboards" })).toBeInTheDocument();
    fetchMock.mockImplementation(() => respond({ premade: [], yours: [], shared: [] }));
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("You have not built a dashboard yet.")).toBeInTheDocument();
  });

  it("renders the resolved menu: role-hidden pages are absent and a section left empty is dropped", () => {
    render(<Sidebar sections={resolved({ role: "viewer", roleRestrictions: ["/settings", "/audit", "/help", "/products"] })} />);
    expect(screen.queryByText("Admin")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Billing and revenue" }));
    const flyout = screen.getByRole("dialog");
    expect(within(flyout).queryByRole("link", { name: "Products" })).toBeNull();
    expect(within(flyout).getByRole("link", { name: "Rev Rec" })).toBeInTheDocument();
  });

  it("hides the GTM entry when the module is off and shows a renamed section from the type layout", () => {
    render(<Sidebar sections={resolved({ enabledModules: ["revops"], typeLayout: { sections: [{ id: "billing", label: "Money" }] } })} />);
    expect(screen.queryByText("GTM")).toBeNull();
    expect(screen.getByText("Money")).toBeInTheDocument();
  });

  it("makes no request for the role-views config: the server already resolved the menu", () => {
    render(<Sidebar />);
    expect(fetchMock.mock.calls.map((c) => c[0])).not.toContain("/api/settings/role-views");
  });

  it("shows the signed-in user and logs out through next-auth", () => {
    render(<Sidebar />);
    expect(screen.getByTitle("Jane Doe · Admin, RevOps")).toHaveTextContent("J");
    expect(screen.getByText("Jane")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/login" });
  });

  it("says the menu could not load instead of rendering an empty rail", () => {
    render(<Sidebar sections={[]} u={null} loadError="The menu could not be loaded." />);
    expect(screen.getByRole("alert")).toHaveTextContent("Menu could not load");
    expect(screen.queryByRole("button", { name: "Log out" })).toBeNull();
  });
});
