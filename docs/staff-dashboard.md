# Staff dashboard

The dashboard lives at `/admin/`, behind individual staff sign-in. It is built from `admin/index.html`, `src/dashboard.js`, `src/dashboard-data.js`, `src/dashboard-pdf.js`, `src/dashboard-time.js` and `src/dashboard.css`, and talks to the API in `server/dashboard-api.js`.

## What it includes

- **Reporting period and plan filters:** beside the reporting period are a **Location** menu (All locations, Local area, Elsewhere in FL, Outside FL, Location unknown; the state code comes from `HOME_REGION_CODE` in `src/submission-safeguards.js`) and a **One plan per network** checkbox. Both apply to Overview, Reports & insights, Submissions and every CSV and PDF export, and stay in place when you change the dates. While either is in use, each of those pages shows a "Filtered view" note naming the filters, and the PDF and CSV files state them. They are hidden on **Feedback**, which has no location or network.
- **Overview:** submission count, average reduction, average cuts selected, reviewed count, participation over time, proportional department reductions, **Submission signals** (plans by location, plans that share a network with another plan, plans replaced by a newer plan from the same browser) and recent plans.
- **Submissions:** search by plan ID, department or cut; filter by review status (All statuses, New, Reviewed, Replaced); sort by date received or reduction; open each plan to see every saved cut, its impact and the retained funding. Each row shows the plan's location category, a **Shared network: N plans** label when other plans came from the same network, and a **Replaced** label when a newer plan from the same browser replaced it. Administrators can mark a plan reviewed or new, or permanently delete one plan after confirming; this works for replaced plans too. Deleting a plan that replaced another brings the older plan back into the counts (see [Deleting responses](#deleting-responses)). Lists show 10 rows per page.
- **Reports & insights:** most selected cuts, median reduction, department-level average cuts and retained funding, and revenue choices, with CSV export and a printable PDF report for the selected dates and filters. The PDF includes summary metrics, the filters in use, department comparisons, proportional reductions, the full ranking of selected cuts, methodology notes, timestamps and page numbers.
- **Feedback:** helpfulness totals, comments, search, status and date filters, CSV export, and administrator review and delete controls.
- **Manage users** (administrators only): add accounts, change roles, disable and re-enable access, reset passwords. No invitation email is sent; share credentials securely.
- **Site settings** (administrators only): turn the coming-soon page on or off. See [reviewer-access.md](reviewer-access.md).
- **Bot check warning:** administrators and viewers see a warning near the top of every dashboard page when the Turnstile bot check is off ("The bot check is off. Add the two Turnstile keys to turn it on.") or when only one of its two keys is set ("Only one Turnstile key is set, so plan submissions are being refused."). The warning names the "Turn on the bot check" steps in [DEPLOYMENT.md](../DEPLOYMENT.md#turn-on-the-bot-check) and disappears once both keys are set and the site is redeployed.

**Roles.** Administrators can do everything above. Viewers can read submissions, reports and feedback and export CSV and PDF, but cannot review, delete, manage users or change settings. The shared reviewer account has no dashboard access.

## Local development

Use Node.js 22.13 or later for the built-in SQLite module. `npm run dev` and `npm run preview` create and migrate `.cache/dashboard.sqlite` automatically; it is shared by local servers started from the repository and ignored by Git. Back it up before clearing `.cache/` if you need the records. Local data never syncs to Cloudflare.

Locally there is no Cloudflare location data and the browser usually connects from a loopback address, so local plans show as **Location unknown**, have no network code and skip the network cap. Leave both Turnstile keys empty to turn the bot check off, or use Cloudflare's test keys listed in `.env.example`.

Keep `REVIEWER_SESSION_SECRET` (at least 32 random characters) in `.env.local`. Then create a local administrator:

```sh
npm run admin:create -- you@example.gov "Your Name"
```

The command prints a generated password once and refuses to overwrite an existing account. Sign in at `/login?next=%2Fadmin%2F` with that email and password. Do not put real staff passwords in source code or shell arguments.

## On Cloudflare

Data is stored in Cloudflare D1 through the `DASHBOARD_DB` binding. `wrangler.jsonc` is the source of truth for it:

| Environment | Database name in `wrangler.jsonc` | ID |
| --- | --- | --- |
| Production | `d1_databases[0].database_name` | Your production database ID |
| Preview | `env.preview.d1_databases[0].database_name` | Your preview database ID |

Production and preview have separate databases, separate secrets and separate staff accounts; nothing is copied between them. Accounts and submissions persist across deployments. Creating the databases, applying migrations and creating the first production administrator are covered step by step in [DEPLOYMENT.md](../DEPLOYMENT.md#step-3-create-the-d1-databases).

`npm run admin:create` writes only the local SQLite file. On Cloudflare, the first administrator is created through the temporary recovery account below.

### Recovery administrator

If the optional server-only secrets `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set (together with `REVIEWER_SESSION_SECRET`), that email and password sign in as an administrator named "Site administrator". This account is not stored in D1, is not listed in **Manage users**, and cannot be disabled there. Use it only to create or restore a regular administrator, then delete both secrets and redeploy, which ends its sessions. The API refuses to create a regular account with the same email as `ADMIN_EMAIL`, so pick a different address for it.

### Schema changes

Migrations are tracked by Wrangler separately for each database. Apply new ones to preview and then production before deploying code that needs them:

```sh
npx wrangler d1 migrations apply <preview-database-name> --env preview --remote
npx wrangler d1 migrations apply <production-database-name> --remote
```

The local dev server records the files it has applied in a `local_migrations` table in `.cache/dashboard.sqlite` and runs each new file once, in name order, inside a transaction, like Wrangler does for D1. A local database created before that table existed re-runs `0001` and `0002` once (both are safe to repeat) and then records them. See [DEPLOYMENT.md](../DEPLOYMENT.md#schema-migrations).

`migrations/0003_submission_safeguards.sql` adds the `network_hash`, `area` and `superseded_by` columns to `submissions`. Apply it to preview and production **before** deploying the code that uses it: the new code writes those columns, so plan submissions and the dashboard fail on a database without them.

### Testing against the Pages runtime

Apply migrations to Wrangler's local database with `--local`, put test values in `.dev.vars`, and run `npx wrangler pages dev dist` after `npm run build`. Vite's SQLite file is separate from Wrangler's local database and from both remote databases.

### When storage is missing

If the binding is missing or the tables do not exist, the submission and feedback APIs return 503 and the public page shows a save failure. It never claims success and never falls back to storing data in the browser. The dashboard shows an actionable storage error.

## Passwords and sessions

- Staff passwords are stored as salted PBKDF2-SHA256 hashes (100,000 iterations, using Web Crypto so the same code runs in Workers and Node), never in plain text. New passwords must be 12 to 256 characters.
- Sign-in for unknown emails runs the same expensive hash, so response time does not reveal whether an account exists.
- Staff cookies are signed with `REVIEWER_SESSION_SECRET`, last eight hours, and are HTTP-only, `SameSite=Lax` and `Secure` on HTTPS.
- Changing an account's password, role or status increments its session version, which revokes older cookies (including after re-enabling an account). A user cannot change their own access from **Manage users**.

## Collection and interpretation

`POST /api/submissions` saves budget plans. It does not ask for a name or contact details. During coming-soon mode the reviewer gate protects this endpoint too, along with `GET /api/submissions/config`, which tells the public page whether to run the bot check. The server checks the catalog version, that cut and revenue IDs are known and unique, and that the plan meets the funding gap target. It then derives costs, impacts, department totals and the timestamp itself instead of trusting values from the browser. No name, contact details, property search or home value is stored, and the IP address is not stored with the plan (see [Submission safeguards](#submission-safeguards) for what is). A browser-generated UUID makes retries of the same plan idempotent; a different plan sent with an identifier already used is rejected.

A successful submission means the database accepted the plan. Downloading and sharing the postcard still work if saving fails. Feedback goes to `/api/feedback`, appears under **Feedback**, and does not send any email.

### Submission safeguards

The settings live in `src/submission-safeguards.js` ([CUSTOMIZING.md](../CUSTOMIZING.md#14-submission-safeguards)); the checks are in `server/dashboard-api.js` and `server/submission-guard.js`. In order, the server:

1. **Refuses to save without a signing key or with a half-configured bot check.** `REVIEWER_SESSION_SECRET` (at least 32 characters) also keys the plan cookie and the network code. If it is missing, or if exactly one of `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` is set, every plan is refused with **503** (`code: "unavailable"`).
2. **Checks the country.** Cloudflare's estimate of the visitor's country must be in `ALLOWED_COUNTRIES`, or the plan is refused with **403** (`code: "location"`; the page suggests turning off a VPN). Cloudflare reports Tor as `T1`, which is refused unless listed. A missing or unknown country is allowed. An empty list allows every country.
3. **Validates the plan** (400, 409, 413 or 415 as before), so an invalid plan never uses up a bot check token.
4. **Runs the bot check** when both Turnstile keys are set. Cloudflare Turnstile runs in the resident's browser when they submit; the server sends the token and the visitor's address to Cloudflare's verification service. A missing, invalid, expired or reused token is refused with **403** (`code: "bot-check"`). If the service cannot be reached or rejects the secret key, the plan is refused with **503** (`code: "unavailable"`). When both keys are empty the check is off and plans are accepted without it.
5. **Caps each network.** The server computes a network code: an HMAC-SHA256 of the client's full IPv4 address, or of the first 64 bits of an IPv6 address (so a device's rotating IPv6 addresses count as one network), keyed from `REVIEWER_SESSION_SECRET` and cut to 32 hex characters. The address itself is never written. If that network has already sent `NETWORK_DAILY_LIMIT` plans (10 in DeLand's example) in the past 24 hours, counting replaced plans, the plan is refused with **429** (`code: "rate-limited"`) and a `Retry-After` header giving the seconds until a place frees up. Requests with no address or a loopback address (only a local development server sends those) store no code and skip the cap. Resending a plan that was already saved is still accepted at the cap.
6. **Records a location category.** From Cloudflare's approximate location for the address (`request.cf`), the plan stores only `local` (postal code in `LOCAL_POSTAL_CODES`, or within `LOCAL_RADIUS_MILES` of `LOCAL_CENTER`), `state` (region code equal to `HOME_REGION_CODE`), `outside`, or `unknown` (no usable country). No postal code, coordinates, city or country is stored.
7. **Replaces the browser's earlier plan.** A successful save sets an HTTP-only, signed cookie, `budget_plan` (path `/api/submissions`, `SameSite=Lax`, `Secure` on HTTPS, lasting `BROWSER_RECEIPT_DAYS`, 180 days in the example), naming the plan just saved. When the same browser sends another plan, the earlier plan's `superseded_by` is set to the new plan's ID, in the same database step as the insert. The earlier plan is kept unchanged as a record; it is not overwritten. A forged, expired or foreign cookie, or one naming a plan that was deleted or already replaced, is ignored. The response is `201` with `{ id, submittedAt, replaced }`, and the public page tells the resident when their new plan replaced an earlier one.

Refused attempts are not stored, so staff cannot look up why a particular person was blocked. The dashboard API never returns the network code; it returns only `area`, `networkPlans` and `supersededBy` for each plan.

**What these safeguards do not do.** They deter and flag repeat, automated and out-of-area plans. They do not verify anyone's identity or residency. A determined person can still submit more than once, for example from another browser, another network or a VPN inside an allowed country, and a resident can be counted as "outside" or "unknown" because IP location is wrong or missing. Plans saved before the update have no location or network information: they show as **Location unknown**, have no network count, and are never marked shared or replaced.

### Reading the signals

- **Location** is Cloudflare's estimate for the visitor's network, which is often wrong at the city or ZIP code level (mobile carriers and some internet providers route through distant cities), so treat the categories as approximate. `LOCAL_RADIUS_MILES` exists for this reason.
- **Shared network: N plans** means N plans that have not been replaced came from the same network code, counted across all dates, not just the reporting period. A household, apartment building, campus, library, workplace or phone carrier can put many people behind one network, so a shared network is not evidence that one person sent several plans.
- **Replaced** means a newer plan from the same browser replaced this one. The detail view shows the ID of the newer plan (as a link when it is in the current list) and, on the newer plan, which plan it replaced. Replaced plans are never counted in totals, averages, charts or the sidebar count. They are hidden from the Submissions list unless you choose **Replaced** in the status filter. A browser replacing its own plan does not make that network look shared.
- **Submission signals** on the Overview count every plan in the reporting period before the Location and One plan per network filters: location categories and the shared-network count cover plans that have not been replaced, and the replaced count covers the rest.
- **One plan per network** keeps only the most recent plan that has not been replaced from each network code (after the Location filter), so a network that sent ten plans counts once. Plans with no network code, including every plan saved before the update, are all kept.

These are signals for interpretation, not proof. Use them to describe the results honestly (for example, "of 400 plans, 310 were estimated to come from the local area") rather than to exclude individual plans.

**Dates.** Reports default to the last 30 calendar days, inclusive, in Eastern Time (`America/New_York`), with daylight-saving changes handled by `src/dashboard-time.js`. Presets cover 7 and 90 days; custom ranges cover up to 366 days. Longer periods group the activity chart into seven-day buckets starting on the range's first date. Stored timestamps are UTC; date filters, chart days, dashboard dates and CSV and PDF exports use Eastern calendar days. To use another time zone, change `DASHBOARD_TIME_ZONE` in `src/dashboard-time.js` and the matching labels and tests.

**Statuses and filters.** New and reviewed plans count toward metrics; "reviewed" means read by staff, not approved. Replaced plans never count. The Location and One plan per network filters are applied by the API, so they change every page, chart and export. Search and status filters on **Submissions** apply only to that list and its CSV. The Reports CSV contains the aggregate report and all cut frequencies, with a "Filters" row. The Overview CSV contains every plan in range that matches the Location and network filters, including replaced plans (marked in the "Replaced by" column). The Submissions CSV contains exactly the rows the list shows.

**CSV columns.** Plan CSVs (Overview and Submissions) end with three safeguard columns, after the department columns so earlier spreadsheet formulas still line up: **Location** (the category label), **Plans from the same network** (the count described above; blank when no network was recorded) and **Replaced by** (the ID of the newer plan, or blank). The network code itself is never exported. After the plan rows, a blank row and three note rows give the reporting period, the filters (and, for Submissions, the review status and search) and whether replaced plans are included. All cells use the same quoting and formula protection as the rest of the file.

**Reading the numbers.**

- Averages include every plan, including plans with no cuts to a department.
- Proportional cuts divide the average cut by each department's baseline budget.
- Cut frequency divides selections by the number of plans. One plan can include many cuts, so percentages do not sum to 100%.
- Names, costs, impacts and retained funding come from each plan's saved snapshot, and cut rankings keep catalog versions apart.
- The department baseline comparison uses the current `SERVICES` baseline in `src/budget.js`. If you change that baseline (for example for a new fiscal year), report plans from each baseline separately before combining them.

These are submitted plans, not unique residents and not a representative poll, even with One plan per network turned on. Present the budget choices as an exercise, not as decisions your government has adopted.

## Access and validation

- API routes enforce staff authentication and administrator roles on the server; the page also rejects reviewer-only sessions.
- Every change (POST, PATCH, DELETE) must come from the same origin.
- Private pages and API responses use `no-store` and `noindex`.
- CSV exports escape fields and neutralize spreadsheet formula prefixes. Feedback comments are escaped when shown.
- The dashboard never fabricates sample submissions to fill empty states.
- The current version loads all submissions in the requested (bounded) date range and aggregates them in the API and the browser. For very high response volumes, move aggregation and pagination into SQL before raising the range limit.

Run `npm test`, `npm run build`, and `npx wrangler pages functions build --outdir=.cache/functions-build` to check changes. `tests/dashboard.test.js` covers persistence, server recalculation, retry de-duplication, roles, session revocation, request validation, date boundaries, aggregates, CSV escaping, the three safeguard CSV columns and the note rows, location labels from `HOME_REGION_CODE`, the Location and One plan per network parameters the dashboard sends (and that the API applies exactly those), hiding replaced plans unless the Replaced status is chosen, and the filters stated in the PDF notes. `tests/submission-safeguards.test.js` covers the location categories and country refusal, the bot check states (off, misconfigured, on) with an injected verifier, the signing-key requirement, plan replacement and forged or orphaned cookies, the rolling 24-hour network cap with `Retry-After`, IPv4 and IPv6 network grouping, that the network code and address never appear in any response or export, the admin area and network filters and signals, deleting a plan (the plan it replaced counts again, and a chain of replaced plans stays linked), and the local migration runner. No test sends email, contacts Cloudflare or touches a remote database.

## Site availability and feedback storage

`migrations/0002_feedback_and_settings.sql` adds the `feedback` and `site_settings` tables and turns coming-soon mode on. Only administrators can read or change settings. Turning coming-soon off opens the public site, its assets, plan submissions and feedback; staff pages and APIs still require staff sign-in and viewer limits are unchanged. `/coming-soon` always previews the holding page.

Each feedback record has a UUID, a server timestamp, the rating (`yes`, `somewhat` or `no`), an optional comment of up to 500 characters and a review status. A hidden honeypot field rejects simple bots. No contact field, property data, IP address or browser timestamp is kept. UUID retries are idempotent, and reusing an ID with a different response is rejected.

## Deleting responses

Only administrators can delete submissions or feedback. Each deletion needs a confirmation in the dashboard and removes one record permanently; there is no bulk delete. The API checks role, origin and record ID independently. A deleted plan disappears from later reports and exports; CSVs and PDFs downloaded earlier are not affected. Remember that records may be subject to your public records retention rules before you delete them.

Deleting a plan that replaced another brings the older plan back: it is no longer marked as replaced and counts again in totals, averages, charts and reports, so a resident whose newer plan is removed is still represented by their earlier one. The earlier plan is restored in the same database step as the deletion.

- **The confirmation tells you.** It names the plan that will be counted again, when that plan is in the current reporting period.
- **To remove a browser's plans entirely** (test or junk plans, for example), delete the older plan as well. Choose **Replaced** in the status filter to find it before you delete the newer one.
- **Deleting a plan that was itself already replaced** changes no counts. The plan it had replaced stays replaced, now by the newer plan.
- **The browser's cookie is not updated.** A browser whose latest plan was deleted keeps a cookie naming that deleted plan, which is ignored. Its next plan is saved as a new plan and does not replace the restored one, so that browser can end up with two counted plans.

## PDF reports

The PDF is generated in the browser from the same date-filtered summary shown in **Reports & insights**, laid out for US Letter paper. The Location and One plan per network filters in use are printed under the reporting period and repeated in the "Scope and interpretation" notes. The PDF library loads on demand and no report data is sent to an outside service. An empty date range produces a report with zero submissions.
