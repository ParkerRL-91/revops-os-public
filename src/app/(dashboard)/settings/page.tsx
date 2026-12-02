"use client";

import { useEffect, useState } from "react";
import NextLink from "next/link";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePrerequisites } from "@/hooks/use-prerequisites";
import {
  Building2,
  Link,
  ShieldCheck,
  Bell,
  Shield,
  Target,
  Calendar,
  Layers,
  Eye,
  AlertCircle,
  FlaskConical,
  TrendingUp,
  Package,
  BarChart3,
  Puzzle,
  type LucideIcon,
} from "lucide-react";
import { GeneralTab } from "@/components/settings/general-tab";
import { IntegrationsTab } from "@/components/settings/integrations-tab";
import { DataQualityTab } from "@/components/settings/data-quality-tab";
import { NotificationsTab } from "@/components/settings/notifications-tab";
import { SecurityTab } from "@/components/settings/security-tab";
import { QuotaManagementTab } from "@/components/settings/quota-management-tab";
import { ScheduledReportsTab } from "@/components/settings/scheduled-reports-tab";
import { SegmentationTab } from "@/components/settings/segmentation-tab";
import { RoleViewsTab } from "@/components/settings/role-views-tab";
import { ModulesTab } from "@/components/settings/modules-tab";
import { ConfigSectionPanel } from "@/components/settings/config-section-panel";
import { ForecastingTab } from "@/components/settings/forecasting-tab";
import { BookingsTab } from "@/components/settings/bookings-tab";
import { MetricsTab } from "@/components/settings/metrics-tab";
import { QUOTING_PAGE_KEYS, visibleQuotingPages } from "@/components/settings/quoting/nav";
import { Button } from "@/components/ui/button";
import { QuotingTab, useQuotingGate } from "@/components/settings/quoting/quoting-tab";

interface SettingsNavItem {
  key: string;
  label: string;
  icon: LucideIcon;
}

interface SettingsNavGroup {
  heading: string;
  items: SettingsNavItem[];
}

// Tab keys double as #hash deep links. the project's backward-compat guarantee:
// existing keys must never be renamed or removed; regrouping is display-only.
const NAV_GROUPS: SettingsNavGroup[] = [
  {
    heading: "Organization",
    items: [
      { key: "general", label: "General", icon: Building2 },
      { key: "security", label: "Security", icon: Shield },
      { key: "notifications", label: "Notifications", icon: Bell },
      { key: "feature-flags", label: "Feature Flags", icon: FlaskConical },
      { key: "modules", label: "Modules", icon: Puzzle },
    ],
  },
  {
    heading: "Data and Integrations",
    items: [
      { key: "integrations", label: "Integrations", icon: Link },
      { key: "data-quality", label: "Data Quality", icon: ShieldCheck },
      { key: "segments", label: "Segmentation", icon: Layers },
    ],
  },
  {
    heading: "Revenue Model",
    items: [
      { key: "forecasting", label: "Forecasting", icon: TrendingUp },
      { key: "bookings", label: "Bookings", icon: Package },
      { key: "metrics", label: "Metrics", icon: BarChart3 },
      { key: "quotas", label: "Quota Management", icon: Target },
    ],
  },
  {
    heading: "Reporting and Views",
    items: [
      { key: "schedules", label: "Scheduled Reports", icon: Calendar },
      { key: "role-views", label: "Role Views", icon: Eye },
    ],
  },
];

const VALID_TABS = [...NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key)), ...QUOTING_PAGE_KEYS];

/**
 * Connect-first notice shown at the top of tabs that only do anything once
 * HubSpot is connected and data has synced (Data Quality, Quota Management,
 * Scheduled Reports). Small and unobtrusive; links to the integrations tab.
 */
function ConnectFirstNotice({ children }: { children: string }) {
  return (
    <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2.5">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      <p className="text-xs text-foreground-secondary">
        {children}{" "}
        <NextLink href="/settings#integrations" className="font-medium text-accent hover:underline">
          Connect HubSpot on the Integrations tab
        </NextLink>{" "}
        to get started.
      </p>
    </div>
  );
}

export default function SettingsPage() {
  // Start on "general" so the server and first client render match; the hash
  // is applied after mount.
  const [activeTab, setActiveTab] = useState("general");
  const prerequisites = usePrerequisites();
  const { gate: quotingGate, retry: retryQuotingGate } = useQuotingGate();
  const quotingPages = visibleQuotingPages(quotingGate);
  const navGroups: SettingsNavGroup[] = quotingPages.length ? [...NAV_GROUPS, { heading: "Quoting", items: quotingPages }] : NAV_GROUPS;
  const notConnected =
    !prerequisites.loading &&
    !prerequisites.error &&
    prerequisites.data !== null &&
    !prerequisites.data.hubspotConnected;

  useEffect(() => {
    function onHashChange() {
      const hash = window.location.hash.replace("#", "");
      if (VALID_TABS.includes(hash)) setActiveTab(hash);
    }
    onHashChange();
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  function handleTabChange(value: string) {
    setActiveTab(value);
    window.location.hash = value;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Settings</h1>
        <p className="text-sm text-foreground-secondary">
          Organization settings, sync configuration, team management, and
          integrations
        </p>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        orientation="vertical"
        className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]"
      >
        <TabsList className="grid h-auto w-full grid-cols-2 items-start justify-start gap-4 bg-transparent p-0 sm:grid-cols-4 lg:sticky lg:top-4 lg:flex lg:flex-col lg:items-stretch lg:self-start">
          {navGroups.map((group) => (
            <div key={group.heading} className="space-y-0.5">
              <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-foreground-muted">
                {group.heading}
              </p>
              {group.items.map(({ key, label, icon: Icon }) => (
                <TabsTrigger
                  key={key}
                  value={key}
                  className="w-full justify-start px-3 py-1.5 text-foreground-secondary hover:bg-background-tertiary hover:text-foreground data-[state=active]:bg-background-tertiary"
                >
                  <Icon className="mr-2 h-3.5 w-3.5 shrink-0" />
                  {label}
                </TabsTrigger>
              ))}
            </div>
          ))}
        </TabsList>

        <div className="min-w-0">

        <TabsContent value="general">
          <GeneralTab />
        </TabsContent>

        <TabsContent value="integrations">
          <IntegrationsTab />
        </TabsContent>

        <TabsContent value="data-quality">
          {notConnected && (
            <ConnectFirstNotice>
              Data-quality checks run against your synced CRM records, so there is nothing to check until HubSpot is connected and a sync has completed.
            </ConnectFirstNotice>
          )}
          <DataQualityTab />
        </TabsContent>

        <TabsContent value="notifications">
          <NotificationsTab />
        </TabsContent>

        <TabsContent value="security">
          <SecurityTab />
        </TabsContent>

        <TabsContent value="quotas">
          {notConnected && (
            <ConnectFirstNotice>
              Quota attainment compares each rep&apos;s closed-won revenue against their quota, which requires synced deals and owners from HubSpot.
            </ConnectFirstNotice>
          )}
          <QuotaManagementTab />
        </TabsContent>

        <TabsContent value="schedules">
          {notConnected && (
            <ConnectFirstNotice>
              Scheduled reports run against your synced CRM data, so they have nothing to report on until HubSpot is connected and a sync has completed.
            </ConnectFirstNotice>
          )}
          <ScheduledReportsTab />
        </TabsContent>

        <TabsContent value="segments">
          <SegmentationTab />
        </TabsContent>

        <TabsContent value="modules">
          <ModulesTab />
        </TabsContent>

        <TabsContent value="role-views">
          <RoleViewsTab />
        </TabsContent>

        <TabsContent value="feature-flags">
          <ConfigSectionPanel sectionKey="features" />
        </TabsContent>

        <TabsContent value="forecasting">
          <ForecastingTab />
        </TabsContent>

        <TabsContent value="bookings">
          <BookingsTab />
        </TabsContent>

        <TabsContent value="metrics">
          <MetricsTab />
        </TabsContent>

        {QUOTING_PAGE_KEYS.map((key) => (
          <TabsContent key={key} value={key}>
            {quotingGate.status === "error" ? (
              <div className="space-y-3">
                <p className="text-sm text-foreground-secondary">Quoting settings could not be loaded. The capabilities check failed.</p>
                <Button variant="outline" size="sm" onClick={retryQuotingGate}>
                  Retry
                </Button>
              </div>
            ) : quotingPages.some((p) => p.key === key) ? (
              <QuotingTab pageKey={key} />
            ) : quotingGate.status === "loading" ? (
              <p className="text-sm text-foreground-muted">Loading Quoting settings...</p>
            ) : (
              <p className="text-sm text-foreground-secondary">
                {quotingGate.status === "off"
                  ? "Quoting is not enabled for this organization, so these settings are hidden."
                  : "The Quoting pricing engine is not enabled for this organization, so pricing rules are hidden."}
              </p>
            )}
          </TabsContent>
        ))}
        </div>
      </Tabs>
    </div>
  );
}
