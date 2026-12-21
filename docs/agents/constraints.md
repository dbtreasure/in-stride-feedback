# Working constraints

Standing rules for any agent working in this repo. A request in the current conversation can narrow them. Widening one needs the owner's explicit approval for that action.

## Secrets and private material

- Leave `.env.local` and every real environment file unread and unprinted. Report a credential as present or missing, never by value.
- `.env.example` holds placeholders only.
- Keep `.scratch/`, private notes, logs, `.vercel/`, real environment files and local skills out of Git.
- Use personal demo accounts only.

## Local data

- The development database is the owner's. Migrate it or reset it only when asked.
- Run database tests on a throwaway database (`TEST_DATABASE_NAME`, ending in `_test`) and browser checks on their own port and database (`E2E_PORT`, `E2E_DATABASE_NAME`, ending in `_e2e`). See the README's Database section.
- Port 3000 is the owner's running app. Start anything else on another port.
- Touch only this project's Docker container.

## External actions

Each of these needs approval in the current conversation: push, deployment, hosted migration, a live provider call, sending email, creating or changing a Linear issue, any account or settings change.

- A new migration number is reported to the owner before it is committed.
- Tests use the fake providers. `npm run test:live` is opt-in.
- Live email goes to the designated test inbox only.
- A run that creates disposable external records removes them, including on failure, and lists anything left behind.

## Parallel work

- **One integration owner** merges into the shared branch. Everyone else delivers a branch.
- **Separate worktrees.** Each agent works in its own worktree on its own branch, and one path has one editor at a time.
- **Agreed interfaces first.** Before parallel work starts, write down the shapes both sides depend on: route payloads and status codes, exported function signatures, test ids, schema columns. A change to an agreed interface goes through the integration owner before anyone codes against it.
- Hold visual or layout changes that lack an approved mockup out of integration.

## Ready

A commit is ready when all three hold on the exact merged commit:

1. `npm run check` passes.
2. `npm run test:e2e` passes.
3. A raw-data walkthrough passes: start from freshly seeded reports with no prepared decisions, and follow one report from Esquire to the Inbox, the Kanban and its Linear draft in the browser.

Report each as run or not run, with the commit it ran on. A result from a branch before the merge, or from a subset of the suite, is named as such.

## Cleanup

On finishing, remove what you created and own: your worktree and branch once merged, throwaway databases, dev servers and background processes, disposable external records. Leave everything you did not create, and list anything you could not remove.
