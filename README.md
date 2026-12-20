# in-stride-feedback

A demo chat for attorneys: a legal research assistant that works only with
fictional cases, statutes and parties. Feedback and triage features (see
[GLOSSARY.md](GLOSSARY.md)) are not built yet.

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
npm run test:db
```

| Command | What it does |
| --- | --- |
| `npm run db:up` | Starts the local database and waits until it is healthy. Safe to repeat. |
| `npm run db:down` | Stops the container. Data stays in the volume. |
| `npm run db:migrate` | Applies any migrations in `drizzle/` that have not run yet. Safe to repeat. |
| `npm run db:generate` | After editing `lib/db/schema.ts`, writes a new SQL migration into `drizzle/`. Commit it. |
| `npm run test:db` | Runs the persistence tests against the real database in `DATABASE_URL`. They remove only the rows they create. |

To run the database tests against a throwaway database instead of the development one (for example from a second checkout), name it and prepare it first; the name must end in `_test`:

```bash
TEST_DATABASE_NAME=in_stride_feedback_scratch_test npm run db:test:prepare
```

```bash
TEST_DATABASE_NAME=in_stride_feedback_scratch_test npm run test:db
```

Migrations are plain SQL files checked in under `drizzle/`. Nothing runs them automatically; a deployed database needs `npm run db:migrate` run against it deliberately.

What is persisted so far (`lib/reports/store.ts`, table `reports`): an Esquire rating becomes one report with a stable reference such as `ESQ-7K2M9QXD`. The client sends a submission key with the rating; retrying with the same key returns the same report and creates nothing. An optional comment added later is stored on that same report.

The feedback form in Esquire (the Feedback button, top right) uses this: one click on a rating saves a report through `POST /api/reports`, and a reload reads it back through `GET /api/reports`. Both sit behind the access gate. The comment has no page yet.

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

## Analytics

Analytics is optional and off unless `NEXT_PUBLIC_POSTHOG_KEY` is set. When on (`instrumentation-client.ts`, `lib/analytics/events.ts`):

- Only explicit events are sent: `$pageview`, `demo_access_granted`, `chat_message_sent`, `chat_reply_completed`, `chat_reply_failed`. Their properties are turn numbers, durations, booleans and short error codes.
- Chat text, typed input and assistant replies are never sent. Autocapture, heatmaps, dead-click and exception capture, surveys and network-payload recording are disabled, and a runtime guard drops any property that is not a number, boolean or short code.
- Query strings and fragments are stripped from every URL before sending.
- Session replay is off by default. If enabled, all text and all inputs are masked in the browser.

## Provider mode

`PROVIDER_MODE` chooses the adapters for outside providers. Leave it unset for the real ones.

`PROVIDER_MODE=fake` swaps in controllable stand-ins so the browser checks can run the actual app without a network. It is refused, with no fallback to either adapter, on any Vercel deployment and whenever `DATABASE_URL` is not a database on this machine. In fake mode only, `POST /api/test/providers` scripts what the next provider calls return; everywhere else that route answers 404.

### Live checks

```bash
npm run test:live
```

Opt-in, and never part of the other runs: this calls the real providers with the keys in `.env.local`. So far it covers the classifier only. It plays both scenarios through storage and the real classifier, prints each outcome and reason, and removes the conversations it created.

Observed on 2026-12-20, three runs, same result each time: the complete review was classified complete work on its first turn (one prompt) and `none` on the follow-up; the missed-files review was classified incomplete work (no prompt), then correction begun (the prompt), then complete work on the same task (no second prompt). Three runs are not a benchmark, and free conversation has not been checked.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Local development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest: access gate, chat and report endpoints, analytics privacy guards (no network, no key, no database) |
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
- `lib/ai/` — the classifier interface, its real adapter (OpenAI, structured
  output) and a controllable fake. See [Provider mode](#provider-mode).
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
