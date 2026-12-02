import { checkPathAccess } from "@/lib/navigation/resolve";
import { NAV_REGISTRY } from "@/lib/navigation/registry";
import type { NavContext } from "@/lib/navigation/context";

/** The widget shows only to a user who may open the quote board: the module is on and their role and page restrictions allow it. */
export function canSeeHomeQuoteWidget(nav: NavContext): boolean {
  return checkPathAccess({ ...nav, registry: NAV_REGISTRY, pathname: "/quoting" }).allowed;
}
