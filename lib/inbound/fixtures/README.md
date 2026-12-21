# Inbound email fixtures

**Constructed from documentation, not captured.** No live call, account or
real email was approved when these were written, so neither file has ever
been produced by Resend. They follow the example payloads in Resend's public
documentation as read on 2026-12-20:

- `constructed-email-received-event.json`: the body of the `email.received`
  webhook event ("Receiving emails" guide). Metadata only: no body.
- `constructed-received-email.json`: the answer of
  `GET https://api.resend.com/emails/receiving/<email id>`
  ("Retrieve received email" API reference).

All addresses are on reserved `.example` domains. The spec asks for route
tests on a saved real payload: that stays open until a captured event and a
captured API answer replace these two files. When they do, keep the same file
shapes, remove "constructed" from the names, and rerun
`lib/inbound/webhook.db.test.ts` and `lib/email/resend-reader.test.ts`.
