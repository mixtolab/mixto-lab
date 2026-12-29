# Image of Mixto Lab for server mode. It is built from the repository root:
#   docker build -f deploy/server/Dockerfile .
#
# A single image serves the app, the migration and the scheduler; the command changes.
# - app:          node apps/web/server.js
# - migration:    node ops/migrate.mjs
# - scheduler:    node ops/scheduler.mjs
# - link to change a password, by hand: node ops/reset-link.mjs <email>
# - check the configuration before updating: node ops/check-config.mjs
#
# NODE_IMAGE lets you use a copy of the base image from your own registry (or one with the
# certificate authority of the installation's network). By default, Node 24's official one.
ARG NODE_IMAGE=node:24.22.3-bookworm-slim
ARG MIXTO_VERSION=0.0.0

FROM ${NODE_IMAGE} AS build
ARG MIXTO_VERSION
WORKDIR /src
ENV CI=true NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 MIXTO_VERSION=${MIXTO_VERSION}
RUN corepack enable
# First the lockfile's packages are downloaded to pnpm's local store, without listing the
# workspace folders: adding a new connector does not force anyone to touch this file.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# `pnpm fetch` reads `patchedDependencies` and needs the patch files (ADR 0218): without
# them it exits with ERR_PNPM_PATCH_NOT_FOUND.
COPY patches ./patches
RUN pnpm fetch
# `COPY . .` also brings `.pnpmfile.cjs` and `scripts/connectors-installed.cjs`: with them the app
# carries every connector of packages/connector-* (ADR 0081). `pnpm fetch` does not need them
# (it only reads the lockfile); `pnpm install --frozen-lockfile` does run them and fails if they do not match.
COPY . .
RUN pnpm install --frozen-lockfile --offline
# The image is built without the test widgets (ADR 0166): the variable is 0 here, even if the base
# image brought something else, and the build is checked before going on. If it carries one, the image is not built.
# Types are not checked here: CI already checked them on this code, and repeating it raises the memory of
# the build from 2.2 to 3.5 GB, with which it did not fit in a 4 GB Docker (ADR 0260).
RUN MIXTO_BUILD_TEST_WIDGETS=0 MIXTO_BUILD_SKIP_TYPECHECK=1 pnpm --filter @mixto/web build \
 && node scripts/test-widgets-in-build.mjs apps/web/.next \
 && pnpm --filter @mixto/web build:ops \
 && pnpm --filter @mixto/db build:migrate \
 && pnpm sbom --version "${MIXTO_VERSION}" --out /src/sbom.cdx.json

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
# The app built as a standalone server, with only what it uses.
COPY --from=build --chown=node:node /src/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /src/apps/web/.next/static ./apps/web/.next/static
# The factory typeface goes there, and its license has to go with it (SIL OFL, ADR 0144). One folder
# per typeface; `deploy/dockerfile.test.mjs` demands a line like this one for each of the app's typefaces.
COPY --from=build --chown=node:node /src/apps/web/src/fonts/outfit/OFL.txt ./licenses/fonts/outfit/OFL.txt
COPY --from=build --chown=node:node /src/apps/web/src/fonts/geist/OFL.txt ./licenses/fonts/geist/OFL.txt
COPY --from=build --chown=node:node /src/apps/web/src/licenses/gr8/LICENSE.txt ./licenses/gr8/LICENSE.txt
# The migration in a single file, with its migrations beside it (it looks for them in ../drizzle).
COPY --from=build --chown=node:node /src/packages/db/dist/migrate.mjs ./ops/migrate.mjs
COPY --from=build --chown=node:node /src/packages/db/drizzle ./drizzle
COPY --from=build --chown=node:node /src/deploy/scheduler.mjs ./ops/scheduler.mjs
COPY --from=build --chown=node:node /src/deploy/direct-call.mjs ./ops/direct-call.mjs
# The operator's commands, each in a single file.
COPY --from=build --chown=node:node /src/apps/web/dist/reset-link.mjs ./ops/reset-link.mjs
COPY --from=build --chown=node:node /src/apps/web/dist/check-config.mjs ./ops/check-config.mjs
# Component list (SBOM CycloneDX 1.5) generated with the exact dependencies of this image.
COPY --from=build --chown=node:node /src/sbom.cdx.json ./sbom.cdx.json
# Folder for the installation's files. A new volume mounted here takes this owner.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/web/server.js"]
