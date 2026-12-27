# 0049. Cadena de dependencias en el control (S4)

Fecha: 2026-11-19. Estado: aceptada, revisada (frontera F1-1). Arreglo (línea S4 del
registro interno y requisito `DE-01` de `docs/seguridad/lista-de-control.md`). Lo marcado
como propuesta no estaba pedido por el plan.

## Qué pasaba

El repositorio ya usaba `pnpm-lock.yaml` y `pnpm install --frozen-lockfile` en `.github/workflows/ci.yml`
y `deploy/server/Dockerfile`, pero la cadena de dependencias tenía cuatro huecos abiertos (anotados en
el registro interno, `DE-01`):

1. En los `package.json` del monorepo, 39 dependencias externas usaban rangos (`^`) y solo 6 estaban
   fijadas a una versión exacta.
2. Ningún paso del control revisaba fallas conocidas en dependencias directas ni transitivas, ni
   existía política de umbral, plazos de corrección o manejo de excepciones con vencimiento.
3. Ningún paso revisaba las licencias de las dependencias instaladas frente a la licencia de Mixto Lab
   (ADR 0002).
4. No existía generación de lista de componentes (SBOM) por versión.

## Decisión

### 1. Versiones fijadas

No basta con confiar solo en `pnpm-lock.yaml`:

- **Todas las dependencias externas** de todos los `package.json` del monorepo (raíz, `apps/*` y
  `packages/*`, en `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies` y
  `overrides`) deben declarar una **versión SemVer exacta** (sin `^`, `~`, `*`, `latest`, rangos ni
  URLs sin fijar). Solo las referencias internas `@mixto/*` usan `workspace:*`.
- `packageManager` en `package.json` raíz lleva versión exacta (`pnpm@10.28.0`).
- **Propuesta:** `.npmrc` fija `save-exact=true` para que `pnpm add` escriba versiones exactas por
  defecto.
- Se mantiene `pnpm-lock.yaml` como verdad de todo el árbol (directas y transitivas, con hashes de
  integridad SHA-512) y `--frozen-lockfile` en el control y en `deploy/server/Dockerfile`.
- `pnpm check:supply` (y las pruebas de guiones) comprueban esta regla en cada cambio y fallan si
  aparece cualquier rango.

### 2. Fallas conocidas: umbral, plazos, excepciones y comportamiento sin red

El comando `pnpm check:supply` (`scripts/check-supply.mjs`) ejecuta `pnpm audit --json`, que cubre
todas las dependencias directas y transitivas del monorepo.

- **Umbral de bloqueo:** **alta (`high`) y crítica (`critical`)**, además de cualquier gravedad
  desconocida (fallo cerrado). El umbral sale de la política de riesgo —evitar bloqueos por avisos
  de herramientas de desarrollo sin impacto en producción— y no se sube para que `main` pase.
- **Plazos máximos de corrección por gravedad:**

| Gravedad              | Efecto en el control | Plazo de corrección | Excepción temporal máxima                                   |
| --------------------- | -------------------- | ------------------- | ----------------------------------------------------------- |
| Crítica (`critical`)  | Bloquea el cambio    | 48 horas            | 7 días (solo si no hay parche o el código no es alcanzable) |
| Alta (`high`)         | Bloquea el cambio    | 7 días              | 14 días                                                     |
| Moderada (`moderate`) | Avisa en la salida   | 30 días             | No bloquea; se sigue en issue si depende de un tercero      |
| Baja (`low`)          | Informativa          | 90 días             | Se corrige en actualizaciones planificadas                  |

- **Excepciones en el repositorio:** viven en `scripts/supply-exceptions.json` (**propuesta:**
  documento con `schemaVersion: 1` y validación estricta). Cada excepción de falla exige `id`
  (`GHSA-...`, `CVE-...` o identificador del aviso), `package`, `reason` y `expires` (`YYYY-MM-DD`,
  fecha real del calendario).
  - La excepción vale hasta el día `expires` inclusive (en UTC). A partir del día siguiente
    (`hoy > expires`), la excepción queda vencida y **vuelve a fallar**.
  - **Propuesta:** una excepción vencida falla incluso si el aviso ya desapareció, para impedir que
    queden excepciones muertas en el repositorio.
- **Dependencia de red (fallo cerrado):** `pnpm audit --json` necesita acceso al registro npm. Si
  falta la red, hay corte de DNS, tiempo agotado o error del registro, `pnpm check:supply` **falla**
  con un mensaje explícito indicando que no se pudo consultar la base de fallas y que **eso no
  significa que no haya fallas**. Nunca devuelve verde sin respuesta válida del registro.

### 3. Licencias permitidas y excepciones

Según el ADR 0002, el código se publica bajo Apache 2.0. Las licencias de dependencias deben ser
compatibles con ella sin introducir obligaciones de copyleft fuerte.

- **Lista de licencias permitidas sin excepción:** `MIT`, `MIT-0`, `Apache-2.0`, `BSD-2-Clause`,
  `BSD-3-Clause`, `0BSD`, `ISC`, `Unlicense`, `CC0-1.0`, `BlueOak-1.0.0` y `Zlib`.
- **Propuesta:** `scripts/check-supply.mjs` incluye un evaluador propio de expresiones SPDX (sin
  librerías de terceros) con precedencia estándar (`WITH` > `AND` > `OR` y paréntesis). Por ejemplo,
  `MIT OR Apache-2.0` y `MIT OR GPL-3.0-only` pasan porque podemos acogernos a `MIT`; `Apache-2.0 AND
  MIT` pasa porque ambas están permitidas; `MIT AND GPL-3.0-only`, `Unknown`, `UNLICENSED`, `SEE
  LICENSE IN ...` o cualquier licencia desconocida o mal formada **fallan**.
- **Excepciones de licencia:** en `scripts/supply-exceptions.json`, cada entrada declara `package`
  (nombre exacto o prefijo específico terminado en `-*`, nunca `*` ni `@ambito/*`), `license` exacta
  y `reason` (más `version` y `expires` opcionales; si lleva `expires` y vence, falla). Si un
  paquete cambia de licencia, deja de calzar y vuelve a fallar.
- **Excepciones vigentes en `main`:**
  1. `@img/sharp-libvips-*` (`LGPL-3.0-or-later`): biblioteca nativa precompilada enlazada
     dinámicamente por `sharp` (dependencia de `next`), sin modificaciones nuestras. Se mantiene
     fuera de la lista general y se revisa en la tarea legal L3 y en F6 para asegurar el aviso de
     licencia y enlace dinámico en la imagen.
  2. `lightningcss` y `lightningcss-*` (`MPL-2.0`): copyleft débil por archivo usada sin modificar
     solo en compilación y pruebas (vía `@tailwindcss/postcss` y `vite`), no se distribuye en el
     servidor.
  3. `caniuse-lite` (`CC-BY-4.0`): tabla de datos de soporte de navegadores traída por `next`; no es
     código copyleft, solo exige mantener atribución.

### 4. Lista de componentes por versión (SBOM)

- **Formato:** **CycloneDX 1.5 en JSON**, elegido por su adopción en seguridad de aplicaciones,
  soporte nativo de `purl`, hashes `SHA-512`, expresiones de licencia SPDX y grafo de dependencias.
- **Sin herramientas de terceros:** `pnpm sbom` (`scripts/sbom.mjs`) lee directamente
  `pnpm-lock.yaml` (secciones `importers`, `packages` y `snapshots`) y cruza las licencias y
  metadatos de los paquetes instalados (`pnpm licenses list --json`, completamente fuera de línea).
  No se agrega ninguna dependencia nueva a la cadena.
- **Cobertura:** incluye cada paquete resuelto en `pnpm-lock.yaml` con nombre, versión, `purl`,
  hash `SHA-512` del lockfile, referencia de origen (`distribution` con la URL del tarball o
  repositorio), licencia (para los instalados en la plataforma donde se genera) y el grafo de
  dependencias (`dependencies`).
- **Cuándo se genera y dónde queda:**
  - **En la imagen del modo servidor (propuesta):** `deploy/server/Dockerfile` ejecuta
    `pnpm sbom --version "${MIXTO_VERSION}" --out /src/sbom.cdx.json` en la etapa de compilación
    (sin necesitar red) y copia el archivo final a `/app/sbom.cdx.json` dentro de la imagen de
    ejecución (fuera de los activos servidos por HTTP).
  - **Al publicar una versión:** se genera con `pnpm sbom --version <etiqueta> --out <ruta>` y se
    adjunta junto a la imagen publicada (en F6/S6 se firma junto a la imagen).
  - **En desarrollo y CI:** `pnpm sbom` escribe por defecto en `dist/sbom.cdx.json` (ignorado por
    git), y el trabajo `supply` de `.github/workflows/ci.yml` corre `pnpm check:supply` y
    `pnpm sbom` en cada cambio.

### 5. Integración en CI

`.github/workflows/ci.yml` suma el trabajo propio `supply` ("Cadena de dependencias"), que instala
con `pnpm install --frozen-lockfile`, corre `pnpm check:supply` y comprueba la generación del SBOM
con `pnpm sbom`.

## Lo que cuesta

- `pnpm check:supply` requiere conexión al registro npm para consultar fallas conocidas. En entornos
  sin red falla a propósito (fallo cerrado); las pruebas automáticas de `scripts/check-supply.test.mjs`
  y `scripts/sbom.test.mjs` corren sin red ni `node_modules` pasándole datos inventados al comando.
- `pnpm licenses list --json` inspecciona únicamente los paquetes instalados en la plataforma donde
  corre el comando. El CI en Linux (`ubuntu-latest`) y el armado de la imagen del modo servidor
  cubren todos los paquetes que llegan a producción; en el SBOM los binarios nativos de otras
  plataformas aparecen listados del lockfile marcados como `mixto:installed = false` y `scope =
  optional` sin inventarles licencia.
- Fijar las 45 dependencias directas obliga a actualizar la versión explícitamente en `package.json`
  y `pnpm-lock.yaml` en cada subida de versión, a cambio de que cada cambio de dependencia quede
  visible en el PR.

## Para las tareas que siguen

- **Control local (`~/.mixto/ci-local.sh`):** sumar `pnpm check:supply` (y `pnpm sbom`) como paso
  propio después de fusionar este PR, mientras GitHub Actions siga detenido por facturación.
- **Aviso moderado `GHSA-67mh-4wv8-2f99` (resuelto en el ADR 0051 con un `override` de `esbuild`):** `esbuild@0.18.20` entra solo como
  dependencia transitiva de desarrollo bajo `drizzle-kit@0.31.11` (afecta únicamente al servidor de
  desarrollo de `esbuild`, que Mixto Lab no ejecuta ni lleva a producción). Queda anotado en «Queda
  abierto» para actualizar `drizzle-kit` cuando deje `@esbuild-kit/*`, dentro del plazo de 30 días
  fijado para gravedad moderada.
- **F6 (empaquetado y S6, imagen firmada):** firmar `/app/sbom.cdx.json` junto con la imagen al
  publicar cada versión y pasar `MIXTO_VERSION` desde la etiqueta de la versión al construir el
  `Dockerfile`.
- **Tarea legal L3 y F6:** confirmar el manejo de avisos de licencia para `@img/sharp-libvips-*`
  (`LGPL-3.0-or-later`) y `caniuse-lite` (`CC-BY-4.0`) al distribuir la imagen a clientes.
- **Cierre de F1 (S3, `DE-01`):** al volver a recorrer `docs/seguridad/lista-de-control.md`,
  revisar las excepciones de `scripts/supply-exceptions.json` y comprobar que no haya vencidas.
