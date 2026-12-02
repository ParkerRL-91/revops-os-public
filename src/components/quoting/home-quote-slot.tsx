import { loadNavigationContext } from "@/lib/navigation/server";
import type { NavContext } from "@/lib/navigation/context";
import { ErrorState } from "@/components/error-state";
import { canSeeHomeQuoteWidget } from "./home-quote-access";
import { HomeQuoteWidget } from "./home-quote-widget";

/** Server-resolved slot for the dashboards page: the widget, an error card when access cannot be resolved, or nothing. */
export async function HomeQuoteSlot() {
  let nav: NavContext | null;
  try {
    nav = await loadNavigationContext();
  } catch (e) {
    console.error("[quoting] could not resolve the home quote widget:", e instanceof Error ? e.message : e);
    return <ErrorState compact title="Your quotes could not be loaded" message="Quoting access could not be checked. Reload the page to try again." />;
  }
  if (!nav || !canSeeHomeQuoteWidget(nav)) return null;
  return <HomeQuoteWidget />;
}
