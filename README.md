# in-stride-feedback

A demo chat for attorneys: a legal research assistant that works only with
fictional cases, statutes and parties. Attorneys rate it from the chat; staff
read the reports in In Stride. See [GLOSSARY.md](GLOSSARY.md) for the terms
and [Demo personas](#demo-personas) for who may do what.

Next.js App Router · Node.js · TypeScript · [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) (`@openai/agents`) on the server.

## Setup

Use Node.js 24 (the version used in CI) and Docker for the local database.

```bash
npm install
cp .env.example .env.local
```

Then edit `.env.local`:

| Variable | Where | Required | Purpose |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | server | yes | Key for the assistant. Use a personal development key; never a production or employer key. |
| `OPENAI_DEFAULT_MODEL` | server | no | Model override, read by the Agents SDK. Unset uses the SDK default. |
| `DATABASE_URL` | server | for reports | PostgreSQL connection string. See [Database](#database). |
| `DEV_POSTGRES_PASSWORD` | local Docker only | for `npm run db:up` | Password for the local development database. Must match the one in `DATABASE_URL`. |
| `DEMO_ACCESS_CODE` | server | on deployments | Shared access code, at least 16 characters. See [Access gate](#access-gate). |
| `TEST_INBOX_EMAIL` | server, and `npm run db:seed` | for receipts | The one address the app may ever email. Every receipt goes here, whatever address an attorney has; it is also given to the seeded attorney the attorney persona acts as. Use a test inbox you own. Unset, no receipt is sent and the seeded attorney gets a placeholder that cannot receive mail. |
| `INBOUND_EMAIL_ADDRESS` | server | for receipts and inbound email | The address attorneys write to. A receipt's follow-up link starts an email to it, and only email sent to it becomes a report. Unset, no receipt is sent and every received-email event is refused (answered 500, so the provider sends it again). |
| `RESEND_API_KEY` | server | for receipts and inbound email | Key for the email provider (Resend). Use a personal development key. Unset, sending a receipt fails and is retried, and a received email cannot be fetched. |
| `LINEAR_API_KEY`, `LINEAR_TEAM_ID`, `LINEAR_PROJECT_ID` | server | to create Linear issues | The Linear credential and the ids (UUIDs) of the one team and project issues are created in. Use a personal key restricted to the demo team with explicit Read and Write permissions. Issue relations require Write. With any of the three missing or malformed, nothing is created: the drafts dialog says Linear is not set up and the board opens at the last status it knew. |
| `LINEAR_TEAM_NAME`, `LINEAR_PROJECT_NAME` | server | no | How the app words that destination. Defaults: `Core`, `in-stride-feedback`. |
| `RESEND_WEBHOOK_SECRET` | server | for inbound email and delivery status | Signing secret of the Resend webhook (`whsec_...`). Unset, the webhook route refuses every request. |
| `NEXT_PUBLIC_POSTHOG_KEY` | browser | no | PostHog project token. Unset disables analytics and the library is never downloaded. |
| `NEXT_PUBLIC_POSTHOG_PROJECT_ID` | browser | no | Numeric project ID for replay links. If omitted, the app uses the project token. |
| `NEXT_PUBLIC_POSTHOG_HOST` | browser | no | PostHog ingestion host. Defaults to `https://us.i.posthog.com`. |
| `NEXT_PUBLIC_POSTHOG_SESSION_REPLAY` | browser | no | Session replay is off unless this is exactly `true`. |

`.env*` files are git-ignored except `.env.example`, which holds placeholders only.

```bash
npm run dev
```

Open <http://localhost:3000>.

Without `OPENAI_API_KEY`, the app still starts and the scripted scenarios
work. Live research requests to `POST /api/chat` return `503 missing_config`.

## Database

Reports are stored in PostgreSQL through [Drizzle ORM](https://orm.drizzle.team/). Local development uses a dedicated Postgres 16 container (`in-stride-feedback-db`) that listens on `127.0.0.1:54329` only and keeps its data in a named Docker volume.

First-time setup, after filling in `DEV_POSTGRES_PASSWORD` and `DATABASE_URL` in `.env.local`:

```bash
npm run db:up
```

```bash
npm run db:migrate
```

```bash
npm run db:seed
```

```bash
npm run test:db
```

| Command | What it does |
| --- | --- |
| `npm run db:up` | Starts the local database and waits until it is healthy. Safe to repeat. |
| `npm run db:down` | Stops the container. Data stays in the volume. |
| `npm run db:migrate` | Applies any migrations in `drizzle/` that have not run yet. Safe to repeat. |
| `npm run db:seed` | Writes the demo data: fictional firms with monthly recurring revenue, attorneys and the three demo personas (`lib/demo/data.mjs`), and the list report tags are chosen from (`lib/tags/catalog.mjs`). Safe to repeat; rows keep their ids. Reports cannot be attributed until this has run. |
| `npm run db:seed:word-reports` | Inserts eleven fictional Word export reports raw, each with its pending assessment jobs (`lib/demo/word-reports.mjs`). Nothing is tagged or grouped by the script: the jobs run when the Inbox is next used, through the real providers or the fake, and a triager approves what was proposed at `/inbox/groups`. Run after `db:seed`. Safe to repeat. |
| `npm run db:seed:rehearsal-groups` | **Rehearsal only.** Writes those eleven reports already sorted into two approved feedback groups (`lib/demo/rehearsal-groups.mjs`), with no AI run and no staff decision behind them. The groups are marked `rehearsal` and labelled as rehearsal data on screen. They prove nothing about grouping and no check uses them. |
| `npm run db:generate` | After editing `lib/db/schema.ts`, writes a new SQL migration into `drizzle/`. Commit it. |
| `npm run test:db` | Recreates a throwaway database, migrates and seeds it, then runs the persistence tests. |
| `npm run db:test:prepare` | Recreates, migrates and seeds the same throwaway database without running tests. |

The database suite uses `in_stride_feedback_<checkout hash>_test` by default.
Each checkout gets a separate name. Both commands print the name and
**drop and recreate that database** every time. To choose a disposable
database for one run, set the name in the shell. No separate preparation
step is needed.

```bash
TEST_DATABASE_NAME=in_stride_feedback_scratch_test npm run test:db
```

Names may contain lowercase ASCII letters, digits and underscores, must
start with a letter or underscore, fit in 63 characters and end in `_test`
(`_e2e` for browser checks). Use a plain loopback Postgres `DATABASE_URL`
like the one in `.env.example`, without query parameters or a test suffix.
The scripts use the server and login from that URL, connect to `postgres`
for administration, and leave development data alone.

Migrations are plain SQL files checked in under `drizzle/`. Outside the test databases, apply them and seed explicitly. A deployed database needs `npm run db:migrate` and then `npm run db:seed` run against it deliberately.

An attorney can rate Esquire from a prompt or the Feedback form. Both use
`POST /api/reports` to save a report with a stable reference such as
`ESQ-7K2M9QXD`. Retrying the same submission key returns the same report.
The form reads the saved rating through `GET /api/reports`. The attorney can
add one comment through `POST /api/reports/comment`. All three operations
require the access code and attorney persona.

### Automated browser checks

```bash
npm run test:e2e
```

Playwright drives a real browser against a production build of the app on port 3100. Each run drops and recreates its own database, `in_stride_feedback_e2e`, on the local Postgres server and applies every migration, so runs are repeatable and never read or change development data. Set `E2E_PORT` and `E2E_DATABASE_NAME` (a name ending in `_e2e`) to run from a second checkout at the same time. The run refuses to start unless `DATABASE_URL` points at a local server. The server under test gets a fixed, non-secret access code and a blank `OPENAI_API_KEY`, so no external service is called.

First time only, install the browser:

```bash
npx playwright install chromium
```

## Access gate

The app checks visitor access in `lib/access/gate.ts`. The email webhook
authenticates Resend separately using its signature. See
[Deploying to Vercel](#deploying-to-vercel).

| Situation | Result |
| --- | --- |
| `DEMO_ACCESS_CODE` set (16+ characters) | Visitors enter the code once; an HTTP-only cookie remembers it for 12 hours. Applies everywhere, including `npm run dev`. |
| No code, `npm run dev` on your machine | Open. |
| No code, or a code shorter than 16 characters, on Vercel or any production build (`npm run start`) | Locked for everyone: the page shows a locked notice and the API answers `503 access_locked`. |

With a code configured, the chat endpoint refuses anonymous requests with `401 unauthorized` and non-attorney personas with `403 forbidden` before checking the model key or parsing the request. The cookie holds an HMAC of the code, not the code; changing the code signs everyone out.

### Demo bookmark

A visitor can skip typing the code with a bookmark of this form:

```
https://your-host.example/#demoCode=<percent-encoded-code>
```

- **Why the fragment.** Everything after `#` stays in the browser: it is not part of the HTTP request, so the code is in no request line, server or proxy log, or `Referer` header. The code is never read from the query string or the path; do not put it there.
- **It is stripped at once.** `instrumentation-client.ts` runs before the app hydrates and before analytics or session replay start. Its first act is to take the parameter out of the address with `history.replaceState` (`lib/access/bookmark-client.ts`), on every visit: signed in already, wrong code, locked gate or success. Any other fragment content, the path and the query are kept. The history entry is replaced, so refresh and back neither show the code nor submit it again.
- **What happens next.** The access form sends the code once to the same `POST /api/access` a typed code uses, so the cookie, the delay on a wrong code and the attorney default are the same. A wrong, empty or badly encoded code leaves the form with its usual error and nothing prefilled. A visitor who is already in keeps their session and persona; nothing is sent. The code is held in memory for that one request only: it is never logged, stored, rendered or given to analytics.
- **Encoding.** Percent-encode the code as UTF-8, for example with `encodeURIComponent(code)` in a browser console. `#`, `&`, `%`, `+`, `=` and spaces must be encoded (`%23`, `%26`, `%25`, `%2B`, `%3D`, `%20`). A literal `+` is read as a plus, not a space.
- **Treat the bookmark as the code.** Anyone who holds the bookmark holds the access code, and so does anything that syncs or shares it (browser sync, a pasted link, a screenshot of the address bar taken before the page loads). Share it the way you would share the code, and change `DEMO_ACCESS_CODE` to revoke it.

## Demo personas

There is no sign-in. Past the access gate, a visitor acts as one of three seeded, fictional [demo personas](GLOSSARY.md) through the switcher in the top bar ([ADR 0001](docs/adr/0001-demo-personas-behind-one-access-code.md)). This shows what each role may do; it does not identify anyone, and anyone holding the access code can take any role.

| Persona | Lands on | May use |
| --- | --- | --- |
| Attorney (Maya Chen, Northline Legal) | `/`, Esquire | The chat, ratings and the feedback form. Refused every In Stride page and route. |
| Triager (Tomas Reyes) | `/inbox` | Review reports in Inbox, approve groups, vote, place work on Kanban and send drafts to Linear. |
| Product owner (Ingrid Solberg) | `/kanban` | The same staff actions, starting on Kanban. |

Entering the access code makes the visitor the attorney. Staff personas, and a visitor with no persona, cannot use the Esquire chat page or send a report.

The persona lives in an HTTP-only cookie signed with an HMAC keyed by the access code (`lib/access/persona.ts`), so no further secret is needed and changing the code ends every persona. A cookie that is missing, edited or signed under another code is no persona. The switcher (`POST /api/persona`) only sets that cookie and redirects; it grants nothing by itself. Every In Stride page and route makes its own check on the server (`hasRole` for pages, `refusalFor` for routes): `401` without the access code, `403 forbidden` for the wrong persona or none, `503 access_locked` when no code is configured.

## Analytics

Analytics is optional and off unless `NEXT_PUBLIC_POSTHOG_KEY` is set. Building with `PROVIDER_MODE=fake` disables the PostHog SDK even with a key. When on (`instrumentation-client.ts`, `lib/analytics/events.ts`):

- Only explicit events are sent: `$pageview`, `demo_access_granted`, `chat_message_sent`, `chat_reply_completed`, `chat_reply_failed`. Their properties are turn numbers, durations, booleans and short error codes.
- Chat text, typed input and assistant replies are never sent. Autocapture, heatmaps, dead-click and exception capture, surveys and network-payload recording are disabled, and a runtime guard drops any property that is not a number, boolean or short code.
- Query strings and fragments are stripped from every URL before sending.
- Session replay is off by default. If enabled, all text and all inputs are masked in the browser.
- An Esquire rating can include the ID of a recording already in progress. The triage card builds a PostHog link from that ID and the configured project. If recording is blocked or unavailable, the rating still saves and the card shows a demo preview explaining that no recording is linked. Email reports have no browser session.

## Provider mode

`PROVIDER_MODE` chooses the adapters for outside providers. Leave it unset for the real ones.

`PROVIDER_MODE=fake` lets browser checks exercise the app offline. Live
research is disabled even if a key is set. Use a scripted chat scenario.
The app refuses fake mode on Vercel and whenever `DATABASE_URL` points
outside this machine.

Only in fake mode, `POST /api/test/providers` controls classification,
tagging, grouping, email and Linear responses. It can simulate failures and
return the emails and issues the fake providers accepted. In other modes
that route returns `404`.

### Live checks

```bash
npm run test:live
```

Opt-in, and never part of the other runs: this calls the real providers with the keys in `.env.local`. So far it covers the classifier only. It plays both scenarios and direct complaints through storage and the real classifier, prints each outcome and reason, and removes the conversations it created.

The live checks assert one prompt when a complete review arrives, none for a neutral follow-up, and one when a correction begins after an incomplete review. A direct complaint should refer to the existing task. The model may classify a final corrected answer as finished work or a further correction. Neither should produce a duplicate invitation.

### Integration checks and limits

- **Resend.** A live outbound receipt arrived. A new inbound email appeared
  in Inbox as **Unknown sender**. Automated checks cover linking a reply by
  reference using [constructed fixtures](lib/inbound/fixtures/README.md).
  A live linked follow-up remains unverified.
- **Linear.** Live checks confirmed issue creation and issue relations in the
  demo project. Automated checks use a fake provider and a stubbed GraphQL
  transport.
- **AI assessment.** Scripted tests cover tagging, grouping and duplicate
  review. The real model’s grouping accuracy on the eleven Word export
  reports remains unmeasured.

## Scripts

Run `npm run check` with local Postgres running. For a release, also run
`npm run test:e2e` on the same merged commit, including the walkthrough
that starts with raw reports. [GitHub Actions](.github/workflows/check.yml)
runs both commands on pushes, pull requests and merge queue revisions.
Neither command needs live provider credentials.

| Command | What it does |
| --- | --- |
| `npm run dev` | Local development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run check` | ESLint, type checking, unit tests and isolated database tests, in order. |
| `npm run lint` | ESLint recommended JavaScript and TypeScript rules. Warnings fail the check. |
| `npm run typecheck` | `tsc --noEmit` with TypeScript 7. The `typescript` package alias supplies the TypeScript 6 API required by ESLint. |
| `npm test` | Vitest: access gate, demo bookmark, persona cookie and role checks, chat, report and Inbox endpoints, analytics privacy guards (no network, no key, no database) |
| `npm run test:db` | Vitest against the real local Postgres. See [Database](#database). |
| `npm run test:e2e` | Playwright browser checks against the built app and an isolated database. See [Automated browser checks](#automated-browser-checks). |
| `npm run test:live` | Opt-in live checks against real providers. See [Live checks](#live-checks). |

## How it works

- `components/chat/Chat.tsx` — the client UI. It sends the history on every
  turn, and the server stores each turn in Postgres (`conversations`,
  `messages`). Reloading the page still starts the transcript empty; the stored
  copy is the record that feedback and, later, triage work from. Without a
  database the chat still answers and simply stores nothing.
- `lib/scenarios/transcripts.ts` — two rehearsal scenarios (a complete
  five-file review, and one that misses two files). Both sides of each turn
  are fixed text: **the Esquire replies in a scenario are scripted, not model
  output.** They are stored and classified exactly like a free conversation.
- `lib/conversations/store.ts` — after each Esquire reply the browser asks
  `POST /api/prompts` whether the reply earned a feedback prompt. A classifier
  returns an outcome, the task, a reason and suggested comments; the server
  records that as a trigger, then issues at most one automatic prompt per
  task (a unique constraint on `feedback_prompts.task_id`). Complete work,
  the start of a correction, or an explicit complaint can prompt; work that
  looks incomplete does not, and does not use up the task's prompt.
- `lib/ai/` — the classifier, tagging-model and grouping-model interfaces, each with a real
  adapter (OpenAI, structured output) and a controllable fake. See [Provider mode](#provider-mode).
- `lib/jobs/` — background work as rows in a Postgres `jobs` table
  ([ADR 0002](docs/adr/0002-postgres-jobs-table-for-background-work.md)). A
  job is written in the same transaction as the report that causes it and
  started after the response (`after` from `next/server`). A job gets up to
  five attempts. The delay starts at 30 seconds and doubles after each
  failure. There is no scheduler. Opening Inbox or a triage card starts due jobs.
  Staff can retry a failed job from the report if it is the latest tagging
  or grouping attempt, an outstanding Linear reference comment, or a queued
  receipt still within the retry window described below.
  Two runners cannot claim the same job (`FOR UPDATE SKIP LOCKED`). An
  attempt left claimed for five minutes is taken over. To add a kind of work,
  name it in `kinds.ts` and list its handler in `registry.ts`.
- `lib/linear/` — the Linear handoff. Staff select saved Backlog or To do work
  items on the Kanban, review a draft for each item (status, priority, assignment, labels, project, scheduling, estimates, subscribers and issue links, with the title and description
  worded from the item's customer evidence only: report references, the
  attorneys' comments, counts of reports and distinct firms) and confirm.
  Nothing is sent before "Confirm & create". A draft's id is fixed when the
  draft is made and sent as the issue's id; after any attempt that returned no
  issue the app looks that id up before creating again, so a retry never makes
  a second issue. An attempt Linear refused leaves the draft `rejected` ("Not
  created"); one whose outcome is unknown (a timeout) leaves it `unconfirmed`,
  and says so. Linear is the source of truth for a linked issue: the title,
  description and priority stored and shown are the ones Linear returned. If
  a retry finds the issue already exists, edits made to the draft since are
  not sent (the app never updates an issue); they are kept and shown as not
  applied. A work item is linked only once Linear returned its issue;
  from then on Linear's status, read when the board opens, sets its lane
  (triage and backlog: Backlog; unstarted: To do; started: In progress;
  completed: Done; cancelled and duplicate move nothing). Internal
  comments, internal upvotes and escalation reasons never enter a draft or an
  issue. Adding a report to a linked group preserves the issue and delivery
  lane, even if that report is later split out. Staff cannot group reports
  linked to different issues. The port (`port.ts`) has a real adapter
  (`linear-api.ts`, plain `fetch` against Linear's GraphQL API) and a
  controllable fake. See [Provider mode](#provider-mode).
- `lib/tags/` — a report's tags. Each new report gets a job that asks AI
  which tags from a small seeded list (`lib/tags/catalog.mjs`, written by
  `npm run db:seed`) fit it, with a reason each. Proposals are stored apart
  from tags (`tag_proposals` and `report_tags`): nothing is a tag until a
  triager or product owner approves it on the triage card. They can also
  dismiss a proposal and add or remove tags by hand, whatever the job is
  doing. A later AI run leaves staff decisions intact. An AI urgency flag
  stays provisional until staff confirm or dismiss it. Kanban shows flagged
  or confirmed urgent work in **Urgent** only while it needs a decision.
  Work already placed in another lane stays there.
- `lib/groups/` — the grouping model sees the current report and active
  groups. It may suggest an existing group, a new group or leaving the report
  on its own. The review shows the reason and any likely duplicate’s reference
  and explanation. A new group needs at least two reports. Approval
  acknowledges the included reports and keeps each original available.
  Staff can exclude a report from a suggestion or split a group later.
  Subsequent model runs respect those decisions. One firm counts once toward
  reach and monthly recurring revenue, even with several reports. Unknown
  senders and internal votes add no firms or revenue. Concurrent model runs
  may suggest separate groups before either proposal has been stored.
- `lib/assessment/` — the evidence version rule. A report's evidence version
  increases when a comment arrives, and the comment writes a reassessment job
  in the same transaction. A job reads the version before the evidence and
  its result is stored only if the version is still current
  (`storeIfEvidenceCurrent`); a result computed from older evidence is
  discarded. A late comment immediately withdraws pending tag suggestions,
  even if reassessment fails. Staff decisions stay in place.
- `lib/receipts/` and `lib/email/` — receipts. A report from a known
  attorney queues one receipt in the same transaction as the report
  (a unique `receipts` row and a `send_receipt` job). Comments, reassessments
  and retries never queue another receipt. It thanks the attorney, gives
  the reference and includes a `mailto:` link that cites it
  (`lib/receipts/content.ts`). It omits the feedback and internal details.
  Its only recipient is `TEST_INBOX_EMAIL`.
  The triage card shows its state: queued, accepted by provider, delivered to
  mail server, bounced, failed, or not sent (a setting it needs is missing).
  Delivered and bounced are written only by the provider's signed webhook,
  `POST /api/webhooks/email`, the one route outside the access gate
  ([ADR 0003](docs/adr/0003-production-relies-on-the-app-access-gate.md)): it
  checks the signature, answers with no body, and ignores event types it has
  no handler for (`lib/email/webhook-events.ts` lists them). "Delivered"
  means the recipient's mail server took the message; nothing in the app says
  it reached an inbox. A failed send means the app could not confirm
  acceptance. To avoid a second email after a lost response, the worker
  records the first send attempt and reuses one idempotency key. It stops
  retrying one minute before Resend’s 24-hour deduplication window expires.
  Older jobs without a recorded start use their creation time. If a delivery
  or bounce event arrives before the app saves the provider ID, the webhook
  returns `500` so Resend can retry the event. This includes time spent waiting
  to retry an unconfirmed send within the safe retry window.
- `lib/inbound/` — inbound email. The same signed webhook takes
  `email.received`. The event only names an email, so the message is fetched
  through the email reader (`lib/email/reader.ts`: real adapter
  `resend-reader.ts`, fake `fake-reader.ts`) and `ingestInboundEmail` turns it
  into one report: source email, no rating, the message as its comment. The
  provider's email id is unique on `reports`, so a repeated event creates
  nothing. A sender whose address is a seeded attorney's is attributed to that
  attorney and firm and queued one receipt; any other sender is kept as an
  unknown sender, attributed to no firm and sent no receipt. A known report
  reference in the subject makes the report a follow-up linked to the original
  (`follow_up_of`), which is never changed. `countDistinctFirms`
  (`lib/reports/firms.ts`) is the rule for firm counts: an original and its
  follow-up count a firm once, an unknown sender counts for none. The report
  gets the same assessment jobs as any other, started the next time the Inbox
  is used. The email is untrusted: its text is cut to size, stored and shown
  as plain text, and its HTML is never rendered (`lib/inbound/text.ts`). The
  From header is taken as given; nothing yet checks the provider's SPF, DKIM
  or DMARC result.
- `app/api/chat/route.ts` — the Node.js route. Wires the environment and the
  agent into the handler.
- `lib/chat/handler.ts` — validates the request, checks configuration, runs the
  assistant and streams its reply as plain text. Failures before the first
  text chunk come back as JSON `{ "error": { "code", "message" } }`
  (`unauthorized` 401, `forbidden` 403, `access_locked` / `missing_config` 503, `invalid_request` 400,
  `upstream_auth` / `upstream_error` 502).
- `lib/agent/legal-research.ts` — the agent definition and its instructions.
- `lib/chat/client.ts` — browser-side fetch and stream reading.

The key is read only on the server. The browser receives booleans (“has
access”, “is the assistant configured”) and never a secret. Agents SDK tracing is
turned off, so conversations are not exported to OpenAI's tracing dashboard.

Limits: 60 messages per conversation, 8,000 characters per message.

## Hosted database setup

`npm run db:hosted:setup` migrates and seeds a **new, empty** hosted Postgres database (Neon through Vercel). You run it by hand: no build, install or deployment step runs it or any migration, and a unit test guards that. It never resets, drops or deletes anything, seeds only the fictional base demo data and only into a fresh database, and is a dry run unless `--apply` is given. It reads the connection string from an environment variable of the process (default `DATABASE_URL`, or the name given with `--url-env=<NAME>`), never from a file or an argument, and prints only the host and database name. `--confirm-host=<hostname>` is required and must match.

```bash
vercel env run -e production -- node scripts/hosted-db-setup.mjs --url-env=DATABASE_URL_UNPOOLED --confirm-host=<direct-host>
```

Add `--apply` to write, then `--verify` to check. The full operator steps, the fallback and what each option does are in [docs/hosted-db-setup.md](docs/hosted-db-setup.md). Promoting the app to production is a separate step.

## Deploying to Vercel

Project settings (values are entered in the Vercel dashboard, never committed):

| Setting | Value |
| --- | --- |
| Framework preset | Next.js (defaults for build, install and output) |
| Node.js | 24.x or 22.x |
| Deployment Protection | Enable Vercel Authentication for preview deployments only. Leave it off for production. |
| Production and Preview | Set `DEMO_ACCESS_CODE` and `OPENAI_API_KEY` as Sensitive. Configure a migrated and seeded `DATABASE_URL` for each environment that stores reports. |
| Production email | Set `INBOUND_EMAIL_ADDRESS`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` and `TEST_INBOX_EMAIL`. Set the test inbox before seeding the demo attorney. |
| Optional integrations | See [Setup](#setup) for Linear, PostHog and model settings. |

Production relies on the [app access gate](#access-gate). Reviewers enter the
shared code without a Vercel login. Missing or short codes lock the app.
Preview deployments also require Vercel Authentication.

The only exception to the app gate is `POST /api/webhooks/email`
([ADR 0003](docs/adr/0003-production-relies-on-the-app-access-gate.md)).
Point Resend at `https://<production-host>/api/webhooks/email` and subscribe
to `email.received`, `email.delivered` and `email.bounced`. Use the endpoint’s
signing secret as `RESEND_WEBHOOK_SECRET`. The route verifies the signature
and timestamp before processing each event and returns no report data.
Vercel Authentication on production would block these requests. Keep secrets
out of the webhook URL.

`NEXT_PUBLIC_*` values are compiled into the browser bundle, so redeploy after
changing them.

`.vercelignore` is an allowlist. Deployments made from a local checkout upload
only `app/`, `components/`, `lib/`, `public/`, `instrumentation-client.ts`,
the Next.js and TypeScript config, and the package manifests. Env files,
tests, `.claude/`, `.scratch/`, `docs/` and the Markdown notes are never
uploaded. The chat route runs on the Node.js runtime with a 60-second maximum
duration.
