import type { OAuthUserConfig } from "next-auth/providers";

export interface HubSpotProfile {
  hub_id: string;
  user: string;
  user_id: string;
  hub_domain: string;
  app_id: number;
  token_type: string;
  scopes: string[];
}

export default function HubSpotProvider(
  config: OAuthUserConfig<HubSpotProfile>
) {
  return {
    id: "hubspot",
    name: "HubSpot",
    type: "oauth" as const,
    authorization: {
      url: "https://app.hubspot.com/oauth/authorize",
      params: {
        scope: "oauth",
        optional_scope: [
          "crm.extensions_calling_transcripts.read",
          "crm.lists.read",
          "crm.objects.appointments.read",
          "crm.objects.carts.read",
          "crm.objects.commercepayments.read",
          "crm.objects.companies.read",
          "crm.objects.contacts.read",
          "crm.objects.courses.read",
          "crm.objects.custom.read",
          "crm.objects.deals.read",
          "crm.objects.deals.write",
          "crm.objects.feedback_submissions.read",
          "crm.objects.forecasts.read",
          "crm.objects.goals.read",
          "crm.objects.invoices.read",
          "crm.objects.leads.read",
          "crm.objects.line_items.read",
          "crm.objects.line_items.write",
          "crm.objects.listings.read",
          "crm.objects.marketing_events.read",
          "crm.objects.orders.read",
          "crm.objects.owners.read",
          "crm.objects.partner-clients.read",
          "crm.objects.partner-services.read",
          "crm.objects.products.read",
          "crm.objects.projects.read",
          "crm.objects.quotes.read",
          "crm.objects.quotes.write",
          "crm.objects.services.read",
          "crm.objects.subscriptions.read",
          "crm.objects.users.read",
          "crm.pipelines.orders.read",
          "crm.schemas.appointments.read",
          "crm.schemas.carts.read",
          "crm.schemas.commercepayments.read",
          "crm.schemas.companies.read",
          "crm.schemas.contacts.read",
          "crm.schemas.courses.read",
          "crm.schemas.custom.read",
          "crm.schemas.deals.read",
          "crm.schemas.forecasts.read",
          "crm.schemas.invoices.read",
          "crm.schemas.line_items.read",
          "crm.schemas.listings.read",
          "crm.schemas.orders.read",
          "crm.schemas.projects.read",
          "crm.schemas.quotes.read",
          "crm.schemas.quotes.write",
          "crm.schemas.services.read",
          "crm.schemas.subscriptions.read",
          // Product writes from Quoting settings; HubSpot names the products write scope e-commerce.
          "e-commerce",
          "files",
          "marketing.campaigns.read",
          "marketing.campaigns.revenue.read",
          "marketing.campaigns.write",
        ].join(" "),
      },
    },
    token: {
      url: "https://api.hubapi.com/oauth/v1/token",
    },
    client: {
      token_endpoint_auth_method: "client_secret_post" as const,
    },
    userinfo: {
      // url is required by @auth/core assertConfig even when request() is provided
      url: "https://api.hubapi.com/oauth/v1/access-tokens",
      async request({ tokens }: { tokens: { access_token?: string } }) {
        // Fetch token info to get user identity
        const tokenInfo = await fetch(
          `https://api.hubapi.com/oauth/v1/access-tokens/${tokens.access_token}`
        );
        const profile: HubSpotProfile = await tokenInfo.json();
        return profile;
      },
    },
    profile(profile: HubSpotProfile) {
      return {
        id: profile.user_id?.toString() ?? profile.hub_id,
        email: profile.user,
        name: profile.user,
        hubId: profile.hub_id,
        hubDomain: profile.hub_domain,
      };
    },
    ...config,
  };
}
