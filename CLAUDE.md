# In Stride Feedback

## Before any work

Read the [working constraints](docs/agents/constraints.md): secrets, local data, external actions, parallel work, the definition of ready and cleanup.

## Review

When reviewing a diff, apply the [coding standards](CODING_STANDARDS.md).

## Agent skills

### Issue tracker

Track implementation specs and tickets as local Markdown in `.scratch/`. See [issue tracker](docs/agents/issue-tracker.md). The product’s Linear integration handles work approved by a product owner in the demo. Keep development tickets separate.

### Triage labels

Use the [default five labels](docs/agents/triage-labels.md) for development tickets. These labels are independent of customer feedback tags.

### Domain docs

Use the shared [glossary](GLOSSARY.md) and keep architecture decisions in `docs/adr/` as needed. See [domain conventions](docs/agents/domain.md).

## Local installation

The project includes the 27 skills listed in [Matt Pocock’s Claude plugin manifest](https://github.com/mattpocock/skills/blob/6634aff3416b6cd9cc6ac825ab68349096ff35eb/.claude-plugin/plugin.json), version 1.3.2. The [license](.claude/skills/LICENSE) accompanies the local copies.
