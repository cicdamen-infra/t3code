@AGENTS.md

## Fork workflow

This clone is `cicdamen-infra/t3code`, a long-lived fork of `pingdotgg/t3code`. These rules override AGENTS.md and personal defaults where they conflict.

- `main` mirrors `upstream/main` exactly. Never commit, merge or open a PR into it; only fast-forward it from `upstream`.
- `custom` is the fork's default branch and holds every deviation. Create new branches and worktrees from `origin/custom`, not `main`.
- PRs target `custom` on `cicdamen-infra/t3code` (`gh pr create --repo cicdamen-infra/t3code --base custom`). Never open a PR against `pingdotgg/t3code` unless asked.
- Sync upstream by fast-forwarding `main` from `upstream/main`, then merging `main` into `custom` on its own branch and PR. Never rebase `custom`, since it is published.
- Keep deviations additive and small, and record any change to upstream behaviour as an ADR in `docs/adr/`, so upstream merge conflicts can be resolved with the reason at hand.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `cicdamen-infra/t3code` (via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: the glossary is `docs/internals/00_glossary.md`, ADRs go in `docs/adr/`. See `docs/agents/domain.md`.
