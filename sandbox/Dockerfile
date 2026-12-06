# syntax=docker/dockerfile:1.7
# T3 Code agent sandbox image: t3 server (built from this repo) + Claude Code + dev toolchain.
# Build from the repo root:  docker build -f sandbox/Dockerfile -t t3-agent .
# All versions are pinned; bump deliberately.

ARG NODE_IMAGE=node:26.13.1-trixie@sha256:f8e5d4bb28fa55c74f1345166a082a10b7c68f22304350c1ce0d18358ae94996
ARG NODE_SLIM_IMAGE=node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.13.13

# ---------------------------------------------------------------- build stage
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION=12.14.0
ENV CI=1 \
    T3CODE_TELEMETRY_CHANNEL=dev \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /src
COPY . .
# Only the server, the web client, build scripts and their workspace deps (skips mobile/desktop).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store \
      --filter "t3..." --filter "@t3tools/web..." --filter "@t3tools/scripts..." --filter "@t3tools/monorepo"
# apps/server/dist = server bundle + web client (dist/client).
RUN pnpm exec vp run --filter t3 build
# Production runtime tree for the server (externals such as node-pty, @ff-labs/*, @cursor/sdk).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter t3 deploy --prod --legacy --config.allow-unused-patches=true --store-dir /pnpm/store /out \
 && rm -rf /out/dist && cp -a apps/server/dist /out/dist \
 && find /out/dist -name '*.map' -delete

# -------------------------------------------------------------- runtime stage
FROM ${UV_IMAGE} AS uv
FROM ${NODE_SLIM_IMAGE}
ARG PNPM_VERSION=12.14.0
ARG CLAUDE_CODE_VERSION=2.1.337
ARG GH_VERSION=2.106.1
ARG MISE_VERSION=2026.12.2
ARG MISE_SHA256=62bd46c1de00bdb9f6907cad40317f0c0f27dd2df0e1633974a9fc6a156fc79d

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git git-lfs openssh-client gnupg \
      ripgrep fd-find jq less procps tini unzip xz-utils zip \
      build-essential pkg-config \
      python3 python3-venv python3-dev \
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \
 && rm -rf /var/lib/apt/lists/*

# GitHub CLI (pinned release tarball)
RUN curl -fsSL "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
      | tar -xz -C /tmp \
 && install -m 0755 "/tmp/gh_${GH_VERSION}_linux_amd64/bin/gh" /usr/local/bin/gh \
 && rm -rf /tmp/gh_*

# mise: per-project tool versions (.mise.toml); installs into $HOME on the workspace PVC
RUN curl -fsSL -o /tmp/mise.tar.gz "https://github.com/jdx/mise/releases/download/v${MISE_VERSION}/mise-v${MISE_VERSION}-linux-x64.tar.gz" \
 && echo "${MISE_SHA256}  /tmp/mise.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/mise.tar.gz -C /tmp \
 && install -m 0755 /tmp/mise/bin/mise /usr/local/bin/mise \
 && rm -rf /tmp/mise /tmp/mise.tar.gz

# uv / uvx for Python projects
COPY --from=uv /uv /uvx /usr/local/bin/

# pnpm (Next.js projects) and Claude Code
RUN npm install -g pnpm@${PNPM_VERSION} @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && npm cache clean --force

# t3 server
COPY --from=build /out /opt/t3
RUN printf '#!/bin/sh\nexec node /opt/t3/dist/bin.mjs "$@"\n' > /usr/local/bin/t3 \
 && chmod 0755 /usr/local/bin/t3

# Non-root user: reuse the base image's uid/gid 1000 as "agent".
RUN groupmod -n agent node \
 && usermod -l agent -d /home/agent -m -s /bin/bash node \
 && mkdir -p /workspace && chown agent:agent /workspace

USER agent
ENV HOME=/home/agent \
    T3_BASE_DIR=/workspace/.t3 \
    T3_PORT=3773 \
    NPM_CONFIG_PREFIX=/home/agent/.npm-global \
    PATH=/home/agent/.npm-global/bin:/home/agent/.local/bin:$PATH \
    UV_CACHE_DIR=/home/agent/.cache/uv \
    DISABLE_AUTOUPDATER=1
WORKDIR /workspace
EXPOSE 3773
ENTRYPOINT ["/usr/bin/tini", "--"]
# Bind to loopback: only the Tailscale sidecar (same pod network namespace) proxies to it.
CMD ["sh", "-c", "exec t3 serve --host 127.0.0.1 --port \"$T3_PORT\" --base-dir \"$T3_BASE_DIR\" --no-browser"]
