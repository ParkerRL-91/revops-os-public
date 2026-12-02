"""Generate sample CRM data as SQL for local development.

Usage: SEED_ORG_ID=<your org uuid> SEED_OUT=seed.sql python3 scripts/dev-seed/seed-sample-data.py
Then run: psql "$DATABASE_URL" -f seed.sql
"""
import os
import json
import random
from datetime import date, timedelta

random.seed(42)
ORG = os.environ.get("SEED_ORG_ID", "00000000-0000-0000-0000-000000000000")
TODAY = date(2026, 7, 1)

def esc(s):
    return s.replace("'", "''")

lines = []

def insert_crm(object_type, hubspot_id, props, assoc=None):
    props_json = esc(json.dumps(props))
    assoc_json = esc(json.dumps(assoc or {}))
    lines.append(
        f"INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties, associations) "
        f"VALUES ('{ORG}', '{object_type}', '{hubspot_id}', '{props_json}'::jsonb, '{assoc_json}'::jsonb) "
        f"ON CONFLICT (org_id, object_type, hubspot_id) DO UPDATE SET properties = EXCLUDED.properties, associations = EXCLUDED.associations;"
    )

companies = [
    ("2001", "TechFlow Inc", "US", "Technology", "techflow.example"),
    ("2002", "Global Dynamics", "ROW", "Manufacturing", "globaldynamics.example"),
    ("2003", "Northwind Retail", "US", "Retail", "northwindretail.example"),
    ("2004", "Sable Analytics", "ROW", "Technology", "sableanalytics.example"),
    ("2005", "Meridian Group", "US", "Financial Services", "meridiangroup.example"),
    ("2006", "Atlas Ventures", "ROW", "Technology", "atlasventures.example"),
    ("2007", "Brightline Logistics", "US", "Logistics", "brightlinelogistics.example"),
    ("2008", "Fenwick Partners", "ROW", "Professional Services", "fenwickpartners.example"),
]

for cid, name, market, industry, domain in companies:
    insert_crm("companies", cid, {
        "name": name,
        "domain": domain,
        "industry": industry,
        "market": market,
    })

owners = ["101", "102", "103"]

# deal_id -> (company_id, market)
company_by_deal = {}

deal_id_counter = 3000
deals = []

def add_deal(company_idx, amount, arr, close_date, stage, is_closed, is_won, probability, owner, deal_type="newbusiness", term_months=None):
    global deal_id_counter
    deal_id_counter += 1
    did = str(deal_id_counter)
    cid, cname, market = companies[company_idx][0], companies[company_idx][1], companies[company_idx][2]
    props = {
        "dealname": f"{cname} - {'Renewal' if deal_type == 'renewal' else 'New Business'} {close_date}",
        "amount": str(amount),
        "hs_arr": str(arr),
        "hs_mrr": str(round(arr / 12, 2)),
        "closedate": close_date,
        "createdate": (date.fromisoformat(close_date) - timedelta(days=random.randint(45, 150))).isoformat(),
        "dealstage": stage,
        "pipeline": "default",
        "hs_deal_stage_probability": str(probability),
        "hs_deal_type": deal_type,
        "hubspot_owner_id": owner,
        "hs_is_closed_won": "true" if is_won else "false",
        "hs_is_closed": "true" if is_closed else "false",
        "hs_company_id": cid,
        "associatedcompanyid": cid,
        "market": market,
    }
    if term_months:
        props["hs_term_in_months"] = str(term_months)
    insert_crm("deals", did, props, assoc={"companies": [cid]})
    deals.append((did, company_idx, amount, arr, close_date, stage, is_closed, is_won))
    return did

# --- Closed-won deals across the last 18 months (2025-01 through 2026-06) ---
closed_won_specs = [
    (0, 90000, 90000, "2025-01-20", 12), (1, 45000, 45000, "2025-02-14", 12),
    (2, 120000, 120000, "2025-02-28", 24), (3, 32000, 32000, "2025-03-15", 12),
    (4, 180000, 180000, "2025-03-30", 36), (5, 28000, 28000, "2025-04-10", 12),
    (0, 55000, 55000, "2025-05-22", 12), (6, 65000, 65000, "2025-06-18", 12),
    (1, 40000, 40000, "2025-07-25", 12), (7, 95000, 95000, "2025-08-14", 24),
    (2, 150000, 150000, "2025-09-30", 12), (3, 38000, 38000, "2025-10-12", 12),
    (4, 210000, 210000, "2025-11-20", 36), (5, 33000, 33000, "2025-12-15", 12),
    (0, 72000, 72000, "2026-01-22", 12), (6, 88000, 88000, "2026-02-18", 12),
    (1, 51000, 51000, "2026-03-25", 12), (7, 110000, 110000, "2026-04-14", 24),
    (2, 165000, 165000, "2026-05-30", 12), (3, 41000, 41000, "2026-06-12", 12),
]
for i, (cidx, amt, arr, cdate, term) in enumerate(closed_won_specs):
    owner = owners[i % 3]
    add_deal(cidx, amt, arr, cdate, "closedwon", True, True, 1.0, owner, "newbusiness" if i % 4 else "renewal", term)

# --- Open pipeline deals (future close dates) ---
open_specs = [
    (0, 60000, "2026-08-15", "appointmentscheduled", 0.2),
    (5, 42000, "2026-08-28", "qualifiedtobuy", 0.4),
    (6, 95000, "2026-09-10", "presentationscheduled", 0.6),
    (1, 38000, "2026-09-22", "decisionmakerboughtin", 0.8),
    (7, 130000, "2026-10-05", "qualifiedtobuy", 0.4),
    (4, 200000, "2026-10-20", "presentationscheduled", 0.6),
    (2, 175000, "2026-11-15", "decisionmakerboughtin", 0.8),
    (3, 29000, "2026-11-28", "appointmentscheduled", 0.2),
]
for i, (cidx, amt, cdate, stage, prob) in enumerate(open_specs):
    owner = owners[i % 3]
    add_deal(cidx, amt, amt, cdate, stage, False, False, prob, owner)

# --- Closed-lost deals ---
lost_specs = [
    (5, 25000, "2026-01-15"), (6, 48000, "2026-03-22"), (1, 33000, "2026-05-10"),
]
for i, (cidx, amt, cdate) in enumerate(lost_specs):
    owner = owners[i % 3]
    add_deal(cidx, amt, 0, cdate, "closedlost", True, False, 0.0, owner)

# --- Line items for a subset of closed-won deals (software vs service split) ---
line_item_id = 4000
for i, (did, cidx, amt, arr, cdate, stage, is_closed, is_won) in enumerate(deals):
    if not is_won:
        continue
    if i % 2 == 0:
        line_item_id += 1
        insert_crm("line_items", str(line_item_id), {
            "name": "Platform License (Annual)",
            "hs_product_type": "software",
            "hs_recurring_billing_period": "P12M",
            "amount": str(round(amt * 0.8, 2)),
            "price": str(round(amt * 0.8, 2)),
            "quantity": "1",
        }, assoc={"deals": [did]})
        line_item_id += 1
        insert_crm("line_items", str(line_item_id), {
            "name": "Implementation Services",
            "hs_product_type": "service",
            "hs_recurring_billing_period": "",
            "amount": str(round(amt * 0.2, 2)),
            "price": str(round(amt * 0.2, 2)),
            "quantity": "1",
        }, assoc={"deals": [did]})
    else:
        line_item_id += 1
        insert_crm("line_items", str(line_item_id), {
            "name": "Platform License (Annual)",
            "hs_product_type": "software",
            "hs_recurring_billing_period": "P12M",
            "amount": str(amt),
            "price": str(amt),
            "quantity": "1",
        }, assoc={"deals": [did]})

# --- Field mapping: market_segment -> market property ---
lines.append(
    f"INSERT INTO forecast_field_mappings (org_id, model_field, crm_object_type, crm_property_name, is_required) "
    f"VALUES ('{ORG}', 'market_segment', 'deals', 'market', false) "
    f"ON CONFLICT (org_id, model_field) DO UPDATE SET crm_property_name = EXCLUDED.crm_property_name;"
)

with open(os.environ.get("SEED_OUT", "seed.sql"), "w") as f:
    f.write("\n".join(lines))

print(f"Generated {len(lines)} statements, {len(deals)} deals")
