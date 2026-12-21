# in-stride-feedback

A demo chat for attorneys: a legal research assistant that works only with
fictional cases, statutes and parties. Attorneys rate it from the chat; staff
read the reports in In Stride. See [GLOSSARY.md](GLOSSARY.md) for the terms
and [Demo personas](#demo-personas) for who may do what.

Next.js App Router · Node.js · TypeScript · [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) (`@openai/agents`) on the server.

## Setup

Requires Node.js 20.12 or newer, and Docker for the local database.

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
| `RESEND_WEBHOOK_SECRET` | server | for delivery status | Signing secret of the Resend webhook (`whsec_...`). Unset, the webhook route refuses every request. |
| `NEXT_PUBLIC_POSTHOG_KEY` | browser | no | PostHog project token. Unset disables analytics and the library is never downloaded. |
| `NEXT_PUBLIC_POSTHOG_HOST` | browser | no | PostHog ingestion host. Defaults to `https://us.i.posthog.com`. |
| `NEXT_PUBLIC_POSTHOG_SESSION_REPLAY` | browser | no | Session replay is off unless this is exactly `true`. |

`.env*` files are git-ignored except `.env.example`, which holds placeholders only.

```bash
npm run dev
```

Open <http://localhost:3000>.

Without `OPENAI_API_KEY` the app still starts: the page shows a setup notice
and `POST /api/chat` answers `503` with code `missing_config`.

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
| `npm run test:db` | Runs the persistence tests against the real database in `DATABASE_URL`, which must be migrated and seeded. They remove only the rows they create. |

To run the database tests against a throwaway database instead of the development one (for example from a second checkout), name it and prepare it first; the name must end in `_test`:

```bash
TEST_DATABASE_NAME=in_stride_feedback_scratch_test npm run db:test:prepare
```

```bash
TEST_DATABASE_NAME=in_stride_feedback_scratch_test npm run test:db
```

`npm run db:test:prepare` and the browser checks migrate and seed their throwaway databases themselves.

Migrations are plain SQL files checked in under `drizzle/`. Nothing runs them or the seed automatically; a deployed database needs `npm run db:migrate` and then `npm run db:seed` run against it deliberately.

What is persisted so far (`lib/reports/store.ts`, table `reports`): an Esquire rating becomes one report with a stable reference such as `ESQ-7K2M9QXD`. The client sends a submission key with the rating; retrying with the same key returns the same report and creates nothing. An optional comment added later is stored on that same report.

The feedback form in Esquire (the Feedback button, top right) uses this: one click on a rating saves a report through `POST /api/reports`, and a reload reads it back through `GET /api/reports`. Both sit behind the access gate and answer only the attorney persona. Each new report is attributed to the acting attorney and the firm they are at. The comment has no page yet.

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

The assistant spends a private key, so nothing reaches it without passing the gate in `lib/access/gate.ts`.

| Situation | Result |
| --- | --- |
| `DEMO_ACCESS_CODE` set (16+ characters) | Visitors enter the code once; an HTTP-only cookie remembers it for 12 hours. Applies everywhere, including `npm run dev`. |
| No code, `npm run dev` on your machine | Open. |
| No code, or a code shorter than 16 characters, on Vercel or any production build (`npm run start`) | Locked for everyone: the page shows a locked notice and the API answers `503 access_locked`. |

The chat endpoint checks access before it looks at the key or the request, so an anonymous caller gets `401 unauthorized` and can never trigger a model call. The cookie holds an HMAC of the code, not the code; changing the code signs everyone out.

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
| Triager (Tomas Reyes) | `/inbox` | The In Stride Inbox (every report as it arrived) and the Kanban. |
| Product owner (Ingrid Solberg) | `/kanban` | The same. The Kanban is a placeholder page for now. |

Entering the access code makes the visitor the attorney. Staff personas, and a visitor with no persona, cannot use the Esquire chat page or send a report.

The persona lives in an HTTP-only cookie signed with an HMAC keyed by the access code (`lib/access/persona.ts`), so no further secret is needed and changing the code ends every persona. A cookie that is missing, edited or signed under another code is no persona. The switcher (`POST /api/persona`) only sets that cookie and redirects; it grants nothing by itself. Every In Stride page and route makes its own check on the server (`hasRole` for pages, `refusalFor` for routes): `401` without the access code, `403 forbidden` for the wrong persona or none, `503 access_locked` when no code is configured.

## Analytics

Analytics is optional and off unless `NEXT_PUBLIC_POSTHOG_KEY` is set. When on (`instrumentation-client.ts`, `lib/analytics/events.ts`):

- Only explicit events are sent: `$pageview`, `demo_access_granted`, `chat_message_sent`, `chat_reply_completed`, `chat_reply_failed`. Their properties are turn numbers, durations, booleans and short error codes.
- Chat text, typed input and assistant replies are never sent. Autocapture, heatmaps, dead-click and exception capture, surveys and network-payload recording are disabled, and a runtime guard drops any property that is not a number, boolean or short code.
- Query strings and fragments are stripped from every URL before sending.
- Session replay is off by default. If enabled, all text and all inputs are masked in the browser.

## Provider mode

`PROVIDER_MODE` chooses the adapters for outside providers. Leave it unset for the real ones.

`PROVIDER_MODE=fake` swaps in controllable stand-ins so the browser checks can run the actual app without a network. It is refused, with no fallback to either adapter, on any Vercel deployment and whenever `DATABASE_URL` is not a database on this machine. In fake mode only, `POST /api/test/providers` scripts what the next provider calls return (the classifier's outcomes; the tagging model's proposals, failures, and answers held until released; whether the email provider accepts or fails; whether Linear refuses an issue, times out after creating it, or is unavailable, and which status an issue has moved to) and reads back the emails the fake email provider accepted and the issues the fake Linear holds with every payload it was sent; everywhere else that route answers 404.

### Live checks

```bash
npm run test:live
```

Opt-in, and never part of the other runs: this calls the real providers with the keys in `.env.local`. So far it covers the classifier only. It plays both scenarios and direct complaints through storage and the real classifier, prints each outcome and reason, and removes the conversations it created.

The live checks assert one prompt when a complete review arrives, none for a neutral follow-up, and one when a correction begins after an incomplete review. A direct complaint should refer to the existing task. The model may classify a final corrected answer as finished work or a further correction. Neither should produce a duplicate invitation.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Local development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` |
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
  started after the response (`after` from `next/server`). An attempt that
  fails is retried: five attempts in all, waits doubling from 30 seconds, then
  failed. There is no scheduler: due jobs are started whenever the Inbox or a
  triage card is used, and a staff member can retry a failed job from the
  card. Two runners never start the same job (`FOR UPDATE SKIP LOCKED`); an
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
  completed: Completed; cancelled and duplicate move nothing). Internal
  comments, internal upvotes and escalation reasons never enter a draft or an
  issue. The port (`port.ts`) has a real adapter (`linear-api.ts`, plain
  `fetch` against Linear's GraphQL API) and a controllable fake. Automated tests use a stubbed GraphQL transport and the fake provider. The live check used disposable issues in the personal demo project. See [Provider mode](#provider-mode).
- `lib/tags/` — a report's tags. Each new report gets a job that asks AI
  which tags from a small seeded list (`lib/tags/catalog.mjs`, written by
  `npm run db:seed`) fit it, with a reason each. Proposals are stored apart
  from tags (`tag_proposals` and `report_tags`): nothing is a tag until a
  triager or product owner approves it on the triage card. They can also
  dismiss a proposal and add or remove tags by hand, whatever the job is
  doing. A later AI run never changes what a staff member decided. **The real
  tagging adapter (`lib/ai/openai-tagger.ts`) has not been run against
  OpenAI; only the fake has been exercised.**
- `lib/groups/` — feedback groups. Each new report also gets a job that
  shows AI the report and every existing group, and asks for an existing
  group, a new one, or standing alone, with a reason and any likely
  duplicate. Its answer is stored apart from what staff decide
  (`group_proposals`, and `report_groupings` for decisions): nothing is in a
  group, and no report stands alone, until a triager or product owner says
  so. The group review at `/inbox/groups` lists every original report under
  its proposed group; the link opens the report over the review, and the
  separate checkbox holds a report back when the group is approved. A held
  report stays listed as held for review, and a later AI run leaves it and
  every approved membership alone. Counts (`getGroupCounts`,
  `listApprovedGroups`, `listStandAloneReports`) read staff decisions only:
  reports, distinct firms and those firms' summed monthly recurring revenue.
  A firm with several reports counts once, a report with no firm counts for
  none, and internal upvotes are no part of them. **The real grouping
  adapter (`lib/ai/openai-grouper.ts`) has not been run against OpenAI; only
  the fake, which answers as scripted, has been exercised, so nothing yet
  shows how the model partitions the eleven Word reports.** Two runners
  asking the model at once do not see each other's new groups.
- `lib/assessment/` — the evidence version rule. A report's evidence version
  increases when a comment arrives, and the comment writes a reassessment job
  in the same transaction. A job reads the version before the evidence and
  its result is stored only if the version is still current
  (`storeIfEvidenceCurrent`); a result computed from older evidence is
  discarded. A reassessment replaces only proposals nobody has decided. It is
  still one report.
- `lib/receipts/` and `lib/email/` — receipts. Creating a report queues its
  one receipt (a `receipts` row, unique per report, and a `send_receipt` job)
  in the same transaction; a comment, a reassessment or a retry never queues
  another. The receipt is thanks, the reference and a `mailto:` link that
  starts an email citing it (`lib/receipts/content.ts`); it never repeats the
  feedback or anything internal. Its only recipient is `TEST_INBOX_EMAIL`.
  The triage card shows its state: queued, accepted by provider, delivered to
  mail server, bounced, failed, or not sent (a setting it needs is missing).
  Delivered and bounced are written only by the provider's signed webhook,
  `POST /api/webhooks/email`, the one route outside the access gate
  ([ADR 0003](docs/adr/0003-production-relies-on-the-app-access-gate.md)): it
  checks the signature, answers with no body, and ignores event types it has
  no handler for (`lib/email/webhook-events.ts` lists them). "Delivered"
  means the recipient's mail server took the message; nothing in the app says
  it reached an inbox. **The real email adapter (`lib/email/resend-sender.ts`)
  and the webhook signature check (`lib/email/resend-webhook.ts`) have not
  been run against Resend: no account exists yet, no email has been sent, and
  what they assume about Resend's API is listed at the top of each file. Only
  the fake provider and a stubbed `fetch` have been exercised.**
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
  or DMARC result. **None of this has been run against Resend. The route
  tests use fixtures constructed from Resend's documentation, not captured
  payloads (`lib/inbound/fixtures/README.md`); the event name, its fields, the
  fetch endpoint and whether the managed inbound address works without a
  verified domain are all unverified. Inbound email against a deployed app is
  a manual check still to be done and recorded here.**
- `app/api/chat/route.ts` — the Node.js route. Wires the environment and the
  agent into the handler.
- `lib/chat/handler.ts` — validates the request, checks configuration, runs the
  assistant and streams its reply as plain text. Failures before the first
  text chunk come back as JSON `{ "error": { "code", "message" } }`
  (`unauthorized` 401, `access_locked` / `missing_config` 503, `invalid_request` 400,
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
| Deployment Protection | Vercel Authentication on all deployments, so only signed-in team members reach any URL |
| Environment variables: Production and Preview | `OPENAI_API_KEY` (mark Sensitive), `DEMO_ACCESS_CODE` (mark Sensitive) |
| Environment variables: optional | `OPENAI_DEFAULT_MODEL`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`, `NEXT_PUBLIC_POSTHOG_SESSION_REPLAY` |

Two layers protect a deployment: Vercel Authentication in front of every URL,
and the app's own access gate behind it. A deployment with no
`DEMO_ACCESS_CODE` is locked, and one with no `OPENAI_API_KEY` reports that it
is not configured; neither state can spend a key.

`NEXT_PUBLIC_*` values are compiled into the browser bundle, so redeploy after
changing them.

`.vercelignore` is an allowlist. Deployments made from a local checkout upload
only `app/`, `components/`, `lib/`, `public/`, `instrumentation-client.ts`,
the Next.js and TypeScript config, and the package manifests. Env files,
tests, `.claude/`, `.scratch/`, `docs/` and the Markdown notes are never
uploaded. The chat route runs on the Node.js runtime with a 60-second maximum
duration.
