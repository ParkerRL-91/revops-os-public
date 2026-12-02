// @vitest-environment node
/**
 * The adapter against recorded-shape payloads. No live calls.
 *
 * The tests that matter are the ones about Apollo's two quiet traps: the organizations/accounts
 * bucket split, where the wrong id field silently matches nothing downstream, and the fact that
 * a search result's email is a placeholder string rather than an address.
 */
import { describe, expect, it, vi } from "vitest";
import { capabilityGaps } from "../types";
import { ApolloClient } from "./client";
import {
  APOLLO_CAPABILITIES,
  ApolloAdapter,
  apolloCapabilitiesAreHonest,
  readCompanyBuckets,
  toApolloCompanyQuery,
  toApolloPeopleQuery,
  toProviderPerson,
} from "./adapter";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function setup(steps: Response[]) {
  const queue = [...steps];
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    const next = queue.shift();
    if (!next) throw new Error("unexpected fetch");
    return next;
  });
  const client = new ApolloClient("key", { fetchImpl, sleep: async () => {}, random: () => 0 });
  const adapter = new ApolloAdapter("key", { client });
  const call = (i: number) => {
    const [input, init] = fetchImpl.mock.calls[i];
    return { url: new URL(String(input)), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> };
  };
  return { adapter, fetchImpl, call };
}

describe("what the adapter says it can do", () => {
  it("matches the methods it actually implements", () => {
    expect(apolloCapabilitiesAreHonest()).toBe(true);
  });

  it("declares no signals, because it implements none yet", () => {
    expect(APOLLO_CAPABILITIES.signals).toEqual([]);
    const gaps = capabilityGaps(APOLLO_CAPABILITIES, { signals: ["job_posting"] });
    expect(gaps).toHaveLength(1);
    expect(gaps[0].severity).toBe("hard");
  });

  it("can still filter on a company's job postings, which is not the same thing as a signal", () => {
    expect(capabilityGaps(APOLLO_CAPABILITIES, { filters: ["jobPostingTitle"], people: true, revealEmail: true })).toEqual([]);
  });
});

describe("the two buckets", () => {
  const body = {
    organizations: [{ id: "org-1", name: "Stark Industries", primary_domain: "starkindustries.example" }],
    accounts: [{ id: "acct-9", organization_id: "org-2", name: "Acme Corp", domain: "acme.example" }],
  };

  it("takes the organization id from the right field in each, which nothing downstream can fix", () => {
    const [netNew, saved] = readCompanyBuckets(body);
    expect(netNew).toMatchObject({ providerId: "org-1", alreadySavedWithProvider: false });
    // acct-9 would be accepted by every Apollo filter and match nothing at all.
    expect(saved).toMatchObject({ providerId: "org-2", alreadySavedWithProvider: true });
  });

  it("reads the domain from whichever field that bucket uses", () => {
    const [netNew, saved] = readCompanyBuckets(body);
    expect(netNew.domain).toBe("starkindustries.example");
    expect(saved.domain).toBe("acme.example");
  });

  it("keeps the raw row, so a mapping gap can be diagnosed without re-running the search", () => {
    expect(readCompanyBuckets(body)[0].raw).toEqual(body.organizations[0]);
  });
});

describe("searching for companies", () => {
  it("maps Apollo's country names to ISO codes, and an unknown name to null", async () => {
    const { adapter } = setup([
      json({ organizations: [
        { id: "1", name: "Acme", primary_domain: "acme.example", country: "United States" },
        { id: "2", name: "Initrode", primary_domain: "initrode.co.uk", country: "United Kingdom" },
        { id: "3", name: "X", primary_domain: "x.example", country: "Atlantis" },
      ], pagination: { total_entries: 3, page: 1, total_pages: 1 } }),
    ]);
    const page = await adapter.searchCompanies({});
    expect(page.items.map((c) => c.countryCode)).toEqual(["us", "gb", null]);
  });

  it("turns HubSpot industry codes into Apollo's industry names, which is what Apollo tags", async () => {
    const { adapter, call } = setup([json({ organizations: [], pagination: { total_entries: 0, page: 1, total_pages: 0 } })]);
    await adapter.searchCompanies({ industries: ["MARKETING_AND_ADVERTISING", "FINANCIAL_SERVICES", "fintech"] });
    const body = call(0).body as { q_organization_keyword_tags: string[] };
    expect(body.q_organization_keyword_tags).toEqual(["marketing & advertising", "financial services", "fintech"]);
  });

  it("uses Organization Search and reports 1 credit for a page with results", async () => {
    const { adapter, call } = setup([
      json({ organizations: [{ id: "1", name: "A", primary_domain: "a.com" }], pagination: { total_entries: 42, page: 1, total_pages: 3 } }),
    ]);
    const page = await adapter.searchCompanies({ countries: ["United Kingdom"] }, { perPage: 25 });
    expect(call(0).url.pathname).toBe("/api/v1/mixed_companies/search");
    expect(page.cost.quantity).toBe(1);
    expect(page.totalEstimate).toBe(42);
    expect(page.nextCursor).toBe("2");
  });

  it("reports no cost for a page that matched nothing, as Apollo does not bill it", async () => {
    const { adapter } = setup([json({ organizations: [], pagination: { total_entries: 0, page: 1, total_pages: 0 } })]);
    expect((await adapter.searchCompanies({})).cost.quantity).toBe(0);
  });

  it("stops paginating at the last page rather than looping forever", async () => {
    const { adapter } = setup([json({ organizations: [], pagination: { total_entries: 10, page: 3, total_pages: 3 } })]);
    expect((await adapter.searchCompanies({}, { cursor: "3" })).nextCursor).toBeNull();
  });

  it("treats a short page as the end when Apollo sends no pagination block", async () => {
    const { adapter } = setup([json({ organizations: [{ id: "1", name: "A" }] })]);
    expect((await adapter.searchCompanies({}, { perPage: 10 })).nextCursor).toBeNull();
  });

  it("clamps a page size above Apollo's own ceiling instead of being silently truncated", async () => {
    const { adapter, call } = setup([json({ organizations: [] })]);
    await adapter.searchCompanies({}, { perPage: 5_000 });
    expect(call(0).body.per_page).toBe(100);
  });
});

describe("translating a query", () => {
  it("drops filters the play left empty, so Apollo is not sent a meaningless constraint", () => {
    expect(toApolloCompanyQuery({ countries: [], industries: ["fintech"], revenueMin: undefined })).toEqual({
      q_organization_keyword_tags: ["fintech"],
    });
  });

  it("sends a one-sided range as one side, not as a range with a missing end", () => {
    expect(toApolloCompanyQuery({ revenueMin: 1_000_000 })).toEqual({ revenue_range: { min: 1_000_000 } });
  });

  it("turns off Apollo's title expansion unless the play asked for it", () => {
    expect(toApolloPeopleQuery({ titles: ["account executive"] }).include_similar_titles).toBe(false);
    expect(toApolloPeopleQuery({ titles: ["x"], includeSimilarTitles: true }).include_similar_titles).toBe(true);
  });
});

describe("people", () => {
  it("never reports a locked placeholder as an email address", () => {
    const person = toProviderPerson({ id: "p1", first_name: "A", last_name: "B", email: "email_not_unlocked@domain.com" });
    expect(person.email).toBeNull();
    expect(person.emailStatus).toBe("not_revealed");
  });

  it("marks a revealed address by how well Apollo stands behind it", () => {
    expect(toProviderPerson({ email: "a@b.example", email_status: "verified" }).emailStatus).toBe("verified");
    expect(toProviderPerson({ email: "a@b.example", email_status: "likely to engage" }).emailStatus).toBe("guessed");
    expect(toProviderPerson({}).emailStatus).toBe("not_revealed");
  });

  it("costs nothing to search for people, because no address comes back", async () => {
    const { adapter, call } = setup([json({ people: [{ id: "p1", name: "A B", title: "Lead" }] })]);
    const page = await adapter.searchPeople({ titles: ["Lead"] });
    expect(call(0).url.pathname).toBe("/api/v1/mixed_people/search");
    expect(page.cost.quantity).toBe(0);
    expect(page.items[0].email).toBeNull();
  });
});

describe("enrichment, the part that spends money", () => {
  it("charges for what came back, not for what was asked for", async () => {
    // Three domains in, two matched: Apollo does not bill for the miss.
    const { adapter } = setup([
      json({ organizations: [{ id: "1", name: "A", primary_domain: "a.com" }, { id: "2", name: "B", primary_domain: "b.com" }], credit_usage: { credits_left: 99_000 } }),
    ]);
    const page = await adapter.enrichCompanies([{ domain: "a.com" }, { domain: "b.com" }, { domain: "nowhere.test" }]);
    expect(page.cost).toMatchObject({ unit: "credit", quantity: 2, balanceReported: 99_000 });
  });

  it("never sends more than one batch's worth in a single call", async () => {
    const { adapter, call } = setup([json({ organizations: [] })]);
    await adapter.enrichCompanies(Array.from({ length: 25 }, (_, i) => ({ domain: `c${i}.com` })));
    expect((call(0).body.domains as string[]).length).toBe(10);
  });

  it("does not call Apollo at all when nothing usable was passed", async () => {
    const { adapter, fetchImpl } = setup([]);
    const page = await adapter.enrichCompanies([{ domain: null }, { name: "no domain here" }]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(page.cost.quantity).toBe(0);
  });

  it("does not ask for a phone number unless told to, and says so explicitly either way", async () => {
    const { adapter, call } = setup([json({ matches: [] }), json({ matches: [] })]);
    await adapter.enrichPeople([{ providerId: "p1" }]);
    expect(call(0).body.reveal_phone_number).toBe(false);
    await adapter.enrichPeople([{ providerId: "p1" }], { revealPhone: true });
    expect(call(1).body.reveal_phone_number).toBe(true);
  });

  it("counts only the people Apollo actually matched", async () => {
    const { adapter } = setup([json({ matches: [{ id: "p1", email: "a@b.example" }, null], request_id: "req-7" })]);
    const page = await adapter.enrichPeople([{ email: "a@b.example" }, { email: "ghost@nowhere.test" }]);
    expect(page.cost).toMatchObject({ quantity: 1, requestId: "req-7" });
  });
});

describe("verifying the key", () => {
  it("costs nothing and returns what the account may do", async () => {
    const { adapter, call } = setup([json({ is_logged_in: true })]);
    const result = await adapter.verify();
    expect(call(0).url.pathname).toBe("/api/v1/auth/health");
    expect(result).toEqual({ ok: true, capabilities: APOLLO_CAPABILITIES });
  });

  it("reports a rejected key as a reason rather than throwing at the caller", async () => {
    const { adapter } = setup([json({ error: "invalid api key" }, 401)]);
    const result = await adapter.verify();
    expect(result.ok).toBe(false);
    expect(result).toHaveProperty("reason");
  });
});
