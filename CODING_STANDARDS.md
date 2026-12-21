# Coding standards

Read at **review**, against a diff. Each rule names the source that makes the promise; when the diff and the source disagree, report it and say which one should change. Mechanical rules belong in a lint rule or a test, so this file holds judgement calls only.

## Sources of truth

- [GLOSSARY.md](GLOSSARY.md): what each domain term guarantees.
- [docs/adr/](docs/adr/): decisions and their consequences.
- [README.md](README.md): what the app tells its readers it does.

A change that alters behaviour described in one of these updates that source in the same commit.

## Access

- Every page, route and server action checks the access code and the persona itself on the server. Production has no outer layer ([ADR 0003](docs/adr/0003-production-relies-on-the-app-access-gate.md)), and the check fails closed when no code is configured.
- Each persona reaches only what the README's persona table gives it. Attorney surfaces refuse staff personas and staff surfaces refuse the attorney ([ADR 0001](docs/adr/0001-demo-personas-behind-one-access-code.md)).
- The email webhook is the one route outside the access code. It requires a valid provider signature and returns no report data.
- Documentation describes Vercel Authentication as covering previews only.

## Reports and evidence

- A **report** and its submitted comment are kept as sent. A **follow-up** links to the original and leaves it unchanged.
- An AI result is kept only when it was computed from the report's current **evidence version**.
- A report and the jobs it causes are written in one transaction, and the report stays available for manual triage while a job is pending, retrying or failed ([ADR 0002](docs/adr/0002-postgres-jobs-table-for-background-work.md)). Each kind of job can be retried by hand.
- A report gets one **receipt**, which never repeats the attorney's feedback.

## Staff decisions

- AI output is a proposal. A **tag**, a group membership or an **urgency flag** takes effect, or is cleared, only by a staff action, and a later AI run leaves staff decisions alone, including a report held out of a group.
- Inbox and Kanban show the same active **work items**, and a report enters both when it arrives.
- A **feedback group** has two or more reports. Approving it acknowledges every included report. A report keeps its **Linear issue** link when it joins or leaves a group.
- Every mutation of the same thing goes through the same rule. An older route that skips newer staff logic is a finding.
- Firms are counted once across a report, its follow-ups and its group. **Internal upvotes** leave customer demand counts unchanged.

## Privacy and providers

- Model calls made anywhere, including background jobs, run with tracing disabled.
- Analytics sends only the explicit events the README lists, with numbers, booleans and short codes as properties. Session replay masks all text and inputs.
- Secrets are read on the server only. The browser receives booleans.
- **Internal comments** and staff activity stay out of receipts and anything customer-facing.
- With `PROVIDER_MODE=fake`, no code path reaches a real provider, whatever keys are present.

## Tests

- Each screen has one check that starts from raw seeded reports, with no decision prepared in SQL.
- A browser check asserts what the person sees, not only the response.
- A check that changes shared test data restores it in a `finally` path.

## Language

Names in code, tests and copy use the glossary's terms and skip the ones it lists under _Avoid_.
