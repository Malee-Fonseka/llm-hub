# Connector image (docs/guides/connect-pc.md). Build context: the repository root, e.g.
#   docker compose -f infra/node/docker-compose.yml build
# Ignore rules: apps/connector/Dockerfile.dockerignore (an allowlist; no secrets reach the build).

# Images are pinned by digest: a tag can be moved to other content (SECURITY §12). Change both lines together.

# --- build: install the connector's dependencies and bundle it into one file ---
FROM node:26-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b AS build
WORKDIR /repo
# Node 25+ no longer ships corepack; install the pnpm version package.json pins.
RUN npm install --global --no-fund --no-audit pnpm@12.18.0

# Manifests first, so the dependency layer stays cached while sources change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/connector/package.json apps/connector/
RUN pnpm install --frozen-lockfile --filter "@llm-hub/connector..."

COPY tsconfig.base.json ./
COPY packages/protocol/src packages/protocol/src
COPY apps/connector/src apps/connector/src
COPY apps/connector/page apps/connector/page
RUN pnpm --filter @llm-hub/connector build

# --- runtime: Node, the bundle and the files of the local page only (no pnpm, no node_modules, no sources) ---
FROM node:26-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b
# The history of the PC (DATA_MODEL "History on the PC"). A new volume takes over the owner of this folder.
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production HISTORY_FILE=/data/history.db
WORKDIR /app
COPY --from=build --chown=root:root /repo/apps/connector/dist/main.cjs dist/main.cjs
COPY --from=build --chown=root:root /repo/apps/connector/dist/page dist/page
USER node
CMD ["node", "dist/main.cjs"]
