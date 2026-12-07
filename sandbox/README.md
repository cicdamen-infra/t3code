# sandbox/ — agent sandbox image (fork-only)

**Why this folder exists:** this fork builds the container image that runs in the homelab's agent sandboxes
(k3s + gVisor, managed from `cicdamen-infra/homelab-k3s`). Each sandbox runs a T3 Code server that the T3 app on
phone/Mac connects to, with Claude Code and a dev toolchain next to it. The image is built from this repo so the
server version always matches the source we run, including any fork changes.

It lives on the `custom` branch only. `main` stays a clean mirror of upstream (`pingdotgg/t3code`), so syncing
upstream never conflicts with these files.

## What is in it

| File | What it does |
|---|---|
| `Dockerfile` | Two stages. **Build:** installs only the server, web client and build scripts from the monorepo and builds `apps/server/dist` (server + web UI). **Runtime:** slim Node image with the built server as the `t3` command, plus the tools an agent needs. |
| `../.github/workflows/sandbox-image.yml` | Builds and pushes `ghcr.io/cicdamen-infra/t3-agent`. Push to `custom` → tag `custom-<sha12>`, and the moving tag `custom` points to it; manual dispatch builds any ref → `<ref>-<sha12>`. |
| `../renovate.json` | Opens PRs for the version pins in this folder and the workflow — nothing else in the monorepo. |

Tools in the runtime image, and why:
- **Node + pnpm**: T3 itself, and Next.js-style projects. Versions follow upstream's `package.json` (`engines`, `packageManager`).
- **Claude Code**: the agent. Auto-updater disabled; the version is pinned here and bumped through Renovate.
- **git, gh**: clone/push over HTTPS with the sandbox's `GH_TOKEN` (no SSH: egress is port 443 only).
- **python3 + uv**: Python projects.
- **mise**: per-project tool versions from a repo's `.mise.toml`, installed into `$HOME` on the workspace disk. Avoids
  rebuilding this image for project-specific tools.
- **ripgrep, fd, jq, build-essential**: search and native module builds that agents use constantly.

The image runs as non-root user `agent` (uid 1000) and contains no secrets; the GHCR package is public.

## Versions

Every version is pinned: base images by digest, tools by version. Downloaded binaries (gh, mise) are checked against
the checksum file of their release. Renovate bumps the `# renovate:`-annotated `ARG`s after a 3-day waiting period.

## After a build

Renovate in `homelab-k3s` sees the `custom` tag move and opens a PR with the new digest. Merge it when no agent
session is running: Argo syncs and its `roll-sandboxes` hook recreates the sandbox pods, which ends running sessions.
Manual fallback: `scripts/bump-image.sh` (pins the newest build by digest) → commit → push.

## Fork changes to the T3 source

Keep these when syncing upstream into `custom`. Check that each still applies.

| Change | Why |
|---|---|
| `apps/server/src/startupAccess.ts`: `T3_HEADLESS_PAIRING=off` makes `t3 serve` issue and print no startup pairing token (as when the background service runs it) | In a pod, stdout is the log, so the one-time admin pairing token ended up readable by anyone with `kubectl logs`. Devices pair with `t3 pair` via `scripts/pair.sh` instead, which prints the token only to that terminal. Test: `startupAccess.test.ts`. |
