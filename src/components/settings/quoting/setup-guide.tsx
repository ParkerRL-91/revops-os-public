"use client";

import { useState } from "react";
import { Check, Circle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HubSpotReconnectBanner } from "@/components/settings/hubspot-reconnect-banner";
import { AccessPage } from "./access-page";
import { ApprovalsPage, loadSettings } from "./approvals-page";
import { quotingFetch, errorText, useLoad, type QuotingCaps } from "./api";
import { BrandingPage } from "./branding-page";
import { PricingPage } from "./pricing-page";
import { ProductsPage } from "./products-page";
import { NewProductForm } from "./new-product-form";
import { SectionsPage, toggleSection, type SectionSummary } from "./sections-page";
import { deriveSetupSteps, type SetupStep, type SetupStepKey } from "./setup-status";
import { TemplatesPage, type TemplateSummary } from "./templates-page";
import { VariablesPage } from "./variables-page";
import { Check2, ErrorBox, Loading, Panel } from "./ui";

async function loadSetup() {
  const [sections, templates, branding, settings, variables, caps] = await Promise.all([
    quotingFetch<{ sections: SectionSummary[] }>("sections"),
    quotingFetch<{ templates: TemplateSummary[] }>("templates"),
    quotingFetch<{ hasLogo: boolean }>("branding"),
    loadSettings(),
    quotingFetch<{ variables: { active: boolean }[] }>("variables"),
    quotingFetch<QuotingCaps>("capabilities"),
  ]);
  const pricingRules = caps.pricingEnabled ? (await quotingFetch<{ rules: { active: boolean }[] }>("pricing/rules")).rules : null;
  // The price book step reads the entries table itself, never a checkbox.
  const priceBookEntries = caps.pricingEnabled ? (await quotingFetch<{ entries: { active: boolean }[] }>("price-book")).entries : null;
  // The products step reads the live HubSpot product library; the currency only prices the
  // list, not its size. A failed read is its own state (null): the step says the library could not be
  // read, never that it is empty, and the rest of the guide still loads.
  let productCount: number | null;
  try {
    productCount = (await quotingFetch<{ products: unknown[] }>("products?currency=USD")).products.length;
  } catch (err) {
    console.warn("[quoting setup] the HubSpot product library could not be read", err);
    productCount = null;
  }
  return {
    steps: deriveSetupSteps({
      sections: sections.sections,
      templates: templates.templates,
      hasLogo: branding.hasLogo,
      settings: settings.settings,
      extended: { variables: variables.variables, pricingRules, priceBookEntries, productCount },
    }),
    sections: sections.sections,
  };
}

function SectionPicker({ sections, onChanged }: { sections: SectionSummary[]; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  async function toggle(s: SectionSummary, active: boolean) {
    setBusy(s.id);
    setError(null);
    try {
      await toggleSection(s.id, { active });
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground-secondary">Turn on the sections your quotes can include. Sections you turn off stay in the library and can be turned on later.</p>
      {error && <ErrorBox>{error}</ErrorBox>}
      {sections.length === 0 && <p className="text-sm text-foreground-secondary">The library has no sections. Add one on the Sections page.</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {sections.map((s) => (
          <Check2 key={s.id} label={s.name} checked={s.active} disabled={busy === s.id} onChange={(v) => toggle(s, v)} />
        ))}
      </div>
    </div>
  );
}

function GuideSteps({ steps }: { steps: string[] }) {
  return (
    <ol className="list-decimal space-y-1 rounded-lg bg-surface-hover py-2 pl-8 pr-3 text-sm text-foreground-secondary">
      {steps.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ol>
  );
}

export function SetupGuide() {
  const { data, error, reload } = useLoad(loadSetup);
  const [open, setOpen] = useState<SetupStepKey | null>(null);

  function body(step: SetupStep) {
    switch (step.key) {
      case "sections":
        return <SectionPicker sections={data!.sections} onChanged={reload} />;
      case "section-rule":
        return (
          <div className="space-y-3">
            <GuideSteps
              steps={[
                "Choose Edit on a section that belongs only on some deals, such as regional terms, or add a new section.",
                "Under Inclusion rule, choose Add a condition, then pick a field, how to compare it and a value, for example Deal currency code is EUR.",
                "Read the sentence under the rule to check it says what you mean, then test it against a real deal.",
                "Save the section. This step is done once an active section has a rule.",
              ]}
            />
            <SectionsPage onChanged={reload} />
          </div>
        );
      case "variables":
        return (
          <div className="space-y-3">
            <GuideSteps
              steps={[
                "Review the built-in variables and fill in the values for your company, such as your legal name and payment terms.",
                "Add a variable for any other text that more than one section prints.",
                "Use the variable in a section body as {{name}}. This step is done once a variable is active.",
              ]}
            />
            <VariablesPage onChanged={reload} />
          </div>
        );
      case "products":
        return (
          <div className="space-y-3">
            <GuideSteps
              steps={[
                "Enter the product name and its unit price; add a SKU, a billing frequency and a description if you use them.",
                "Create the product. It is saved to your HubSpot product library, so it is also available in HubSpot.",
                "Give it a price in the price book step below if its price depends on quantity or the deal. This step is done once the library has a product.",
              ]}
            />
            <p className="text-sm text-foreground-secondary">Products can also be added in HubSpot&apos;s product library; they count here on the next check.</p>
            <NewProductForm defaultCurrency="USD" callbackUrl="/settings#quoting" onCreated={reload} />
          </div>
        );
      case "pricing":
        return (
          <div className="space-y-3">
            <GuideSteps
              steps={[
                "Choose Add a pricing rule and start from a template such as Per-seat graduated tiers, or from a blank rule.",
                "Choose which line items the rule prices and how it prices them; each option shows a worked example.",
                "Optionally limit the rule to certain deals with a condition, such as Deal currency code is EUR.",
                "Read the sentence that says what the rule does, then test it on a real deal to see each line priced with and without it.",
                "Create the rule. This step is done once an active pricing rule exists.",
              ]}
            />
            <PricingPage onChanged={reload} />
          </div>
        );
      case "price-book":
        return (
          <div className="space-y-3">
            <GuideSteps
              steps={[
                "Pick a price book, or create one such as Standard, and choose which deals it applies to.",
                "Choose Add a price on a product and pick its model: a flat fee, a price per user, or volume, graduated or block tiers, with discounts and a product minimum.",
                "Type a quantity to see the line price the entry gives.",
                "Save the entry; it is saved inactive.",
                "Choose Preview and activate to see which open deals and approvals it changes, then activate it. This step is done once an entry is active.",
              ]}
            />
            <ProductsPage />
          </div>
        );
      case "template":
        return <TemplatesPage onChanged={reload} />;
      case "branding":
        return <BrandingPage onChanged={reload} />;
      case "approvals":
        return <ApprovalsPage onChanged={reload} />;
      case "access":
        return <AccessPage onChanged={reload} />;
    }
  }

  const done = data?.steps.filter((s) => s.done).length ?? 0;
  return (
    <div className="space-y-4">
      <HubSpotReconnectBanner callbackUrl="/settings#quoting" />
      <Panel
        title={data && done === data.steps.length ? "Quoting is set up" : "Set up Quoting"}
        description={data ? `${done} of ${data.steps.length} steps are complete. Each step changes real settings and the status below is read from your saved data.` : "A short series of steps takes Quoting from enabled to ready for reps."}
      >
        {error && <ErrorBox>{error}</ErrorBox>}
        {!data && !error && <Loading what="setup status" />}
        {data?.steps.map((step) => (
          <div key={step.key} className="rounded-lg border border-border">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-start gap-3">
                {step.done ? <Check className="mt-0.5 h-4 w-4 text-success" aria-label="Done" /> : <Circle className="mt-0.5 h-4 w-4 text-foreground-muted" aria-label="Not done" />}
                <div>
                  <p className="text-sm font-medium text-foreground">{step.label}</p>
                  <p className="text-xs text-foreground-secondary">{step.detail}</p>
                </div>
              </div>
              <Button size="sm" variant={step.done ? "outline" : "default"} onClick={() => setOpen(open === step.key ? null : step.key)}>
                {open === step.key ? "Close" : step.done ? "Review" : "Do this step"}
              </Button>
            </div>
            {open === step.key && <div className="border-t border-border p-4">{body(step)}</div>}
          </div>
        ))}
      </Panel>
    </div>
  );
}
