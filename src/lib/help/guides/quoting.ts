import type { Guide } from "../types";

export const quoting: Guide = {
  slug: "quoting",
  title: "Quoting: building, approving and exporting quotes",
  summary: "Set up sections, templates and pricing, build a quote for a deal, push its lines to HubSpot, get approval and export the PDF.",
  keywords: ["quote", "quoting", "builder", "template", "section", "pdf", "approval", "line items", "push", "price book", "pricing rules", "primary quote"],
  openLinks: [
    { label: "Open the quote board", href: "/quoting" },
    { label: "Build a quote", href: "/quoting/build" },
    { label: "Open Approvals", href: "/quoting/approvals" },
    { label: "Open Products and pricing", href: "/quoting/pricing" },
    { label: "Open the Quoting setup guide in Settings", href: "/settings#quoting" },
    { label: "Open Sections in Settings", href: "/settings#quoting-sections" },
    { label: "Open Templates in Settings", href: "/settings#quoting-templates" },
  ],
  pages: ["/quoting"],
  related: ["settings", "admin-and-users", "billing-and-revenue"],
  sections: [
    {
      id: "purpose",
      heading: "What the Quoting module does",
      blocks: [
        {
          type: "paragraph",
          text: "Quoting builds a customer quote document for a HubSpot deal from a library of sections and a template, prices the deal's line items, routes the quote for approval when your rules require it, exports a PDF and attaches it to the deal. The Quoting section of the left menu appears only when the module is on in [Modules settings](/settings#modules).",
        },
        {
          type: "paragraph",
          text: "The [quote board](/quoting) shows quotes in four columns: Draft, Awaiting approval, Approved and Exported. In Settings, the Pricing Rules and Price Book pages only appear when the pricing capability is on.",
        },
      ],
    },
    {
      id: "setup",
      heading: "Setting up Quoting once",
      blocks: [
        {
          type: "steps",
          items: [
            "Open the [Quoting setup guide](/settings#quoting) in Settings. Its steps are sections, a section rule, variables, a default template, a logo, a first pricing rule (when pricing is on), an approval chain and an access mode. Done status is read from saved data.",
            "Add the text of your quote in [Sections](/settings#quoting-sections). A section can carry an inclusion rule, which is a condition on deal or company properties, and a mandatory section is always included.",
            "Combine sections into a default quote layout in [Templates](/settings#quoting-templates).",
            "Add the logo in [Branding](/settings#quoting-branding) and the merge fields in [Variables](/settings#quoting-variables).",
            "Define who approves, and when approval is needed, in [Approvals](/settings#quoting-approvals). A quote needs approval when any trigger fires: always, a total above a threshold, a section override, a price override or a discount above a limit.",
            "Choose who can see deals and edit quotes in [Access](/settings#quoting-access). The modes are Open, Quote ownership, Deal ownership and Teams. Deal ownership and Teams need each user to be linked to a HubSpot owner.",
            "Admins add prices in [Price Book](/settings#quoting-products) and discounts and uplifts in [Pricing Rules](/settings#quoting-pricing), or use [Products and pricing](/quoting/pricing).",
          ],
        },
      ],
    },
    {
      id: "build",
      heading: "Building a quote for a deal",
      blocks: [
        {
          type: "steps",
          items: [
            "Choose Build a quote on the [quote board](/quoting), or open [Build a quote](/quoting/build), and search for the deal. The guided option walks through each decision in turn.",
            "Create the quote and mark it as the primary quote for the deal when it should be the one customers see. A deal has only one primary quote.",
            "On the line items step, stage the products, quantities and prices. Prices are calculated from the price book and the active pricing rules each time, so no price is stored on a staged line. You can add a multi-year uplift to a line.",
            "Choose Save and push to HubSpot to write the lines to the deal, or save without pushing. The push is checked after it is written. It is refused when someone changed the lines in HubSpot after you staged them, when an approval is pending, or when a product has no price in the deal currency.",
            "Continue to the quote document. The builder header links back to the line items step with Edit line items. In the document, choose a template, switch optional sections on or off, edit library text for this quote and add custom sections at any position.",
          ],
        },
        {
          type: "note",
          text: "The builder saves the draft before it submits, exports or previews, because the server builds approval content and the PDF from the saved quote.",
        },
      ],
    },
    {
      id: "approve-export",
      heading: "Getting approval and exporting the PDF",
      blocks: [
        {
          type: "steps",
          items: [
            "If a trigger applies, choose Submit for approval in the builder. A manager or admin who is the author may submit and approve their own quote, and the decision is flagged as self-approved.",
            "Approvers open [Approvals](/quoting/approvals), which is limited to managers and admins, review the deviations from the library first, and approve, or reject with a required reason.",
            "After approval, export the PDF from the builder. The export re-reads the deal from HubSpot, renders the PDF, stores it, attaches it to the deal in the /quotes folder in HubSpot Files and writes a note on the deal.",
            "Export the same content again to get the existing version back. Changing the content after approval blocks the export until the quote is approved again.",
          ],
        },
        {
          type: "list",
          items: [
            "Export versions are listed in the builder. A newer successful export supersedes older ones.",
            "Stored PDF bytes are removed after 90 days, but the record of the export is kept.",
            "If the upload to HubSpot fails after the PDF was made, the PDF is kept and the attach can be retried without rendering it again.",
          ],
        },
      ],
    },
  ],
};
