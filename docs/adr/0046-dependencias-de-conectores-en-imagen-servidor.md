# 0046. Dependencias de los conectores en la imagen del modo servidor

Fecha: 2026-11-19. Estado: aceptada, revisada (frontera F1-1). Arreglo (hallazgo 13 de la revisión
de F1 tarea 20). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

`deploy/server/Dockerfile` copiaba a mano solo siete archivos `package.json` (`apps/web` y seis
paquetes de `packages/`) antes de correr `pnpm install --frozen-lockfile`. Al construirse la imagen
del modo servidor (`docker build -f deploy/server/Dockerfile .`), `pnpm` veía solo 8 de los 14
proyectos del workspace y dejaba fuera a `@mixto/query`, los cuatro conectores instalados
(`connector-api`, `connector-bigquery`, `connector-files`, `connector-postgres`) y la plantilla.

Al correr `pnpm --filter @mixto/web build` (`next build` con Turbopack), el armado fallaba con 40
errores `Module not found`:

- `Can't resolve '@mixto/connectors'` (23 veces, en los cuatro conectores y en `@mixto/query`).
- `Can't resolve '@mixto/core'` (15 veces, en los conectores y en `@mixto/query`).
- `Can't resolve 'pg'` y `Can't resolve 'pg-cursor'` (en `packages/connector-postgres`).

El conector de la bodega (`@mixto/connector-bigquery`) no tiene librería externa de la fuente
(habla HTTP directo sobre `context.network.fetch`, ADR 0035), pero fallaba igual por no tener
enlazados `@mixto/connectors` ni `@mixto/core`.

## Decisión

1. **Descargar el lockfile completo con `pnpm fetch` antes de copiar el código** (`deploy/server/Dockerfile`):
   - Se copian solo `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` y `.npmrc`, y se corre
     `RUN pnpm fetch`. `pnpm fetch` lee únicamente el lockfile y llena el almacén local de pnpm con
     todas las dependencias del monorepo (sin conocer ni listar las carpetas del workspace).
   - Luego se copia el repositorio (`COPY . .`) y se corre
     `RUN pnpm install --frozen-lockfile --offline`, que enlaza los 14 proyectos del workspace
     (incluidos todos los conectores) y sus dependencias propias desde el almacén local en menos
     de un segundo, sin volver a bajar paquetes.
   - Se descartó copiar cada `package.json` a mano (obligaría a tocar el `Dockerfile` cada vez que
     se agrega un conector, rompiendo el criterio de la tarea 27 / otro cambio) y también usar
     `# syntax=docker/dockerfile:1` con `COPY --parents` (obliga a descargar la imagen del
     intérprete de sintaxis desde Docker Hub, lo que rompe instalaciones con registro propio o con
     límite de descargas, ADR 0016).
2. **Prueba rápida de la estructura del Dockerfile** (`deploy/dockerfile.test.mjs`, propuesta):
   corre dentro de `pnpm test` y del trabajo `agnostic` sin necesidad de Docker. Exige que el
   `Dockerfile` no liste `package.json` por carpeta, no use `# syntax=`, y mantenga el orden
   `pnpm fetch` -> `COPY . .` -> `pnpm install --frozen-lockfile --offline`.
3. **Prueba real de la imagen del modo servidor con todos los conectores**
   (`deploy/server/image-connectors.test.mjs` y guion `pnpm test:server-image`, propuesta):
   construye la imagen desde `deploy/server/Dockerfile`, levanta un Postgres temporal y un
   servidor HTTP mínimo en la misma red Docker (usando la propia imagen recién construida, sin
   bajar imágenes extra de Node), corre `node ops/migrate.mjs` de la imagen, arranca el servidor
   autónomo y verifica que cada conector que anuncia `GET /api/w/<slug>/connectors` esté cubierto y
   funcione dentro del contenedor:
   - `postgres`: prueba de conexión, alta y consulta real (`SELECT`) contra Postgres (ejercita
     `pg` y `pg-cursor`).
   - `http-json`: prueba de conexión, alta y reprueba guardada contra el servicio HTTP local.
   - `bigquery`: no existe una bodega real local, así que se levanta un servidor HTTP que habla el
     protocolo REST de la bodega en la misma red Docker; la prueba genera una llave RSA en
     memoria, firma el JWT, intercambia la ficha, prueba la conexión y ejecuta una consulta real
     (`SELECT 42 AS n`) dentro de la imagen.
   - `files`: prueba de conexión, alta, subida de un CSV al almacén en disco (`/data/files`), carga
     al almacén de materialización y consulta SQL sobre la tabla cargada.
   - Si se instala un conector nuevo sin agregar su caso en esta prueba, la primera comprobación
     falla nombrándolo.

## Lo que cuesta

- `pnpm fetch` se repite solo cuando cambia `package.json`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml` o `.npmrc`. Al cambiar solo código fuente,
  `pnpm install --frozen-lockfile --offline` vuelve a enlazar desde el almacén local (~0,5 s), en
  lugar de saltar esa capa por completo.
- `pnpm test:server-image` necesita Docker en la máquina y no corre en `pnpm test` por defecto (el
  trabajo `agnostic` del CI no usa Docker).

## Para las tareas que siguen

- **F1 tarea 27 (descubrimiento automático de conectores):** sumar un conector nuevo ya no
  exige tocar `deploy/server/Dockerfile`. Cuando un conector nuevo se instale en la app,
  `deploy/server/image-connectors.test.mjs` avisará si falta su caso de prueba contra la imagen.
- **Control local y CI:** conviene decidir si `pnpm test:server-image` entra como paso propio en
  `~/.mixto/ci-local.sh` y en `.github/workflows/ci.yml` cuando vuelva GitHub Actions (queda
  anotado como propuesta abierta en el PR).
