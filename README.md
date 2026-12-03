# RevOps OS

RevOps OS is a self-hosted revenue operations platform that connects to a HubSpot portal and runs pipeline analytics, forecasting, revenue recognition, quoting and reporting from a local copy of your CRM data. It syncs HubSpot objects into PostgreSQL, so dashboards and calculations run against your own database instead of making live API calls on every page load.

The app is multi-tenant. Each HubSpot portal that connects becomes its own organization, and every query is scoped to that organization.

## What the platform includes

The pipeline module shows open pipeline, stage waterfall, funnel conversion, stage velocity, slipping deals and a deal health score for each open deal.

The forecasting module supports rep forecast submissions, several statistical forecast methods, scenario planning with headcount and seasonality assumptions, and accuracy tracking against closed results.

The revenue module covers line-item revenue recognition schedules, ARR and MRR, subscriptions, renewals and net revenue retention.

The quoting module builds quotes on HubSpot deals. Products come from the HubSpot product library, and admins can also create products from the price book page in quoting settings; the app writes each new product to the HubSpot product library so quotes and line items stay linked to it. Admins define their own price books, pricing rules, approval thresholds and document templates. No products or price books are seeded. Turning quoting on adds a neutral starter set of contract-term sections and a default quote template, which you can edit or delete.

Quotes follow each line's contract term. A recurring line runs for its billing period in HubSpot (for example 36 months), and the quote totals it the way HubSpot does: total contract value (TCV) counts every line for its whole term, annual contract value (ACV) counts one year of each recurring line plus one-time fees, and one-time fees are never counted as recurring revenue. A rep can edit a multi-year line year by year, for example to ramp seats, and merge the years back when they are the same. When the quote is pushed to HubSpot, years that are the same are written as one line with the whole term, and years that differ are written as one 12-month line per year. After each push the app compares HubSpot's own TCV and ACV with the quote's and shows any difference without blocking the push. Templates can show contract totals or a year-by-year schedule.

The prospecting module tracks target accounts and buyer roles against an ideal customer profile you define, with optional third-party enrichment providers that you connect with your own API keys.

The reporting layer includes a dataset ("recipe") builder, a drag-and-drop dashboard builder, scheduled email and Slack delivery, data quality checks, alerts, attribution and team quota attainment.

Guided metrics is a goal-first way to build a report. You pick a question such as whether the team will hit its number, answer a few questions about focus, breakdown and time period, and preview the result on your own synced data. The catalog holds 64 metric templates that make 200 report types across pipeline, revenue, marketing and activity, forecast and data quality. Each metric checks that the HubSpot objects and properties it needs are synced before it runs, and the result can be saved as a report, added to a dashboard, or both. The full list is in [docs/guided-metrics-catalog.md](docs/guided-metrics-catalog.md).

## Tech stack

| Layer | Technology |
|---|---|
| Framework | Next.js (App Router) with TypeScript |
| Database | PostgreSQL 16 with Drizzle ORM |
| Auth | Auth.js (NextAuth v5) using HubSpot OAuth |
| Cache and jobs | Redis with BullMQ (optional) |
| Charts and grids | Apache ECharts, AG Grid Community |
| Styling | Tailwind CSS with shadcn/ui |
| Email | Resend (optional) |
| PDF export | Headless Chromium through puppeteer-core |
| Tests | Vitest |

## Prerequisites

You need Node.js 22, npm, Docker (for the bundled Postgres and Redis, or your own instances), a HubSpot account where you can create a developer app, and admin access to the HubSpot portal you plan to connect.

## Local setup

Clone the repository and install dependencies.

```bash
npm install
```

Copy the example environment file.

```bash
cp .env.example .env.local
```

Generate an auth secret and paste it into both `AUTH_SECRET` and `NEXTAUTH_SECRET` in `.env.local`.

```bash
openssl rand -base64 32
```

Generate a 32-byte hex key and paste it into `TOKEN_ENCRYPTION_KEY`. The app uses this key to encrypt HubSpot tokens and OAuth client secrets at rest, so keep it stable once you have connected a portal.

```bash
openssl rand -hex 32
```

Start Postgres and Redis with Docker Compose, or point `DATABASE_URL` and `REDIS_URL` at instances you already run.

```bash
docker compose up -d db redis
```

Apply the database schema.

```bash
npm run db:migrate
```

Start the development server and open http://localhost:3000.

```bash
npm run dev
```

In development, the app has no password login. If no organization exists yet, API routes return a 403 with "No organization connected" until you finish the HubSpot connection described below.

## Connecting HubSpot

RevOps OS signs users in through HubSpot OAuth, and the same connection authorizes the CRM sync. You create one HubSpot app per RevOps OS deployment.

### Step 1: create a HubSpot app

Sign in to your HubSpot developer account at https://developers.hubspot.com and create a new app (a public app, or a project-based app with OAuth). Give it any name you like.

### Step 2: add the redirect URL

In the app's Auth settings, add this redirect URL, replacing the host with wherever the app runs.

```
http://localhost:3000/api/auth/callback/hubspot
```

For a production deployment, add `https://your-domain/api/auth/callback/hubspot` as well. The URL must match `NEXTAUTH_URL` exactly, including the port.

### Step 3: configure scopes

The app requests the `oauth` scope as required and everything else as optional, so a portal can connect even if some objects are not available on its HubSpot tier. Add these scopes to the app so the features that need them work.

| Purpose | Scopes |
|---|---|
| Core sync (deals, companies, contacts, line items, owners) | `crm.objects.deals.read`, `crm.objects.companies.read`, `crm.objects.contacts.read`, `crm.objects.line_items.read`, `crm.objects.owners.read`, and the matching `crm.schemas.*.read` scopes |
| Pipelines and lists | `crm.lists.read`, `crm.pipelines.orders.read` |
| Quoting (read the product library, create quotes, push line items, attach PDFs) | `crm.objects.products.read`, `crm.objects.deals.write`, `crm.objects.line_items.write`, `crm.objects.quotes.read`, `crm.objects.quotes.write`, `crm.schemas.quotes.write`, `files` (or `files.read` and `files.write` on newer apps) |
| Subscriptions, invoices and commerce objects | `crm.objects.subscriptions.read`, `crm.objects.invoices.read`, `crm.objects.orders.read`, `crm.objects.carts.read`, `crm.objects.commercepayments.read` |
| Forecasts, goals and leads | `crm.objects.forecasts.read`, `crm.objects.goals.read`, `crm.objects.leads.read` |
| Campaign attribution | `marketing.campaigns.read`, `marketing.campaigns.revenue.read`, `marketing.campaigns.write` |
| Creating products from inside the app | `e-commerce` |
| Custom objects | `crm.objects.custom.read`, `crm.schemas.custom.read` |

The `e-commerce` scope is only checked when an admin creates a product. If the connected account was authorized before you added it, reconnect HubSpot from Settings to grant it; until then, product creation asks the admin to reconnect.

The authoritative list lives in `src/lib/auth/hubspot-provider.ts`. If you trim scopes from your app, also trim them there, because HubSpot rejects an authorize request that asks for a scope the app does not declare.

### Step 4: enter the client credentials

You can provide the app's Client ID and Client Secret in either of two ways.

You can set them as environment variables, which suits a single-portal deployment.

```
HUBSPOT_CLIENT_ID=your-client-id
HUBSPOT_CLIENT_SECRET=your-client-secret
```

Or you can start the app, open Settings, go to Integrations, choose Configure OAuth App and paste the values there. Credentials saved in the UI are encrypted with `TOKEN_ENCRYPTION_KEY` and stored in the database.

### Step 5: connect and sync

Click Connect HubSpot in Settings under Integrations and approve the install in HubSpot. The first user to complete the flow becomes the organization's admin, and their HubSpot login is their credential from then on. The first sync starts automatically after the connection, and you can rerun it from Settings.

After the first sync, the setup flow walks you through pipeline and stage configuration and field mappings for deal properties such as contract dates and billing periods. Features that need configuration show a setup guide on their empty state.

### HubSpot API limits

OAuth apps are limited to 100 requests per 10 seconds per portal. The HubSpot client retries rate-limited requests with backoff and refreshes access tokens automatically. Large portals can take several minutes for the first full sync; later syncs are incremental.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | Postgres connection string |
| `AUTH_SECRET`, `NEXTAUTH_SECRET` | Yes | Signs session tokens |
| `NEXTAUTH_URL` | Yes | Public base URL used for OAuth callbacks |
| `TOKEN_ENCRYPTION_KEY` | Yes | 32-byte hex key that encrypts stored tokens and secrets |
| `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` | No | HubSpot app credentials, if you prefer env vars over the Settings UI |
| `CRON_SECRET` | For scheduled jobs | Bearer token that every cron endpoint checks |
| `REDIS_URL` | No | Enables caching and background workers; the app falls back to no-op caching without it |
| `RESEND_API_KEY`, `EMAIL_FROM` | No | Enables email alerts, digests and scheduled reports |
| `SLACK_WEBHOOK_URL` | No | Default Slack webhook; organizations can also set their own in Settings |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL` | No | Enables natural-language queries and AI risk summaries; set `AI_PROVIDER` to `claude`, `openai` or `disabled` |
| `CHROME_EXECUTABLE_PATH` | For quote PDFs outside Docker | Path to a Chromium binary; the Docker image sets this for you |
| `QUOTING_PDF_RETAIN_DAYS` | No | Days to keep generated quote PDFs before the retention job deletes them |
| `NEXT_PUBLIC_HUBSPOT_PORTAL_ID` | No | Portal ID used to build deep links back into HubSpot |
| `SENTRY_DSN`, `LOG_LEVEL` | No | Error reporting and log verbosity |

`.env.example` lists every variable with comments. Blank optional values are treated as unset.

## Scheduled jobs

The app has no built-in scheduler. Alerts, digests, data quality checks, scheduled recipes, report delivery and the nightly CRM sync only run when something calls these endpoints on a schedule. Each endpoint requires an `Authorization: Bearer <CRON_SECRET>` header and returns 500 if `CRON_SECRET` is not set. Every handler takes a Postgres advisory lock, so an overlapping run is skipped instead of executing twice.

| Endpoint | Cadence | What it does |
|---|---|---|
| `/api/notifications/detect` | Every 15 minutes | Detects deal events and sends notifications |
| `/api/recipes/cron` | Every 15 minutes | Runs recipes whose schedule is due and cleans up expired results |
| `/api/data-quality/cron` | Hourly | Runs data quality checks whose schedule is due |
| `/api/cron/dashboard-delivery` | Hourly | Sends scheduled dashboard deliveries |
| `/api/cron/report-delivery` | Hourly | Runs and emails scheduled reports |
| `/api/notifications/digest` | Daily | Sends the daily email digest |
| `/api/sync/cron` | Daily | Syncs HubSpot data for every connected organization |
| `/api/notifications/slack-digest` | Weekly | Posts the weekly Slack digest |
| `/api/cron/forecast-snapshot` | Weekly | Captures a forecast snapshot for trend tracking |
| `/api/cron/quoting-retention` | Daily | Deletes quote PDFs past their retention window |

The prospecting module adds `/api/cron/gtm-monitors`, `/api/cron/gtm-runs`, `/api/cron/gtm-digest` and `/api/cron/people-purge`; `vercel.json` lists their cadences.

On Vercel, `vercel.json` already declares these crons, so you only need to set `CRON_SECRET` in the project settings. Vercel function timeouts make the full HubSpot sync a poor fit there, so run `/api/sync/cron` from another scheduler.

For Docker or self-hosted deployments, the included `.github/workflows/cron.yml` calls each endpoint on schedule once you add `APP_URL` and `CRON_SECRET` as repository secrets. Until those secrets exist, the workflow runs as a no-op. Don't run it alongside Vercel crons, because every job would fire twice. A system crontab works too.

```cron
*/15 * * * * curl -sf https://your-app/api/notifications/detect -H "Authorization: Bearer $CRON_SECRET"
0 8 * * *    curl -sf https://your-app/api/sync/cron -H "Authorization: Bearer $CRON_SECRET"
```

## Deploying with Docker

The repository ships a multi-stage `Dockerfile` and a `docker-compose.yml` that runs the app with Postgres, Redis and a small cron container. The image installs Chromium for quote PDF export and runs database migrations on startup when `DATABASE_URL` is set.

```bash
docker compose up -d --build
```

Set the production values for `NEXTAUTH_URL`, the secrets and the HubSpot credentials in your Compose environment or an env file before starting, and add the production callback URL to your HubSpot app.

## Development

Run the test suite, type check and linter before opening a pull request.

```bash
npx vitest run
```

```bash
npx tsc --noEmit
```

```bash
npx eslint .
```

Tests ending in `.db.test.ts` or `.integration.test.ts` need a real Postgres. Set `TEST_DATABASE_URL` to a server where the test user can create databases; without it, those suites are skipped or fail to connect while the unit tests still run.

After changing `src/lib/db/*schema.ts`, generate a migration with `npm run db:generate` and apply it with `npm run db:migrate`.

To load sample CRM data into a local organization, run the seed generator and apply its output.

```bash
SEED_ORG_ID=<your-org-uuid> python3 scripts/dev-seed/seed-sample-data.py
```

```bash
psql "$DATABASE_URL" -f seed.sql
```

## Project layout

| Path | Contents |
|---|---|
| `src/app/(dashboard)` | Authenticated app pages |
| `src/app/api` | API routes (App Router `route.ts` handlers) |
| `src/lib/db` | Drizzle schema files and database client |
| `src/lib/hubspot` | HubSpot API client |
| `src/lib/sync` | CRM sync engine |
| `src/lib/forecast` | Forecast engines and scenario planning |
| `src/lib/rev-rec` | Revenue recognition engine |
| `src/lib/quoting` | Quoting, price books, pricing rules and approvals |
| `src/lib/gtm` | Prospecting module |
| `src/components` | UI components and charts |
| `drizzle` | SQL migrations |

All synced CRM records live in the `crm_objects` table, with HubSpot properties stored in a JSONB `properties` column. Raw SQL goes through parameterized queries only.

## License

Add a license file before you publish your fork, so others know the terms under which they can use it.
