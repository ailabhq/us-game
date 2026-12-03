## Agent skills

### Issue tracker

GitHub Issues on ailabhq/us-game, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` plus `docs/adr/`. See `docs/agents/domain.md`.

### Merging

Merge a PR with `python3 scripts/land.py <pr>`, never `gh pr merge`: it waits for `ci` at the head SHA and refuses a PR that changes a one-way path. See `docs/agents/drive.md`, "Land a PR".
