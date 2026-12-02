import type { Guide } from "../types";

export const adminAndUsers: Guide = {
  slug: "admin-and-users",
  title: "Admin: users, roles, page access and the audit log",
  summary: "Assign roles, limit which pages each role sees, protect sensitive fields, issue API keys and review the audit trail.",
  keywords: ["admin", "roles", "viewer", "manager", "user type", "role views", "field visibility", "api key", "audit log", "rbac", "permissions"],
  openLinks: [
    { label: "Open Security in Settings", href: "/settings#security" },
    { label: "Open Role Views in Settings", href: "/settings#role-views" },
    { label: "Open Modules in Settings", href: "/settings#modules" },
    { label: "Open the Audit Log", href: "/audit" },
  ],
  pages: ["/audit"],
  related: ["settings", "getting-started", "quoting"],
  sections: [
    {
      id: "roles",
      heading: "Assigning roles",
      blocks: [
        {
          type: "paragraph",
          text: "RevOps OS has three roles: admin, manager and viewer. New teammates start as viewers, which is the most restrictive role. Only an admin can change a role, and the system will not demote the organization's last remaining admin. Every role change is written to the audit log with the before and after values.",
        },
        {
          type: "steps",
          items: [
            "Open [Security](/settings#security) in Settings and find the team member list.",
            "Choose the role for each person. Non-admins see the roles as plain text.",
            "Set the user type if your organization uses user types to shape the left menu for a job such as sales rep, sales manager, RevOps, finance or executive.",
          ],
        },
      ],
    },
    {
      id: "page-access",
      heading: "Limiting which pages a role can open",
      blocks: [
        {
          type: "paragraph",
          text: "[Role Views](/settings#role-views) controls which pages each role sees in the left menu and can open. Admins are never restricted. By default the viewer role does not see Settings, Audit Log, Automation, Recipes or Data Quality. A page a role cannot open redirects to the home page with a notice. A page that belongs to a module that is switched off in [Modules](/settings#modules) redirects with a different notice.",
        },
        {
          type: "note",
          text: "Page restrictions are applied when a page loads. A link followed inside an open page does not trigger the check on its own, so the pages and their data routes also enforce access themselves.",
        },
      ],
    },
    {
      id: "fields-keys",
      heading: "Restricting fields and issuing API keys",
      blocks: [
        {
          type: "list",
          items: [
            "Field Visibility in [Security](/settings#security) restricts specific CRM fields, such as discount, margin or commission, to managers and admins. It applies to routes that return raw record properties. Routes that return computed totals, such as pipeline and forecast, are not affected, so a restricted field can still contribute to a total that a viewer sees.",
            "API Keys in [Security](/settings#security) create read-only keys for external tools. Create one key for each integration rather than sharing one.",
          ],
        },
      ],
    },
    {
      id: "audit",
      heading: "Using the audit log",
      blocks: [
        {
          type: "paragraph",
          text: "The [Audit Log](/audit) lists consequential actions, including settings changes with before and after values, role changes and API key activity. Entries show the person, the action, the record and the time, and the list is paged. Use it when a number changed and you need to know who changed a setting. Every settings write goes through one shared path, so the trail does not depend on each route remembering to log.",
        },
        {
          type: "paragraph",
          text: "Each organization's data is separated in the application layer. Database-level row security is not in place yet, which matters for self-hosted installations.",
        },
      ],
    },
  ],
};
