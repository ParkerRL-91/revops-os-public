import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { USER_TYPE_LABELS } from "@/lib/auth/user-types";
import { redirectFor, resolveSections } from "@/lib/navigation/context";
import { loadNavigationContext } from "@/lib/navigation/server";
import { SidebarView } from "./sidebar-view";

/**
 * The left menu, resolved on the server so it renders with no flash. It also enforces the same
 * resolution on direct page loads: a role-restricted or module-off page redirects. Layouts are not
 * re-rendered on client-side navigation, so soft navigation to a hidden page is only stopped by the
 * link not being there.
 */
export async function Sidebar() {
  let nav;
  try {
    nav = await loadNavigationContext();
  } catch (e) {
    console.error("[navigation] could not resolve the menu:", e instanceof Error ? e.message : e);
    return <SidebarView sections={[]} user={null} loadError="The menu could not be loaded." />;
  }
  if (!nav) return <SidebarView sections={[]} user={null} />;

  const target = redirectFor(nav, (await headers()).get("x-pathname"));
  if (target) redirect(target);

  const role = nav.role.charAt(0).toUpperCase() + nav.role.slice(1);
  return (
    <SidebarView
      sections={resolveSections(nav)}
      user={{ name: nav.userName, email: nav.userEmail, roleLabel: `${role}, ${USER_TYPE_LABELS[nav.userType]}` }}
    />
  );
}
