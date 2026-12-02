import { requireModule } from "@/lib/modules/guards";
import { GtmSidebar } from "@/components/gtm/gtm-sidebar";
import { Providers } from "../(dashboard)/providers";

/**
 * The GTM workspace shell.
 *
 * A route group rather than a path segment, so /gtm/* pages get their own chrome without the
 * revenue side's eighteen nav links above them. Session handling is shared — there is one
 * login, not two — so this reuses the dashboard's Providers rather than standing up a second
 * SessionProvider that would disagree with the first.
 *
 * Page access is already deny-by-default in src/proxy.ts: anything outside PUBLIC_PAGES
 * redirects to login, so /gtm inherits that without naming itself anywhere.
 */
export default async function GtmLayout({ children }: { children: React.ReactNode }) {
  await requireModule("gtm");
  return (
    <Providers>
      <div className="flex h-full">
        <GtmSidebar />
        <div className="flex flex-1 flex-col overflow-hidden">
          <main className="flex-1 overflow-y-auto bg-background-secondary p-6">{children}</main>
        </div>
      </div>
    </Providers>
  );
}
