# in-stride-feedback

A demo chat for attorneys: a legal research assistant that works only with
fictional cases, statutes and parties. Feedback and triage features (see
[GLOSSARY.md](GLOSSARY.md)) are not built yet.

Next.js App Router · Node.js · TypeScript · [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) (`@openai/agents`) on the server.

## Setup

Requires Node.js 20.9 or newer.

```bash
npm install
cp .env.example .env.local
```

Then edit `.env.local`:

| Variable | Where | Required | Purpose |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | server | yes | Key for the assistant. Use a personal development key; never a production or employer key. |
| `OPENAI_DEFAULT_MODEL` | server | no | Model override, read by the Agents SDK. Unset uses the SDK default. |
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

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Local development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest: access gate, chat endpoint with a stubbed assistant, analytics privacy guards (no network, no key) |

## How it works

- `components/chat/Chat.tsx` — the client UI. It holds the conversation in
  browser memory and sends the full history on every turn, so the server is
  stateless. Reloading the page clears the conversation.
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
