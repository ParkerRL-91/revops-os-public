"use client";

import { BookOpen } from "lucide-react";

export interface PageGuideContent {
  what: string;
  when: string;
  example: string;
}

/** The collapsible "How this page works" note at the top of each Quoting settings page. */
export function PageGuide({ content, open = false, inGuide = false }: { content: PageGuideContent; open?: boolean; inGuide?: boolean }) {
  return (
    <details open={open} className="rounded-lg border border-border bg-surface-hover px-4 py-3 text-sm">
      <summary className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
        <BookOpen className="h-4 w-4" />
        How this page works
      </summary>
      <div className="mt-2 space-y-2 text-foreground-secondary">
        <p>{content.what}</p>
        <p>
          <span className="font-medium text-foreground">When to use it. </span>
          {content.when}
        </p>
        <p>
          <span className="font-medium text-foreground">Example. </span>
          {content.example}
        </p>
        {!inGuide && (
          <p>
            <a href="#quoting" className="text-accent underline-offset-2 hover:underline">
              Open the Quoting setup guide
            </a>{" "}
            to work through every Quoting setting in order.
          </p>
        )}
      </div>
    </details>
  );
}

/** The empty-state line that points a first-time admin at the guide. */
export function GuideLink({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-sm text-foreground-secondary">
      {children}{" "}
      <a href="#quoting" className="text-accent underline-offset-2 hover:underline">
        Open the Quoting setup guide
      </a>{" "}
      for a step-by-step walkthrough.
    </p>
  );
}

export const PAGE_GUIDES: Record<"sections" | "templates" | "variables" | "approvals" | "access" | "pricing", PageGuideContent> = {
  sections: {
    what: "Sections are the reusable terms blocks a quote is assembled from, such as an order form, a service-level agreement or regional terms. A section can carry an inclusion rule, which adds it to a quote automatically when the deal matches.",
    when: "Add a section for each block of contract text you reuse, and give it a rule when it only belongs on some deals.",
    example: "A data-processing addendum for EU customers with the rule Deal currency is EUR is added to every EUR quote and left off USD quotes, so a rep never has to remember it.",
  },
  templates: {
    what: "A template fixes the sections, the products table columns, the header fields and the document look a new quote starts from. The default template is preselected for reps.",
    when: "Create a template for each kind of quote you send, such as a new-business order form and a renewal order form.",
    example: "A Renewal template with the order form and SLA sections, and no implementation section, gives a renewal quote the right terms in one click.",
  },
  variables: {
    what: "Variables are named values that section bodies print with double braces, such as {{company_legal_name}} or {{payment_terms_days}}, so a change of address or terms is made once instead of in every section.",
    when: "Add a variable for any text that appears in more than one section or changes from time to time.",
    example: "Changing payment_terms_days from 30 to 45 changes the payment terms printed by every section that contains {{payment_terms_days}}.",
  },
  approvals: {
    what: "Approvals decide when a quote must be approved before it can be sent, and who approves it, in order. Only managers and admins can approve.",
    when: "Set a threshold when large or heavily discounted deals need a second pair of eyes, and add one step per approver in the order they sign off.",
    example: "A threshold of 100,000 with steps Finance then the deal owner's manager routes a 120,000 quote to Finance first; a 40,000 quote needs no approval.",
  },
  access: {
    what: "Access decides which deals and quotes each user can see and quote on: every deal (Open), only the quotes they created (Quote ownership), only deals they own in HubSpot (Deal ownership), or deals their teammates own as well (Teams).",
    when: "Choose Teams when reps should work on their teammates' deals but not the whole company's, and then create the teams below.",
    example: "In Teams mode, a rep in the EMEA team can quote on a deal owned by an EMEA teammate, and a rep in the US team cannot see that deal.",
  },
  pricing: {
    what: "Pricing rules set the price of the line items on a deal before a quote is built. Each rule says which line items it prices, how it prices them and, optionally, which deals it applies to. Rules run in priority order, lowest number first.",
    when: "Add a price rule for each product family, then discount and minimum rules with higher priority numbers so they adjust the price the earlier rules set.",
    example: "A per-unit rule at priority 100 prices 25 seats at $120 each, which is $3,000, and a 10% discount at priority 200 brings that line to $2,700.",
  },
};
