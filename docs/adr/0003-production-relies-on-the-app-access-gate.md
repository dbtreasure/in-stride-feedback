# Production relies on the app's own access gate

Vercel Authentication protects preview deployments only. Production is protected by the app's shared access code, which fails closed when unconfigured. We chose this because reviewers have no Vercel login, and because the email provider's webhook must reach production from outside. The alternative, keeping Vercel Authentication everywhere and putting a bypass secret in the webhook URL, leaves a secret in request logs.

## Consequences

- The email webhook route is the only path exempt from the access code. It accepts nothing without a valid provider signature and must never return report data.
- Every other route and action must check the gate itself; there is no outer layer on production to catch an omission.
