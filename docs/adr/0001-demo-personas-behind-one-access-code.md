# Demo personas behind one shared access code

The demo has no sign-in. One shared access code admits a visitor, who then acts as a seeded attorney, triager or product owner through a persona switcher. The chosen role lives in a signed cookie and every In Stride route and action checks it on the server. We chose this over a real identity provider because the take-home needs to show role-based authorization, not prove who the visitor is, and a provider would cost time and another account.

## Consequences

- Anyone holding the code can take any role. Nothing here may be presented as identity verification.
- Per-user ownership checks, which a receipt portal would need, are unproven and stay out of scope until real attorney sign-in exists.
