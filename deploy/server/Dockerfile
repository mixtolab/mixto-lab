# Imagen de Mixto Lab para el modo servidor. Se construye desde la raíz del repositorio:
#   docker build -f deploy/server/Dockerfile .
#
# Una sola imagen sirve para la app, la migración y el programador; cambia el comando.
# - app:          node apps/web/server.js
# - migración:    node ops/migrate.mjs
# - programador:  node ops/scheduler.mjs
# - enlace para cambiar una contraseña, a mano: node ops/reset-link.mjs <correo>
# - comprobar la configuración antes de actualizar: node ops/check-config.mjs
#
# NODE_IMAGE permite usar una copia de la imagen base desde un registro propio (o una con la
# autoridad de certificados de la red de la instalación). Por defecto, la oficial de Node 24.
ARG NODE_IMAGE=node:24.22.3-bookworm-slim
ARG MIXTO_VERSION=0.0.0

FROM ${NODE_IMAGE} AS build
ARG MIXTO_VERSION
WORKDIR /src
ENV CI=true NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 MIXTO_VERSION=${MIXTO_VERSION}
RUN corepack enable
# Primero se descargan los paquetes del lockfile al almacén local de pnpm, sin listar las
# carpetas del workspace: agregar un conector nuevo no obliga a tocar este archivo.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# `pnpm fetch` lee `patchedDependencies` y necesita los archivos de los parches (ADR 0218): sin
# ellos sale con ERR_PNPM_PATCH_NOT_FOUND.
COPY patches ./patches
RUN pnpm fetch
# `COPY . .` trae también `.pnpmfile.cjs` y `scripts/connectors-installed.cjs`: con ellos la app
# lleva todos los conectores de packages/connector-* (ADR 0081). `pnpm fetch` no los necesita
# (solo lee el lockfile); `pnpm install --frozen-lockfile` sí los corre y falla si no calzan.
COPY . .
RUN pnpm install --frozen-lockfile --offline
# La imagen se arma sin los widgets de prueba (ADR 0166): la variable va en 0 aquí, aunque la imagen
# base trajera otra cosa, y el armado se revisa antes de seguir. Si trae uno, la imagen no se arma.
# Los tipos no se revisan aquí: CI ya los revisó en este código, y repetirlo sube la memoria del
# armado de 2,2 a 3,5 GB, con lo que no cabía en un Docker de 4 GB (ADR 0260).
RUN MIXTO_BUILD_TEST_WIDGETS=0 MIXTO_BUILD_SKIP_TYPECHECK=1 pnpm --filter @mixto/web build \
 && node scripts/widgets-de-prueba-en-armado.mjs apps/web/.next \
 && pnpm --filter @mixto/web build:ops \
 && pnpm --filter @mixto/db build:migrate \
 && pnpm sbom --version "${MIXTO_VERSION}" --out /src/sbom.cdx.json

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
# La app armada como servidor autónomo, con solo lo que usa.
COPY --from=build --chown=node:node /src/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /src/apps/web/.next/static ./apps/web/.next/static
# Ahí va la letra de fábrica, y su licencia tiene que acompañarla (SIL OFL, ADR 0144). Una carpeta
# por letra; `deploy/dockerfile.test.mjs` exige una línea como esta por cada letra de la app.
COPY --from=build --chown=node:node /src/apps/web/src/fonts/outfit/OFL.txt ./licenses/fonts/outfit/OFL.txt
COPY --from=build --chown=node:node /src/apps/web/src/fonts/geist/OFL.txt ./licenses/fonts/geist/OFL.txt
COPY --from=build --chown=node:node /src/apps/web/src/licenses/gr8/LICENSE.txt ./licenses/gr8/LICENSE.txt
# La migración en un solo archivo, con sus migraciones al lado (la busca en ../drizzle).
COPY --from=build --chown=node:node /src/packages/db/dist/migrate.mjs ./ops/migrate.mjs
COPY --from=build --chown=node:node /src/packages/db/drizzle ./drizzle
COPY --from=build --chown=node:node /src/deploy/scheduler.mjs ./ops/scheduler.mjs
COPY --from=build --chown=node:node /src/deploy/llamado-directo.mjs ./ops/llamado-directo.mjs
# Comandos de quien opera, cada uno en un solo archivo.
COPY --from=build --chown=node:node /src/apps/web/dist/reset-link.mjs ./ops/reset-link.mjs
COPY --from=build --chown=node:node /src/apps/web/dist/check-config.mjs ./ops/check-config.mjs
# Lista de componentes (SBOM CycloneDX 1.5) generada con las dependencias exactas de esta imagen.
COPY --from=build --chown=node:node /src/sbom.cdx.json ./sbom.cdx.json
# Carpeta de archivos de la instalación. Un volumen nuevo montado aquí toma este dueño.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/web/server.js"]
