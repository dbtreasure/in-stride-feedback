# Background work runs from a Postgres jobs table

AI proposals, receipts and other slow or fallible work are rows in a jobs table, written in the same transaction as the report that causes them. A job starts after the response is sent, retries with backoff up to a cap whenever the inbox is used, and can be retried by hand. We chose this over a queue service because it adds no account or infrastructure and makes "the report exists, the work is pending" a single consistent fact.

## Considered options

- A hosted queue (Inngest, QStash, Vercel Queues): timely retries without a visitor, at the cost of a new service and setup time.

## Consequences

- Retries only run while someone is using the app; there is no scheduler.
- A report never waits on a job. It is available for manual triage whether its jobs are pending, retrying or failed.
