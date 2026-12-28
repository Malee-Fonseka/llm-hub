# The container path (ARCHITECTURE §9, docs/guides/deploy-container.md). Build context: the repository root, e.g.
#   docker compose -f infra/server/docker-compose.yml build
# Ignore rules: apps/server/Dockerfile.dockerignore (an allowlist; no secrets reach the build).

# Images are pinned by digest: a tag can be moved to other content (SECURITY §12). Change both lines together, and the
# connector's (apps/connector/Dockerfile).

# --- build: the program in one file, the web app and the migrations. They are the same for every processor, so this part
# always runs on the builder's own ---
FROM --platform=$BUILDPLATFORM node:26-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b AS build
WORKDIR /repo
# Node 25+ no longer ships corepack; install the pnpm version package.json pins.
RUN npm install --global --no-fund --no-audit pnpm@12.18.0

# Manifests first, so the dependency layer stays cached while sources change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/server/package.json apps/server/
# Of the Worker, only what its code uses: its tools for Cloudflare are large. The builder keeps downloads in a cache, for
# the next version or after a broken connection.
RUN --mount=type=cache,id=llm-hub-pnpm,target=/pnpm \
  export pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache \
  && pnpm install --frozen-lockfile --prod --filter @llm-hub/worker --filter @llm-hub/protocol \
  && pnpm install --frozen-lockfile --filter @llm-hub/server --filter @llm-hub/web

COPY tsconfig.base.json ./
COPY packages/protocol/src packages/protocol/src
COPY apps/web apps/web
COPY apps/worker/src apps/worker/src
COPY apps/worker/scripts apps/worker/scripts
COPY apps/worker/migrations apps/worker/migrations
COPY apps/server/build.mjs apps/server/
COPY apps/server/src apps/server/src
# Without the setting, pnpm would first install all that was left out above.
RUN export pnpm_config_verify_deps_before_run=false \
  && pnpm --filter @llm-hub/web build && pnpm --filter @llm-hub/server build
# The folders for the volumes. The last part runs no command, so it can be made for another processor.
RUN mkdir -p /volumes/data /volumes/backups

# --- runtime: Node and the built files only (no pnpm, no node_modules, no sources) ---
FROM node:26-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b
# Inside the container it listens on all addresses. Never publish this port: only the proxy may reach it (SECURITY §8).
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DATABASE_FILE=/data/llm-hub.db BACKUP_FOLDER=/backups
WORKDIR /app
# A new volume takes over the owner of its folder.
COPY --from=build --chown=node:node /volumes/ /
COPY --from=build --chown=root:root /repo/apps/server/dist dist
USER node
CMD ["node", "dist/main.cjs"]
