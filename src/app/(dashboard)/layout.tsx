import { Sidebar } from "@/components/dashboard/sidebar";
import { SyncFreshnessBar } from "@/components/sync-freshness-bar";
import { GlobalDateBar } from "@/components/global-date-bar";
import { CommandPalette } from "@/components/command-palette";
import { GetStartedDialog } from "@/components/help/get-started-dialog";
import { Providers } from "./providers";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Providers>
      <div className="flex h-full">
        <Sidebar />
        <div className="flex flex-1 flex-col overflow-hidden">
          <SyncFreshnessBar />
          <GlobalDateBar />
          <main className="flex-1 overflow-y-auto bg-background-secondary p-6 transition-colors duration-200">
            {children}
          </main>
          <CommandPalette />
          <GetStartedDialog />
        </div>
      </div>
    </Providers>
  );
}
