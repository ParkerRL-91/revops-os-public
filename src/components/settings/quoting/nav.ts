import { BookMarked, BookOpen, FileText, GitBranch, Image as ImageIcon, KeyRound, Lock, Rocket, Tag, Variable, type LucideIcon } from "lucide-react";

export const QUOTING_PAGE_KEYS = [
  "quoting",
  "quoting-sections",
  "quoting-templates",
  "quoting-branding",
  "quoting-variables",
  "quoting-approvals",
  "quoting-pricing",
  "quoting-products",
  "quoting-access",
  "quoting-claims",
] as const;

export type QuotingPageKey = (typeof QUOTING_PAGE_KEYS)[number];

export interface QuotingPage {
  key: QuotingPageKey;
  label: string;
  icon: LucideIcon;
}

const PAGES: Record<QuotingPageKey, Omit<QuotingPage, "key">> = {
  quoting: { label: "Quoting Setup", icon: Rocket },
  "quoting-sections": { label: "Sections", icon: BookOpen },
  "quoting-templates": { label: "Templates", icon: FileText },
  "quoting-branding": { label: "Branding", icon: ImageIcon },
  "quoting-variables": { label: "Variables", icon: Variable },
  "quoting-approvals": { label: "Approvals", icon: GitBranch },
  "quoting-pricing": { label: "Pricing Rules", icon: Tag },
  "quoting-products": { label: "Price Book", icon: BookMarked },
  "quoting-access": { label: "Access", icon: Lock },
  "quoting-claims": { label: "Build Claims", icon: KeyRound },
};

export type QuotingGate =
  | { status: "loading" }
  | { status: "off" }
  | { status: "error" }
  | { status: "on"; pricingEnabled: boolean };

export function visibleQuotingPages(gate: QuotingGate): QuotingPage[] {
  if (gate.status === "loading" || gate.status === "off") return [];
  const pricing = gate.status === "error" || (gate.status === "on" && gate.pricingEnabled);
  return QUOTING_PAGE_KEYS.filter((key) => (key !== "quoting-pricing" && key !== "quoting-products") || pricing).map((key) => ({ key, ...PAGES[key] }));
}
