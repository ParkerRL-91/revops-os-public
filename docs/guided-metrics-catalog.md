# Guided metrics catalog

Generated from `src/lib/guided-metrics/catalog/` by `scripts/write-guided-metrics-catalog.ts`; `narrowing.test.ts` fails when this file is stale.

**64 metric templates, 200 report types** (a report type is one template with one breakdown; time windows and definitions are parameters).

## Report types by area

| Area | Report types |
|------|--------------|
| Pipeline and sales performance | 59 |
| Revenue and retention | 66 |
| Marketing and activity | 48 |
| Forecast and data quality | 27 |

## Report types by goal

A report type counts under every goal its template is tagged with.

| Goal | Report types |
|------|--------------|
| Are we going to hit our number? | 49 |
| Where are deals getting stuck? | 41 |
| Which reps need help? | 91 |
| Is revenue growing or shrinking? | 60 |
| Are customers renewing? | 35 |
| Is marketing creating pipeline? | 54 |
| Can I trust my CRM data? | 32 |

## Pipeline and sales performance

| Id | Metric | Object | Breakdowns | Window | Questions | Needs |
|----|--------|--------|------------|--------|-----------|-------|
| open_pipeline | Open pipeline | deals | overall, rep, stage, pipeline, forecast category, segment | future | - | deals.amount, deals.hs_is_closed |
| weighted_pipeline | Weighted pipeline | deals | overall, rep, stage | future | - | deals.hs_projected_amount_in_home_currency |
| pipeline_coverage | Pipeline coverage | deals | overall | period | target | deals.amount, deals.closedate |
| progress_to_target | Progress to target | deals | overall | period | target | deals.amount, deals.closedate |
| new_pipeline_created | New pipeline created | deals | overall, rep, source, campaign, month | past | - | deals.amount, deals.createdate |
| win_rate | Win rate | deals | overall, rep, pipeline, source, deal type, segment, month | past | - | deals.hs_is_closed, deals.hs_is_closed_won, deals.closedate |
| win_rate_value | Win rate by value | deals | overall, rep, quarter | past | - | deals.amount, deals.hs_is_closed, deals.hs_is_closed_won |
| deals_lost | Deals lost | deals | overall, rep, loss reason, month | past | - | deals.hs_is_closed, deals.hs_is_closed_won |
| avg_deal_size | Average deal size | deals | overall, rep, deal type, segment, quarter | past | - | deals.amount, deals.hs_is_closed_won |
| median_deal_size | Median deal size | deals | overall, quarter | past | - | deals.amount, deals.hs_is_closed_won |
| sales_cycle | Sales cycle length | deals | overall, rep, deal type, quarter | past | - | deals.days_to_close, deals.hs_is_closed_won |
| median_sales_cycle | Median sales cycle | deals | overall | past | - | deals.days_to_close, deals.hs_is_closed_won |
| stage_conversion | Stage-to-stage conversion | deals | overall, rep | past | - | deals.dealstage, deals.createdate |
| sales_velocity | Sales velocity | deals | overall, rep | none | - | deals.amount, deals.days_to_close, deals.hs_is_closed_won |
| overdue_close_dates | Deals past their close date | deals | overall, rep, stage | none | - | deals.closedate, deals.hs_is_closed |
| closing_this_period | Deals closing in the period | deals | overall, rep, stage, forecast category | future | - | deals.amount, deals.closedate |
| created_to_won | Created pipeline that was won | deals | overall, rep, source | past | - | deals.amount, deals.createdate, deals.hs_is_closed_won |
| stuck_in_stage | Deals stuck in a stage | deals | overall, rep, stage | none | staleDays | deals.hs_v2_date_entered_current_stage |

## Revenue and retention

| Id | Metric | Object | Breakdowns | Window | Questions | Needs |
|----|--------|--------|------------|--------|-----------|-------|
| bookings | Bookings (won deal value) | deals | overall, rep, deal type, source, segment, deal size, month, quarter | past | - | deals.amount, deals.hs_is_closed_won |
| new_business_bookings | New business bookings | deals | overall, rep, segment, month, quarter | past | newValues | deals.amount, deals.hs_is_closed_won, deals.{dealTypeProperty} |
| expansion_bookings | Expansion bookings | deals | overall, rep, segment, month | past | expansionValues | deals.amount, deals.hs_is_closed_won, deals.{dealTypeProperty} |
| renewal_bookings | Renewal bookings | deals | overall, rep, segment, month | past | renewalValues | deals.amount, deals.hs_is_closed_won, deals.{dealTypeProperty} |
| bookings_mix | New versus expansion versus renewal | deals | overall, month, quarter | past | newValues, expansionValues, renewalValues | deals.amount, deals.hs_is_closed_won, deals.{dealTypeProperty} |
| arr_won | ARR won | deals | overall, rep, segment, month, quarter | past | - | deals.hs_arr, deals.hs_is_closed_won |
| mrr_won | MRR won | deals | overall, month | past | - | deals.hs_mrr, deals.hs_is_closed_won |
| avg_arr_per_deal | Average ARR per won deal | deals | overall, segment | past | - | deals.hs_arr, deals.hs_is_closed_won |
| churned_revenue | Churned revenue | deals | overall, segment, month, quarter | past | renewalValues | deals.amount, deals.hs_is_closed, deals.{dealTypeProperty} |
| nrr | Net revenue retention (NRR) | deals | overall, segment, quarter | past | renewalValues, expansionValues | deals.amount, deals.hs_is_closed, deals.hs_is_closed_won, deals.{dealTypeProperty} |
| grr | Gross revenue retention (GRR) | deals | overall, segment, quarter | past | renewalValues | deals.amount, deals.hs_is_closed, deals.hs_is_closed_won, deals.{dealTypeProperty} |
| renewal_rate | Renewal rate | deals | overall, segment, quarter | past | renewalValues | deals.hs_is_closed, deals.hs_is_closed_won, deals.{dealTypeProperty} |
| renewals_due | Renewals coming up | deals | overall, rep, segment, month | future | renewalValues | deals.amount, deals.closedate, deals.{dealTypeProperty} |
| renewal_dates_upcoming | Contracts up for renewal | deals | overall, rep, month | future | renewalDateProperty | deals.{renewalDateProperty} |
| customer_count | Active customers | companies | overall, industry, rep | none | activeCustomerRule | - |
| new_customers | New customers | companies | overall, industry, month, quarter | past | - | companies.hs_lifecyclestage_customer_date |
| product_revenue | Won revenue by product | line_items | product, billing term, overall | past | - | line_items.amount, deals.hs_is_closed_won |
| avg_discount | Average discount on won deals | line_items | overall, product | past | - | line_items.hs_discount_percentage, deals.hs_is_closed_won |
| avg_contract_term | Average contract term | line_items | overall | past | - | line_items.hs_term_in_months, deals.hs_is_closed_won |

## Marketing and activity

| Id | Metric | Object | Breakdowns | Window | Questions | Needs |
|----|--------|--------|------------|--------|-----------|-------|
| new_contacts | New contacts | contacts | overall, source, lifecycle stage, campaign, rep, month | past | - | contacts.createdate |
| contact_database | Contacts in your database | contacts | lifecycle stage, source | none | - | - |
| lifecycle_conversion | Lead conversion rate | contacts | overall, source, month | past | convertedStage | contacts.lifecyclestage, contacts.createdate |
| new_mqls | New marketing qualified leads (MQLs) | contacts | overall, source, month | past | - | contacts.hs_lifecyclestage_marketingqualifiedlead_date |
| new_sqls | New sales qualified leads (SQLs) | contacts | overall, source, month | past | - | contacts.hs_lifecyclestage_salesqualifiedlead_date |
| marketing_sourced_share | Marketing-sourced pipeline share | deals | overall, month, quarter | past | marketingSources | deals.amount, deals.hs_analytics_source |
| calls_logged | Calls logged | calls | overall, rep, direction, month | past | - | calls.hs_timestamp |
| avg_call_duration | Average call length | calls | overall, rep | past | - | calls.hs_call_duration |
| meetings_logged | Meetings held | meetings | overall, rep, outcome, month | past | - | meetings.hs_timestamp |
| meeting_completion_rate | Meeting completion rate | meetings | overall, rep, month | past | - | meetings.hs_meeting_outcome |
| notes_logged | Notes logged | notes | overall, rep, month | past | - | notes.hs_timestamp |
| tasks_completed | Tasks completed | tasks | overall, rep, task type, month | past | - | tasks.hs_task_status |
| overdue_tasks | Overdue tasks | tasks | overall, rep | none | - | tasks.hs_task_status, tasks.hs_timestamp |
| activities_per_deal | Sales activities per open deal | deals | overall, rep, stage | none | - | deals.num_notes |
| emails_logged | Emails logged | emails | overall, rep | past | - | emails.hs_timestamp |
| website_visits | Website visits per new contact | contacts | overall | past | - | contacts.hs_analytics_num_visits |

## Forecast and data quality

| Id | Metric | Object | Breakdowns | Window | Questions | Needs |
|----|--------|--------|------------|--------|-----------|-------|
| commit_accuracy | Commit accuracy | deals | overall, rep, quarter | past | - | deals.hs_manual_forecast_category|hs_forecast_category, deals.hs_is_closed_won |
| commit_pipeline | Commit pipeline for the period | deals | overall | period | target | deals.hs_manual_forecast_category|hs_forecast_category, deals.amount |
| missing_close_date | Open deals with no close date | deals | overall, rep, stage | none | - | deals.hs_is_closed |
| missing_amount | Open deals with no amount | deals | overall, rep, stage | none | - | deals.hs_is_closed |
| stale_deals | Stale deals | deals | overall, rep, stage | none | lastActivityProperty, staleDays | deals.{lastActivityProperty} |
| deals_without_owner | Open deals with no owner | deals | overall, pipeline | none | ownerProperty | deals.hs_is_closed |
| deal_field_completeness | Deal field completeness | deals | overall, rep, stage | none | dealField | - |
| contact_field_completeness | Contact field completeness | contacts | overall, rep, lifecycle stage | none | contactField | - |
| company_field_completeness | Company field completeness | companies | overall | none | companyField | - |
| deals_without_contacts | Open deals with no contacts | deals | overall, rep, pipeline | none | - | deals.num_associated_contacts |
| won_without_amount | Won deals with no amount | deals | overall, rep | past | - | deals.hs_is_closed_won |

## Linked metrics (existing pages, not report types)

| Id | Metric | Page |
|----|--------|------|
| rep_quota_attainment | Quota attainment by rep | Team (/team) |
| forecast_vs_actual | Forecast versus actual | Forecast accuracy (/forecast/accuracy) |
| revenue_recognized | Revenue recognized | Rev Rec (/rev-rec) |
| arr_waterfall | ARR movement (waterfall) | Subscriptions (/subscriptions) |
| pushed_close_dates | Deals whose close date was pushed | Pipeline, Slipping deals (/pipeline) |
