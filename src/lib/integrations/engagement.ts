/**
 * Engagement Tool Integration
 *
 * Provider abstraction for Gong, Outreach, and Salesloft.
 * Currently returns mock data; ready for real API implementations.
 */

// ─── Types ──────────────────────────────────────────────────────

export interface EngagementCall {
  id: string;
  dealId: string;
  title: string;
  date: string;
  durationSeconds: number;
  participants: string[];
  outcome: "completed" | "no_answer" | "voicemail" | "cancelled";
  recordingUrl?: string;
  provider: EngagementProviderType;
}

export interface EngagementEmail {
  id: string;
  dealId: string;
  subject: string;
  date: string;
  from: string;
  to: string[];
  status: "sent" | "opened" | "replied" | "bounced";
  provider: EngagementProviderType;
}

export type EngagementProviderType = "gong" | "outreach" | "salesloft";

export interface EngagementProviderConfig {
  type: EngagementProviderType;
  apiKey?: string;
  enabled: boolean;
}

export interface EngagementProvider {
  type: EngagementProviderType;
  displayName: string;
  getCallsForDeal(dealId: string): Promise<EngagementCall[]>;
  getEmailsForDeal(dealId: string): Promise<EngagementEmail[]>;
  testConnection(): Promise<{ ok: boolean; error?: string }>;
}

// ─── Gong Provider (Placeholder) ────────────────────────────────

class GongProvider implements EngagementProvider {
  type: EngagementProviderType = "gong";
  displayName = "Gong";

  async getCallsForDeal(dealId: string): Promise<EngagementCall[]> {
    // Placeholder — returns mock data until real Gong API is integrated
    return [
      {
        id: `gong-call-${dealId}-1`,
        dealId,
        title: "Discovery Call",
        date: new Date(Date.now() - 7 * 86400000).toISOString(),
        durationSeconds: 1800,
        participants: ["rep@company.com", "buyer@prospect.com"],
        outcome: "completed",
        provider: "gong",
      },
    ];
  }

  async getEmailsForDeal(dealId: string): Promise<EngagementEmail[]> {
    return [
      {
        id: `gong-email-${dealId}-1`,
        dealId,
        subject: "Follow-up: Discovery Call",
        date: new Date(Date.now() - 6 * 86400000).toISOString(),
        from: "rep@company.com",
        to: ["buyer@prospect.com"],
        status: "opened",
        provider: "gong",
      },
    ];
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    return { ok: false, error: "Gong integration not yet configured" };
  }
}

// ─── Outreach Provider (Placeholder) ────────────────────────────

class OutreachProvider implements EngagementProvider {
  type: EngagementProviderType = "outreach";
  displayName = "Outreach";

  async getCallsForDeal(dealId: string): Promise<EngagementCall[]> {
    return [
      {
        id: `outreach-call-${dealId}-1`,
        dealId,
        title: "Prospecting Call",
        date: new Date(Date.now() - 14 * 86400000).toISOString(),
        durationSeconds: 900,
        participants: ["sdr@company.com", "contact@prospect.com"],
        outcome: "completed",
        provider: "outreach",
      },
    ];
  }

  async getEmailsForDeal(dealId: string): Promise<EngagementEmail[]> {
    return [
      {
        id: `outreach-email-${dealId}-1`,
        dealId,
        subject: "Quick question about your pipeline",
        date: new Date(Date.now() - 13 * 86400000).toISOString(),
        from: "sdr@company.com",
        to: ["contact@prospect.com"],
        status: "replied",
        provider: "outreach",
      },
    ];
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    return { ok: false, error: "Outreach integration not yet configured" };
  }
}

// ─── Salesloft Provider (Placeholder) ───────────────────────────

class SalesloftProvider implements EngagementProvider {
  type: EngagementProviderType = "salesloft";
  displayName = "Salesloft";

  async getCallsForDeal(dealId: string): Promise<EngagementCall[]> {
    return [
      {
        id: `salesloft-call-${dealId}-1`,
        dealId,
        title: "Demo Call",
        date: new Date(Date.now() - 3 * 86400000).toISOString(),
        durationSeconds: 2700,
        participants: ["ae@company.com", "cto@prospect.com"],
        outcome: "completed",
        provider: "salesloft",
      },
    ];
  }

  async getEmailsForDeal(dealId: string): Promise<EngagementEmail[]> {
    return [
      {
        id: `salesloft-email-${dealId}-1`,
        dealId,
        subject: "Proposal: Enterprise Plan",
        date: new Date(Date.now() - 2 * 86400000).toISOString(),
        from: "ae@company.com",
        to: ["cto@prospect.com", "cfo@prospect.com"],
        status: "sent",
        provider: "salesloft",
      },
    ];
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    return { ok: false, error: "Salesloft integration not yet configured" };
  }
}

// ─── Registry ───────────────────────────────────────────────────

const PROVIDERS: Record<EngagementProviderType, EngagementProvider> = {
  gong: new GongProvider(),
  outreach: new OutreachProvider(),
  salesloft: new SalesloftProvider(),
};

export function getEngagementProvider(type: EngagementProviderType): EngagementProvider {
  const provider = PROVIDERS[type];
  if (!provider) throw new Error(`Unknown engagement provider: ${type}`);
  return provider;
}

export function listEngagementProviders(): { type: EngagementProviderType; displayName: string; description: string }[] {
  return [
    { type: "gong", displayName: "Gong", description: "Call recording and conversation intelligence" },
    { type: "outreach", displayName: "Outreach", description: "Sales engagement and sequencing platform" },
    { type: "salesloft", displayName: "Salesloft", description: "Revenue workflow and sales engagement" },
  ];
}
