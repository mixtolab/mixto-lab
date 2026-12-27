# 0087. El caso de la imagen viaja con el conector, y la prueba corre cuando el cambio la afecta

Fecha: 2026-11-21. Estado: aceptada, revisada (frontera F1-2). Arreglo (nivel N2, frontera F1-2).
Toca `deploy/server/image-connectors.test.mjs`, `.github/workflows/ci.yml`, `scripts/new-connector.mjs`
y la carpeta de cada conector (fuera de `src/`, así que no es una ruta sensible).

## Contexto

La prueba de la imagen del modo servidor construye la imagen real, la levanta y comprueba que cada
conector instalado carga y abre una conexión. Tenía **escrita en el archivo** la lista de los cuatro
conectores y el caso de cada uno. Desde la tarea 27 (ADR 0081) sumar un conector solo cambia su
carpeta y el lockfile, pero esa prueba habría pedido tocar `deploy/` y el criterio "sumar un
conector no modifica nada fuera de su carpeta" (F1-2) no se habría cumplido. Además la prueba no
corría en ningún control: ni el CI ni el local.

## Decisión

- **El caso viaja con el conector**: `packages/connector-<id>/imagen/caso.mjs` (obligatorio) y
  `imagen/fuente-simulada.mjs` (opcional). Van fuera de `src/` porque no son código del producto: no
  se transpilan, no los ve la regla de rutas sensibles de `connector-*/src/` ni los tipos.
- **Se descubren como el registro**: `scripts/imagen-casos.mjs` usa `scripts/connectors-installed.cjs`,
  la misma regla de qué es un conector (ADR 0081). No hay lista en `deploy/`. Un conector instalado
  sin caso, un caso sin `connectorId` o `run`, o dos con el mismo `connectorId` hacen fallar la
  prueba con un mensaje que nombra al conector, antes de construir la imagen. Además se compara con
  lo que la imagen en marcha anuncia: un conector de la imagen sin caso, o un caso de uno que la
  imagen no trae, también falla.
- **Un contrato pequeño para el caso**: exporta `connectorId` (el `id` del manifiesto) y
  `run(ctx)`. `ctx` da `api` (la app, en el espacio de la prueba), `db` y `psql` (un Postgres
  temporal para sembrar) y `fuenteUrl(id)`. La fuente simulada es un módulo sin imports cuyo
  `default` atiende peticiones; la prueba junta las de todos los conectores en **un solo** servidor
  de mentira, que no sabe de ninguno, y cada una atiende bajo `/<id>/`. Los módulos viajan al
  contenedor en base64 por una variable de entorno y se cargan con `import("data:…")`: sin carpetas
  montadas, que no valen igual en todas las máquinas.
- **La plantilla trae el caso** y `pnpm connector:new` lo copia con el `id` cambiado. Trae el piso
  (la imagen lleva el conector y lo anuncia) y un `TODO` para llegar a abrir una conexión y leer. La
  prueba de creación de la plantilla comprueba que el conector nuevo trae su caso y que se descubre.
- **Cuándo corre la prueba lo decide un guion**: `scripts/imagen-afectada.mjs <base> <punta>` escribe
  `si` o `no`. Lo usan `ci.yml` (job `imagen`) y el control local. _Corregido (ADR 0093):_ la
  lista que traía este ADR (lo que fija dependencias, el registro de conectores y `packages/connector-*`)
  no era completa y dejó pasar un cambio que rompía la migración de la imagen. Hoy la lista va al
  revés: corre siempre salvo que todo lo cambiado sea documento, prueba, recorrido o código de
  `apps/web/src/` fuera de `ops/`. Ver el ADR 0093.
- **Ante la duda, `si`**: un commit que no existe, argumentos que faltan, un argumento que git leería
  como opción, un error del propio guion o cualquier salida que no sea exactamente `no`. El que lo
  llama corre la prueba salvo que lea `no`. _(Corregido, ADR 0093: el supuesto «la lista de archivos es
  completa» era falso; el guion ya no lo necesita.)_

## Para las tareas que siguen

- **El control local** (`~/.mixto/ci-local.sh`, fuera del repo) corre la prueba solo si
  `[ "$(node scripts/imagen-afectada.mjs "$base" "$punta" 2>/dev/null)" = "no" ] || node --test
  deploy/server/image-connectors.test.mjs`, con Docker, `base` el main de ese momento y `punta` la
  rama juntada.
- **La imagen se arma con `COPY . .`**: todo el repo la afecta. _Corregido (ADR 0093):_ ya no se
  dice que `pnpm build` y los recorridos cubren lo que la lista deja fuera; no es cierto para
  `build:migrate`, `build:ops` ni la salida `standalone`, que solo corre la imagen. Lo que queda fuera
  hoy es solo lo del ADR 0093 (documentos, pruebas, recorridos y `apps/web/src/` salvo `ops/`).
- **Un caso puede quedarse en el piso**: la plantilla deja un `TODO` y nada exige que el caso llegue
  a leer de la fuente. La guía (paso 9) dice que tiene que llegar; revisarlo queda en la revisión del
  conector. Un piso de más comprobaciones del que hoy se pide puede ir a la suite de conformidad.
- Un conector nuevo con fuente que no corre en un contenedor escribe `imagen/fuente-simulada.mjs`
  (sin imports); si necesita algo que el contrato de `ctx` no da, se suma a `ctx` en la prueba de la
  imagen y a la guía, no a un archivo suelto.
