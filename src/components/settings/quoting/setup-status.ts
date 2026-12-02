export type ChainStep = { approverUserId: string } | { anyOf: string[] } | { role: "manager" };

export interface SetupInput {
  sections: { active: boolean; hasRule?: boolean }[];
  templates: { active: boolean; isDefault: boolean }[];
  hasLogo: boolean;
  settings: { configured: boolean; chain: unknown[]; accessMode: string };
  /** The guided steps for section rules, variables and pricing; pricingRules is null when pricing is off. */
  extended?: {
    variables: { active: boolean }[];
    pricingRules: { active: boolean }[] | null;
    priceBookEntries?: { active: boolean }[] | null;
    /**
     * Products in the live HubSpot product library: null when the library could not be
     * read, undefined when it was not checked (the step is then left out).
     */
    productCount?: number | null;
  };
}

export type SetupStepKey = "sections" | "section-rule" | "variables" | "template" | "branding" | "products" | "pricing" | "price-book" | "approvals" | "access";

export interface SetupStep {
  key: SetupStepKey;
  label: string;
  done: boolean;
  detail: string;
}

export function deriveSetupSteps(input: SetupInput): SetupStep[] {
  const activeSections = input.sections.filter((s) => s.active).length;
  const ruledSections = input.sections.filter((s) => s.active && s.hasRule).length;
  const defaultTemplate = input.templates.some((t) => t.active && t.isDefault);
  const chainLength = input.settings.chain.length;
  const ext = input.extended;
  const activeVariables = ext ? ext.variables.filter((v) => v.active).length : 0;
  const activeRules = ext?.pricingRules ? ext.pricingRules.filter((r) => r.active).length : 0;
  const bookEntries = ext?.priceBookEntries ?? null;
  const activeEntries = bookEntries ? bookEntries.filter((e) => e.active).length : 0;
  const productCount = ext?.productCount;
  const steps: (SetupStep | null | undefined)[] = [
    {
      key: "sections",
      label: "Choose the sections quotes can include",
      done: activeSections > 0,
      detail:
        activeSections > 0
          ? `${activeSections} of ${input.sections.length} sections are active.`
          : "No section is active yet, so a quote would have no terms to include. Turn on the sections your contracts need.",
    },
    ext && {
      key: "section-rule",
      label: "Make a section appear automatically",
      done: ruledSections > 0,
      detail:
        ruledSections > 0
          ? `${ruledSections} active ${ruledSections === 1 ? "section has" : "sections have"} an inclusion rule.`
          : "No active section has an inclusion rule, so reps add every conditional section by hand. Give one a rule, such as adding EU terms when the deal currency is EUR.",
    },
    ext && {
      key: "variables",
      label: "Add the variables your sections use",
      done: activeVariables > 0,
      detail:
        activeVariables > 0
          ? `${activeVariables} active ${activeVariables === 1 ? "variable is" : "variables are"} available to section bodies.`
          : "No variable is active, so section bodies cannot print your legal name, address or terms from one place.",
    },
    {
      key: "template",
      label: "Review the default template",
      done: defaultTemplate,
      detail: defaultTemplate
        ? "An active default template is set."
        : "No active template is marked as the default, so reps must pick a template on every quote. Choose one.",
    },
    {
      key: "branding",
      label: "Upload your logo",
      done: input.hasLogo,
      detail: input.hasLogo
        ? "A logo is set and prints on the quote PDF."
        : "No logo is uploaded, so quote PDFs print without a letterhead logo.",
    },
    productCount !== undefined && ext
      ? {
          key: "products",
          label: "Add your products",
          done: (productCount ?? 0) > 0,
          detail:
            productCount === null
              ? "The HubSpot product library could not be read, so this step cannot be checked. Open it to try again, or check the HubSpot connection."
              : productCount > 0
                ? `The HubSpot product library has ${productCount} ${productCount === 1 ? "product" : "products"} for quotes.`
                : "The HubSpot product library has no products, so reps have nothing to add to a quote. Create your first product here, or add products in HubSpot's product library.",
        }
      : null,
    ext?.pricingRules
      ? {
          key: "pricing",
          label: "Set up your first pricing rule",
          done: activeRules > 0,
          detail:
            activeRules > 0
              ? `${activeRules} active pricing ${activeRules === 1 ? "rule prices" : "rules price"} deal line items.`
              : "No pricing rule is active, so line items keep the price a rep types. Start from a template, test it on a deal, then save it.",
        }
      : null,
    bookEntries
      ? {
          key: "price-book",
          label: "Give your products a default price in the price book",
          done: activeEntries > 0,
          detail:
            activeEntries > 0
              ? `${activeEntries} price book ${activeEntries === 1 ? "entry prices" : "entries price"} products by default.`
              : bookEntries.length > 0
                ? `${bookEntries.length} price book ${bookEntries.length === 1 ? "entry is" : "entries are"} saved but none is active, so quotes still use HubSpot prices. Preview and activate one.`
                : "No product has a price book entry, so quotes use HubSpot prices. Give a product its pricing model (per user, tiers, a flat fee) and activate it.",
        }
      : null,
    {
      key: "approvals",
      label: "Define the approval chain",
      done: chainLength > 0,
      detail:
        chainLength > 0
          ? `The approval chain has ${chainLength} ${chainLength === 1 ? "step" : "steps"}.`
          : "No approval chain is defined, so a quote that needs approval has nobody to route to.",
    },
    {
      key: "access",
      label: "Choose who can see which deals",
      done: input.settings.configured,
      detail: input.settings.configured
        ? `The access mode is ${input.settings.accessMode}.`
        : "Quoting settings were never saved, so the default access mode applies. Confirm the mode you want.",
    },
  ];
  return steps.filter((s): s is SetupStep => Boolean(s));
}

export type ChainDraftStep = { kind: "user" | "anyOf" | "manager"; userIds: string[] };

export function chainToDraft(chain: ChainStep[]): ChainDraftStep[] {
  return chain.map((step) => {
    if ("role" in step) return { kind: "manager", userIds: [] };
    if ("anyOf" in step) return { kind: "anyOf", userIds: [...step.anyOf] };
    return { kind: "user", userIds: [step.approverUserId] };
  });
}

export function draftToChain(draft: ChainDraftStep[]): ChainStep[] {
  return draft.map((step) => {
    if (step.kind === "manager") return { role: "manager" as const };
    if (step.kind === "anyOf") return { anyOf: step.userIds };
    return { approverUserId: step.userIds[0] };
  });
}

export function validateChainDraft(draft: ChainDraftStep[]): string | null {
  for (const [i, step] of draft.entries()) {
    if (step.kind === "user" && step.userIds.length !== 1) return `Step ${i + 1} needs one approver.`;
    if (step.kind === "anyOf" && new Set(step.userIds).size < 2) return `Step ${i + 1} needs at least two people in the any-of group.`;
  }
  return null;
}

export function slugifySectionId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
