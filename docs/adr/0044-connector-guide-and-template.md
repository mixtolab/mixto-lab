# 0044. Guía y plantilla para escribir un conector

Fecha: 2026-11-19. Estado: construida y revisada (ver "Cambios de la revisión"). Tarea 20 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: una guía "cómo escribir un conector" y una plantilla para partir. Queda terminada
cuando alguien que no escribió el contrato crea un conector nuevo que pasa la suite sin tocar el
núcleo. El criterio de F1 es más estricto: agregar un conector no modifica ningún archivo fuera
de su carpeta (ADR 0036 y 0035 dijeron que no se cumplía). La tarea cierra esa distancia lo más
que se puede **sin cambiar el contrato del conector** (ADR 0022), y deja escrito lo que no.

## Decisión

**La guía** está en [`docs/connectors/guide.md`](../connectors/guide.md), en español llano y escrita
para quien no conoce el contrato: la receta paso a paso, lo que cambia en cada familia, lo que la
suite no comprueba y "lo que el contrato todavía no dice". Se enlaza desde el `README.md`.

**La plantilla** es un paquete real del workspace, `packages/connector-plantilla`, de la familia
`tabular`. Pasa la suite sola (16 comprobaciones pasan, 6 se saltan con su razón) contra una fuente
de mentira propia. Separa el contrato de la fuente con una costura de dos interfaces
(`SourceDriver` y `SourceLink`, en `source.ts`): `connector.ts` cumple el contrato y casi no
cambia; quien escribe un conector reemplaza `driver.ts` (hoy un `TODO`) y la fuente de mentira del
arnés. Que sea un paquete real, y no archivos sueltos, es lo que impide que se pudra: tipos, lint y
la suite la corren siempre.

**`pnpm connector:new <id>`** (`scripts/new-connector.mjs`) copia la plantilla a
`packages/connector-<id>` cambiando los nombres. Solo usa `node:fs`, y se prueba con
`node --test` (`scripts/new-connector.test.mjs`). No copia `verificacion/`, que es la prueba de
creación de la plantilla.

## Qué dejó de tocarse al sumar un conector

Antes, sumar un conector tocaba siete lugares fuera de su carpeta. Ahora:

| Lugar                                                  | Antes                                             | Ahora                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `apps/web/next.config.ts` (`transpilePackages`)        | una línea por conector                            | la lista sale de las dependencias `@mixto/*` del `package.json` de la app                 |
| `.github/workflows/ci.yml`                             | un paso por conector                              | un solo paso, `pnpm conformance:connectors`, que descubre los arneses                     |
| `scripts/agnostic.config.json` (`platformAllowedDirs`) | una carpeta por conector que nombra su plataforma | cada conector declara en su `package.json` las plataformas que nombra (`mixto.platforms`) |
| `e2e/conexiones.spec.ts` y recorridos                  | suponían un número de conectores                  | ninguno depende del número (la tarea 18 ya lo dejó así)                                   |
| `apps/web/package.json`                                | la dependencia del conector                       | **igual**                                                                                 |
| `apps/web/src/server/connectors.ts` (`INSTALLED`)      | una línea                                         | **igual**                                                                                 |
| `pnpm-lock.yaml`                                       | lo que escribe `pnpm install`                     | **igual**                                                                                 |

**Lo que sigue cambiando, y por qué:**

- `pnpm-lock.yaml` cambia cuando crear el conector: `pnpm install` escribe un importador por cada
  paquete del workspace. Es un archivo generado que nadie edita, y no hay forma de evitarlo con
  pnpm. Es el único cambio fuera de la carpeta al **crear** el conector y pasar la suite.
- `apps/web/package.json` y `apps/web/src/server/connectors.ts` cambian al **instalar** el
  conector en la app. La app declara qué paquetes lleva (la regla 3 de `check-deps` lo exige: un
  paquete solo importa los que declara) y qué conectores registra. Cada instalación podría llevar
  los suyos, así que escribirlo es una decisión, no una consecuencia. Evitarlo exige generar
  código al construir o un registro por descubrimiento, y eso cambia la forma en que la app anota
  los conectores (ADR 0027). **No se hizo**; queda como propuesta para el equipo (abajo).

El criterio de F1 se cumple entonces para crear un conector y se cumple a medias para instalarlo:
dos archivos a mano, nombrados, medidos y explicados en la guía.

## Cómo se comprueba

`packages/connector-plantilla/verificacion/crear-conector.test.ts`, que corre en `pnpm test`
(`turbo run test`, no el `node --test` previo, porque necesita `tsx` y los enlaces del workspace).
Hace una copia desechable del repo (los archivos que git conoce, sin `node_modules`), ahí corre
`pnpm connector:new hojas-inventadas` y `pnpm install --offline`, y después los tipos del paquete
nuevo, sus pruebas, la suite de conformidad por comando y por el descubrimiento del CI, `biome`,
`check-deps` y `check-agnostic`. Compara el hash de cada archivo antes y después y exige:

1. La suite pasa con 0 fallas, por comando y descubierta como la descubre el CI.
2. Fuera de la carpeta del conector solo cambió `pnpm-lock.yaml`. Si cambia otro archivo, la prueba
   falla nombrándolo.
3. Los archivos de la app que nombran a los conectores de referencia son exactamente
   `apps/web/package.json` y `apps/web/src/server/connectors.ts` (se buscan en el repo; no es una
   lista escrita a mano de lo que cambió). Si aparece un tercero, la prueba falla.
4. La guía nombra cada uno de esos archivos y el lockfile, y explica los comandos de la receta.

No se toca el árbol vivo ni su lockfile: todo pasa en la copia. Tarda unos 15 segundos.

**Instalar, medido aparte.** La segunda medida (dos archivos de la app) no sale de la prueba
automática, que busca archivos que nombran a los conectores y excluye las pruebas. Se comprobó una
vez a mano: se creó un conector inventado, se sumó su dependencia a `apps/web/package.json` y su
línea a `INSTALLED`, y con eso pasaron `pnpm lint`, `pnpm typecheck`, las 925 pruebas de la app,
`pnpm build`, `pnpm check:agnostic` y los 41 recorridos. Después se revirtió. Ningún tercer archivo
tuvo que cambiar.

## Propuestas (no estaban pedidas)

Están marcadas como propuesta porque el plan no pedía ninguna.

- **`pnpm conformance:connectors` y `mixto.conformance`** (`scripts/conformance-connectors.mjs`):
  cada conector dice su arnés en su `package.json` y el CI corre uno solo. Un conector sin esa línea
  hace fallar el comando, no se salta. **Efecto en el control local:** `~/.mixto/ci-local.sh` saca
  las corridas de conformidad con un `grep` de `pnpm conformance packages/...#Nombre` en `ci.yml`.
  Con este cambio el `grep` no encuentra nada y esas cuatro corridas dejan de hacerse en el control
  local hasta que el guion corra `pnpm conformance:connectors`. Las cuatro suites siguen cubiertas
  por la `conformance.test.ts` de cada paquete dentro de `pnpm test` (la de Postgres necesita
  `TEST_DATABASE_URL`, como el resto de las pruebas con base), pero la corrida por comando, que es
  la que corre el CI, no se hará en el control local de **este mismo PR**: el orquestador debe
  correr `pnpm conformance:connectors` a mano. **El guion está fuera del repo y no se editó.**
- **Plataformas declaradas por el conector** (`mixto.platforms` en su `package.json`), en vez de
  `platformAllowedDirs`. Es más estrecho que antes: el ADR 0035 liberaba **todas** las plataformas
  de la lista dentro de toda la carpeta del conector; ahora solo las que declara. Quita
  `packages/connector-bigquery` de la lista. Una declaración mal escrita falla en la regla.
- **`transpilePackages` derivado** de las dependencias `@mixto/*` de la app.
- **La plantilla es `tabular`**, y la guía lleva de la mano a `sql` y `api`. La familia más común
  de un conector nuevo es `sql`, y puede que convenga una segunda plantilla; no se hizo porque cada
  una pesa unas 500 líneas y habría que mantenerlas las dos al día.
- **Registro automático de la app** (lo que cerraría el criterio de F1 al pie de la letra). Dos
  caminos, para el equipo: (a) un módulo generado al construir a partir de las dependencias `@mixto/connector-*`
  de la app, sin subir al repo; la dependencia sigue en `apps/web/package.json`, así que el cambio
  fuera de la carpeta se reduce a ese archivo y el lockfile; (b) un hook de `pnpm` (`.pnpmfile.cjs`)
  que sume solo esas dependencias, con lo que `package.json` no cambia, pero la regla 3 de
  `check-deps` y quien lee el `package.json` ya no ven lo que la app usa. Recomendación: (a).

## Huecos del contrato (propuestas para el equipo, sin cambiar el contrato)

Están descritos con lo que hace mientras tanto quien escribe un conector en la sección "Lo que el
contrato todavía no dice" de la guía. Resumen, con la propuesta de cada uno:

1. **Un recurso que no existe, sin catálogo** (ADR 0036): la suite no puede provocarlo, y
   `error_classes` y `error_messages` se saltan. Propuesta: que el arnés pueda entregar una
   lectura que debe fallar.
2. **`checkConnector` no valida las opciones de `read`** (ADR 0036): la sesión las recibe sin
   revisar aunque el tipo dice lo contrario. Propuesta: que valide las opciones como ya valida los
   datos de la conexión.
3. **El dialecto no declara el escape de los textos** (ADR 0030): el analizador lo deduce de
   `identifierEscape`. Propuesta: que el dialecto lo declare.
4. **El dialecto no declara cómo marcar un parámetro con su tipo** (ADR 0031). Propuesta: que lo
   declare y el motor lo use siempre.
5. **Sentencias sin punto y coma** (ADR 0031). Propuesta: que el dialecto lo declare y el filtro
   sume las órdenes que abren una sentencia.
6. **Qué promete `read_only_session`** (ADR 0035): la fuente abre la sesión en solo lectura, o
   basta una barrera propia. Propuesta: la que ya hizo el ADR 0035 (decir "no ejecuta nada que no
   sea lectura", con las dos formas, o una capacidad aparte).
7. **`fetch` no separa `resolve` de `connect`** y **`estimate` no devuelve el tipo de sentencia**
   (ADR 0035).
8. **`introspect` sin forma de pedir una parte** (ADR 0022, 0037).

Ninguno se cambió. Para cumplir la condición de la tarea no hizo falta cambiar el contrato.

## Lo que cuesta

- La prueba de creación depende de `pnpm install --offline` con el almacén lleno: en una máquina
  sin él, falla con un mensaje que lo dice. En el CI y en el control local el almacén ya está.
- `git` tiene que estar disponible (la prueba copia los archivos que git conoce).
- Cada conector sigue necesitando dos archivos a mano para instalarse en la app.
- La plantilla es de una familia; quien escribe un `sql` parte de ella y de `memory-sql-connector`.
- La suite salta 6 comprobaciones en la plantilla (las de consultas). El camino a `sql` se probó
  convirtiendo una copia de la plantilla con cinco cambios (19 pasan, 3 se saltan, sección 5 de la
  guía); no se probó con `estimate`, `async_jobs` ni `read_only_session`, ni con un dialecto `inline`.

## Para las tareas que siguen

- **La revisión** debe crear un conector siguiendo solo la guía, en una sesión que no la conoce, y
  anotar dónde se trabó. Lo que se trabe se corrige en la guía, no en este ADR.
- **21 (medición y cierre):** el criterio 1 de F1 queda cumplido para crear y a medias para
  instalar; la decisión del equipo sobre el registro automático define si se cierra del todo.
- **`~/.mixto/ci-local.sh`:** debe correr `pnpm conformance:connectors` en lugar del `grep`.

## Cambios de la revisión

Revisión en frío (2026-11-19, otra sesión, sin haber escrito la guía). **Nada grave**: la condición
de terminada se cumple, el contrato del conector no se tocó (`packages/connectors` y el ADR 0022
quedan idénticos), ninguna comprobación se aflojó y lo que el PR dice haber corrido, corrió. Lo
marcado como propuesta no estaba pedido.

**La prueba de fuego.** Una sesión que solo leyó la guía creó, en una copia aparte, `libreta-local`:
un conector inventado de la familia `sql` sobre un archivo SQLite local, sin credencial ni red
(es una fuente de otra forma que la plantilla, que es `tabular` con credencial y red).

- La suite pasa 16 comprobaciones y salta 6, cada una con su razón: por `pnpm conformance`, por
  `pnpm conformance:connectors libreta-local` y por `pnpm test` del paquete (esta, después de
  editar `conformance.test.ts`: ver el primer hueco de abajo).
- Instalado como dice el paso 8 de la guía, fuera de su carpeta cambiaron solo
  `apps/web/package.json`, `apps/web/src/server/connectors.ts` y `pnpm-lock.yaml`. Ni
  `next.config.ts`, ni el CI, ni la regla de agnosticismo. Con eso, `pnpm build` pasa, el conector
  aparece en la galería, su formulario sale del manifiesto, la prueba de conexión pasa por pasos,
  el catálogo lo explora y un dataset publicado con una consulta suya devuelve las filas. Los
  recorridos de la app pasan todos con ese quinto conector instalado (ninguno supone un número de
  conectores).
- La conversión a `sql` de la guía, repetida al pie de la letra sobre la plantilla, pasa 19 y
  salta 3, como dice; pero son seis cambios y no cinco (ver abajo).

**Lo que la guía no decía o decía mal** (todo arreglado en la guía):

1. `conformance.test.ts` traía un mínimo de comprobaciones escrito para una fuente `tabular` con
   credencial y red, y la guía decía "no lo cambies". Para cualquier otra fuente, `pnpm test`
   fallaba hasta editarlo (aquí, quitar cuatro y agregar seis). Ahora el mínimo sale del manifiesto
   y no se toca (propuesta, abajo).
2. La receta de `sql` no mencionaba el nombre del dialecto (`dialect.name`, obligatorio y con un
   patrón; el error salía al correr la suite) ni que `parameters` es un objeto con `prefix` para
   `numbered` y `named`; son seis cambios, no cinco (`index.ts` exportaba los campos del recurso);
   y la fuente de mentira debía saber que comparar con un parámetro nulo no devuelve filas.
3. No decía qué hacer sin red ni credencial: el paso `resolve` pide un destino de red, los tres
   requisitos no estaban escritos (solo `outbound_network` lo comprueba la suite) y `local_disk`
   significa "disco para archivos temporales", no "leer un archivo del servidor". Hay una sección
   nueva y un hueco nuevo del contrato (12).
4. No decía qué acepta cada tipo común (`boolean` solo `true` o `false`, `date` solo texto), que
   `description` es opcional en el manifiesto, ni que cambiar los campos de la plantilla no pide
   subir `settingsVersion`; y dejaba pasar los `TODO` que el generador escribe en la descripción.
5. Decía que los tres cambios de instalar "están medidos por la prueba de verificación". No lo
   estaban: la prueba solo buscaba qué archivos nombran a los conectores, y el ADR admitía que la
   instalación se había medido a mano (ver el cambio 3, abajo).

**Cambios al código** (propuestas, cada uno con su prueba, que falla sin él):

1. **El mínimo de `conformance.test.ts` sale del manifiesto** (`src/testing/required-checks.ts`):
   secretos piden `wrong_credential` y `secrets`; `outbound_network`, `unreachable`; `sql`, las de
   consultas; `cancel`, `abort`; y así cada capacidad. Pide más que antes (16 de 22 en la
   plantilla, contra 13). Solo acepta que se salten `no_read_permission` e `identifier_names`, y
   solo con la razón que la suite escribe (la fuente sin permisos; la que no admite nombres con
   comillas y lo declara con `hostileNamesUnsupported`): sin esa segunda excepción, una fuente
   `sql` que la guía permite saltarla habría fallado la prueba, el mismo defecto de antes con otra
   comprobación. La misma prueba, sin cambios, pasa sobre el conector `sql` de la prueba de fuego,
   con y sin `hostileNamesUnsupported`. `verificacion/minimo-de-comprobaciones.test.ts` prueba que
   el mínimo muerde: una comprobación exigida que se salta con otra razón aparece como faltante, y
   falla si el mínimo deja de exigir o si la excusa acepta cualquier razón. (Un arnés que deja de
   dar `unreachable` o `wrongCredential` hace fallar la suite misma, no este mínimo.)
2. **`detectWrite` ya no puede hacer que `test` lance.** El contrato dice que un problema de la
   fuente va en el paso que falló; la plantilla atrapaba `authenticate` y `read`, pero un error de
   la fuente en `detectWrite` salía de `test`. Ahora queda como paso `write_check` omitido y acceso
   "desconocido", igual que el conector de Postgres; una falla del conector o una prueba cancelada
   sí se lanzan. La suite no lo ve (no provoca ese error): lo prueba
   `verificacion/prueba-de-conexion.test.ts`.
3. **La prueba de creación instala de verdad.** Después de crear y probar el conector, hace en la
   copia lo del paso 8 (la dependencia en `apps/web/package.json`, el `import` y la línea de
   `INSTALLED`), comprueba que sin la dependencia `check-deps` falla ("importa ... sin declararlo")
   y con ella pasa, actualiza el lockfile y exige que fuera de la carpeta hayan cambiado
   exactamente esos dos archivos y el lockfile. Además exige que pasen al menos 15 comprobaciones
   (antes bastaba el texto "0 failed", que también lo cumple un informe que no pasó nada). Sigue
   sin medir el `build` ni los recorridos con el conector instalado; la guía lo dice.
4. **Los tipos de la plantilla revisan `verificacion/`**, que `tsc` no miraba (`pnpm typecheck` no
   cubría la prueba de terminada). Un conector nuevo no la copia, ni tampoco su entrada en
   `tsconfig.json`.

**Comprobado rompiendo a propósito** (sin dejar nada en el repo): un arnés que falla hace fallar
`pnpm conformance:connectors` (y un conector sin `mixto.conformance`, también); un generador que
toca `next.config.ts`, `README.md` o `config.ts` hace fallar la prueba de creación y nombra el
archivo; un tercer archivo que nombra a un conector, una guía que no nombra el registro, una regla
de dependencias que deja de exigir la declaración y un arnés que deja de dar `unreachable` o
`wrongCredential`, también. Un nombre de plataforma fuera de la carpeta que lo declara sigue
fallando en `check:agnostic` (en la app, en un conector que no lo declara, en el motor, en otro
conector), y declarar una plataforma no libera las demás; un paquete que no es conector no puede
declarar. La lista de `transpilePackages` derivada es idéntica a la anterior (nueve paquetes).

**Anotado, sin cambio** (para el equipo y la tarea 21):

- **`deploy/server/Dockerfile` no copia los `package.json` de ningún conector ni de `query`
  antes de `pnpm install --frozen-lockfile`.** La instalación pasa, pero esa capa deja sin instalar
  las dependencias propias de los conectores (`pg`, el cliente de la bodega): comprobado simulando
  la capa. Es anterior a este PR y no se probó construir la imagen. Si se arregla copiando cada
  paquete a mano, sumar un conector tocaría el `Dockerfile`, un cuarto archivo que la prueba de
  creación no vería: conviene un arreglo que no liste conectores. Dejaría el criterio 1 más lejos.
- **La regla de agnosticismo ahora se fía de lo que cada conector declare** (`mixto.platforms`). Más
  estrecho que antes para la bodega, pero un conector nuevo puede declarar cualquier plataforma
  de la lista sin que cambie un archivo central; lo ve quien revisa su `package.json`. Un nombre
  que no está en la lista de plataformas se acepta sin avisar.
- **`~/.mixto/ci-local.sh` ya corre `pnpm conformance:connectors`** si el árbol lo trae: lo de
  arriba ("el guion está fuera del repo y no se editó") quedó viejo.
- `next.config.ts` lee el `package.json` de la app desde `process.cwd()`: sirve porque la app se
  construye con `pnpm --filter @mixto/web build` (así lo hace el `Dockerfile`).
- El criterio 1 de F1 sigue cumplido para crear y a medias para instalar; ahora la instalación está
  medida (tres archivos), no solo dicha. Cerrarlo depende del equipo (arriba, "Propuestas").

## Cambio de la tarea 26 (ADR 0066, 2026-11-20)

De los huecos de "Huecos del contrato", la segunda ronda cerró del 1 al 6 y el 12 que sumó la
revisión (la fuente local). Siguen abiertos el 7 (`fetch` no separa `resolve` de `connect`, y
`estimate` no devuelve el tipo de sentencia) y el 8 (`introspect` sin forma de pedir una parte).
La guía quedó al día, y la receta para pasar la plantilla a `sql`, que se había medido a mano, es
ahora una prueba (`verificacion/conversion-a-sql.test.ts`: 22 pasan y 4 se saltan). La plantilla
admite un driver local. El detalle, en el
[ADR 0066](0066-second-round-of-the-connector-contract.md).
