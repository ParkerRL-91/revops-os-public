# `validatePricingRule()` — validation spec table

This table documents the behavior of `validatePricingRule(doc)` in `pricing.ts`. It
returns `{ valid: boolean, errors: string[] }`. Every error string names the failing
field. The
matching tests live in `pricing.test.ts` and assert exactly these messages.

Conventions:

- `when` is `null` (always applies) or a section-rule node; node validation delegates
  to `validate()` in `evaluate.ts`, and its `rule…` error paths are re-rooted to `when…`.
- **Money** = a currency-keyed object, e.g. `{ "USD": 95.0, "GBP": 78.0 }`. Keys are
  3-letter ISO codes (uppercase); values are finite numbers. Prices (`flatPrice`,
  `unitPrice`) allow `>= 0`; `discount.amount` and `minimum.amount` require `> 0`.
  `discount.percent` is currency-neutral (a plain number, 0–100).
- Error matching in tests is by substring/regex on the message, not exact equality,
  except where a full message is given.

## Valid cases (expect `{ valid: true, errors: [] }`)

| # | Document (abbreviated) |
|---|---|
| V1 | `flat`: `{ schemaVersion:1, when:null, appliesTo:{all:true}, action:{ type:"flat", flatPrice:{ USD:20000, GBP:16000 } } }` |
| V2 | `perUnit`: `{ …, appliesTo:{skuPrefix:"Seat-"}, action:{ type:"perUnit", unitPrice:{ USD:120, GBP:95 } } }` |
| V3 | `tiered/graduated`: 3 tiers `upTo` 100 / 500 / null, each with a `unitPrice` Money |
| V4 | `tiered/volume`: 2 tiers `upTo` 50 / null, each with a `unitPrice` Money |
| V5 | `tiered/block`: single tier `{ upTo:null, flatPrice:{ USD:4500, GBP:3600 }, blockSize:250 }` |
| V6 | `discount` percent: `{ action:{ type:"discount", percent:15 } }` |
| V7 | `discount` amount: `{ action:{ type:"discount", amount:{ USD:2500, GBP:2000 } } }` |
| V8 | `minimum`: `{ action:{ type:"minimum", amount:{ USD:12000, GBP:9600 }, scope:"total" } }` |
| V9 | `when` is a real node: `{ when:{ op:"SKU_PREFIX", prefix:"Seat-" }, appliesTo:{all:true}, action:{ type:"discount", percent:10 } }` |
| V10 | Price of exactly `0` is allowed: `action:{ type:"flat", flatPrice:{ USD:0 } }` |
| V11 | Single-currency Money is allowed: `action:{ type:"perUnit", unitPrice:{ USD:120 } }` |
| V12 | Accepts a JSON string of a valid document |

## Invalid cases (expect `valid: false` and an error matching the pattern)

| # | Malformed document | Error matches |
|---|---|---|
| E1 | missing `schemaVersion` | `requires a "schemaVersion"` |
| E2 | `schemaVersion: 2` | `unsupported schemaVersion 2` |
| E3 | `when` omitted (key absent) | `requires a "when"` |
| E4 | `when: { op:"AND", children:[…] }` (bad node op) | `when: unknown op "AND"` |
| E5 | `when: { op:"ALL", children:[] }` | `when: ALL requires non-empty` |
| E6 | `appliesTo` omitted | `requires an "appliesTo"` |
| E7 | `appliesTo: {}` (no selector) | `appliesTo: requires exactly one of` |
| E8 | `appliesTo: { all:true, skus:["X"] }` (two selectors) | `appliesTo: requires exactly one of` |
| E9 | `appliesTo: { all:false }` | `appliesTo.all: must be true` |
| E10 | `appliesTo: { skus:[] }` | `appliesTo.skus: must be a non-empty array` |
| E11 | `appliesTo: { skuPrefix:"" }` | `appliesTo.skuPrefix: must be a non-empty string` |
| E12 | `appliesTo: { productIds:[] }` | `appliesTo.productIds: must be a non-empty array` |
| E13 | `action` omitted | `requires an "action"` |
| E14 | `action: { type:"surcharge" }` (unknown type) | `action.type: unknown type "surcharge"` |
| E15 | `action: {}` (no type) | `action: missing required field "type"` |
| E16 | `flat` with no `flatPrice` | `action.flatPrice: must be a currency-keyed object` |
| E17 | `flat` with scalar `flatPrice: 20000` | `action.flatPrice: must be a currency-keyed object` |
| E18 | `flat` with `flatPrice: {}` (empty Money) | `action.flatPrice: requires at least one currency entry` |
| E19 | `flat` with `flatPrice: { usd:100 }` (lowercase code) | `"usd" is not a 3-letter ISO currency code` |
| E20 | `flat` with `flatPrice: { USD:"free" }` (non-numeric) | `action.flatPrice.USD: must be a finite number` |
| E21 | `flat` with `flatPrice: { USD:-5 }` (negative price) | `action.flatPrice.USD: must be 0 or greater` |
| E22 | `perUnit` with no `unitPrice` | `action.unitPrice: must be a currency-keyed object` |
| E23 | `tiered` with `mode:"bogus"` | `action.mode: tiered requires mode graduated, volume, or block` |
| E24 | `tiered` with `tiers:[]` | `action.tiers: must be a non-empty array` |
| E25 | `tiered/graduated` tier missing `unitPrice` | `action.tiers[0].unitPrice: must be a currency-keyed object` |
| E26 | `tiered` non-last tier `upTo:null` | `action.tiers[0].upTo: must be a finite number (only the last tier may be null)` |
| E27 | `tiered` last tier `upTo:500` (not null) | `action.tiers[1].upTo: last tier must be null` |
| E28 | `tiered` `upTo` not strictly increasing (100 then 100) | `action.tiers[1].upTo: must be strictly greater than the previous tier` |
| E29 | `tiered/block` tier missing `blockSize` | `action.tiers[0].blockSize: block pricing requires a positive blockSize` |
| E30 | `tiered/block` tier `blockSize:0` | `action.tiers[0].blockSize: block pricing requires a positive blockSize` |
| E31 | `tiered/block` tier missing `flatPrice` | `action.tiers[0].flatPrice: must be a currency-keyed object` |
| E32 | `discount` with neither `percent` nor `amount` | `discount requires exactly one of "percent" or "amount"` |
| E33 | `discount` with both `percent` and `amount` | `discount requires exactly one of "percent" or "amount"` |
| E34 | `discount` with `percent:150` | `action.percent: must be a number between 0 and 100` |
| E35 | `discount` with `amount:{ USD:0 }` (not > 0) | `action.amount.USD: must be greater than 0` |
| E36 | `minimum` with no `scope` | `action.scope: minimum requires scope "line" or "total"` |
| E37 | `minimum` with `scope:"deal"` | `action.scope: minimum requires scope "line" or "total"` |
| E38 | `minimum` with `amount:{ USD:0 }` | `action.amount.USD: must be greater than 0` |
| E39 | unparseable JSON string `'{"schemaVersion":'` | `unparseable JSON` |
| E40 | non-object (e.g. `42`) | `pricingRule: must be an object` |

Multiple independent problems accumulate: a document that is both missing `appliesTo`
and has an unknown `action.type` returns both errors. Validation never short-circuits at
the document level after the first field.
