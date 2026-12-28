# Cómo escribir un conector

Esta guía es para quien va a sumar una fuente de datos a Mixto Lab sin haber escrito el contrato del
conector. Con ella y la plantilla se llega a un conector que pasa la suite de conformidad sin tocar
el núcleo. Todos los ejemplos usan fuentes y datos inventados.

Lo que cambia fuera de la carpeta de tu conector está medido y nombrado en la
sección [Qué archivos cambian fuera de tu carpeta](#4-qué-archivos-cambian-fuera-de-tu-carpeta). Lo
que el contrato no dice todavía está en [Lo que el contrato todavía no dice](#7-lo-que-el-contrato-todavía-no-dice).

El contrato va en su versión 3 (ADR 0100, 22-nov-2026): una subida dice cuáles de sus extensiones
son texto y en qué codificaciones (ver
[`tabular` con contenido subido](#tabular-con-contenido-subido-archivos)). Lo que cambió de la 1 a
la 2 está resumido en [Lo que cerró la segunda ronda](#lo-que-cerró-la-segunda-ronda), y de la 2 a
la 3 en [Lo que cerró la versión 3](#lo-que-cerró-la-versión-3).

Desde el 22-nov-2026 (ADR 0106), sin cambiar de versión, los límites de cada llamado llegan
revisados: un límite que no es un número finito y mayor que 0 no llega nunca a tu conector (paso 3,
regla 8, y [Los límites llegan revisados](#los-límites-llegan-revisados)).

## 1. Qué es un conector

Un conector es un paquete del repo (`packages/connector-<id>`) que le enseña a Mixto Lab a hablar con
una fuente. El núcleo no sabe de ninguna fuente: lee el **manifiesto** del conector (un dato llano
con sus campos, su dialecto, lo que sabe hacer) y le pide tres cosas:

| Qué                     | Para qué                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `test(datos, contexto)` | Probar una conexión. Devuelve un diagnóstico por pasos; un problema de la fuente no se lanza, va en el paso que falló.          |
| `open(datos, contexto)` | Abrir una **sesión** contra la fuente.                                                                                          |
| La sesión               | Los métodos que el manifiesto declara: `execute` o `read`, `introspect`, `estimate`, y los de trabajos largos. Siempre `close`. |

El conector no guarda nada entre sesiones y no ve nada de la app (ni la base, ni la caché, ni otras
conexiones). Recibe los datos de la conexión ya validados contra sus campos, y un `contexto` con la
señal de cancelación, la **puerta a la red** y el registro.

El contrato completo está en `packages/connectors/src/connector.ts` y `manifest.ts`, con su
decisión en [ADR 0022](../adr/0022-contrato-del-conector.md) y su segunda ronda en
[ADR 0066](../adr/0066-segunda-ronda-del-contrato-del-conector.md). La suite que comprueba un
conector está en [ADR 0023](../adr/0023-suite-de-conformidad.md).

### Las tres familias

Se elige por **cómo se consulta** la fuente, no por su marca.

| Familia (`family`) | La fuente…                                             | La sesión tiene                          | Ejemplo de referencia                                        |
| ------------------ | ------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------ |
| `sql`              | ejecuta una consulta SQL                               | `execute(consulta, parámetros, límites)` | `packages/connector-postgres`, `packages/connector-bigquery` |
| `tabular`          | entrega las filas de un recurso (tabla, hoja, archivo) | `read(recurso, opciones, límites)`       | `packages/connector-files`                                   |
| `api`              | responde peticiones HTTP con datos                     | `read(recurso, opciones, límites)`       | `packages/connector-api`                                     |

`tabular` y `api` se escriben igual: cambia lo que lee `read`. La plantilla es de la familia
`tabular`; la sección 5 dice qué cambia para `sql`.

## 2. Antes de empezar

Necesitas Node 24 y pnpm 10 (ver `README.md`), y haber corrido `pnpm install` en la raíz del repo.
Para trabajar en tu conector (`pnpm --filter @mixto/connector-<id> test`, `pnpm conformance ...`)
con una fuente simulada no necesitas Postgres ni contenedores. La corrida completa (`pnpm test`,
`pnpm conformance:connectors`) sí: pide un Postgres de pruebas (`TEST_DATABASE_URL`) y un servicio
S3 (`TEST_S3_*`), los mismos que usa el CI; ver `.github/workflows/ci.yml` para los valores. Todos
los comandos de esta guía se corren desde la raíz del repo. La prueba de creación de la plantilla,
que corre dentro de `pnpm test`, necesita además `git` y el almacén de pnpm lleno (corre
`pnpm install --offline`).

## 3. Receta, paso a paso

### Paso 1. Crear el paquete desde la plantilla

```sh
pnpm connector:new hojas-de-calculo      # el id: minúsculas, números y guiones
pnpm install                             # enlaza el paquete, se lo suma a la app y actualiza pnpm-lock.yaml
pnpm --filter @mixto/connector-hojas-de-calculo test
```

Eso copia `packages/connector-plantilla` a `packages/connector-hojas-de-calculo` cambiando los
nombres, y **pasa la suite tal como viene**, contra una fuente de mentira. Parte de ahí: cada
cambio que hagas se prueba contra la misma suite, y la que falle te dice qué rompiste.

Qué trae el paquete (`src/`, y al lado `imagen/` y `package.json`):

| Archivo                      | Qué es                                                                                                               | ¿Lo cambias?                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `../imagen/caso.mjs`         | El caso que la prueba de la imagen del servidor le corre a tu conector (paso 9). Va fuera de `src/`                  | Sí, cuando el driver exista                                                               |
| `../package.json`            | `mixto.factory`: la función que crea el conector (la app lo descubre por ahí, paso 8); `mixto.conformance`: su arnés | No, salvo que renombres la función                                                        |
| `manifest.ts`                | Lo que el conector declara de sí mismo                                                                               | Sí, es lo primero                                                                         |
| `source.ts`                  | La costura: las dos interfaces (`SourceDriver`, `SourceLink`) que separan el contrato de tu fuente                   | Solo si cambia lo que le pides a la fuente (en `sql`, `scan` pasa a `execute`; sección 5) |
| `driver.ts`                  | El código que habla con tu fuente real. Hoy es un `TODO`                                                             | **Sí, es el trabajo**                                                                     |
| `connector.ts`               | Cumple el contrato sobre el driver: pasos de la prueba, sesión, lotes, límites                                       | Poco (en `sql`, la sesión pasa de `read` a `execute`)                                     |
| `testing/fake-source.ts`     | La fuente de mentira con la que pasa hoy                                                                             | Se reemplaza                                                                              |
| `testing/harness.ts`         | El arnés: cómo la suite levanta tu fuente de prueba                                                                  | Sí                                                                                        |
| `index.ts`                   | Lo que exporta el paquete, para la app y las pruebas                                                                 | Solo si quitas o sumas algo que exporta (al quitar `resource`, el compilador lo marca)    |
| `conformance.test.ts`        | La prueba que corre la suite en `pnpm test`; exige que pasen las comprobaciones que tu manifiesto hace obligatorias  | No: la lista sale del manifiesto y sirve a cualquier familia (paso 5)                     |
| `testing/required-checks.ts` | Qué comprobaciones tiene que pasar tu conector según su manifiesto; lo usa `conformance.test.ts`                     | No                                                                                        |

### Paso 2. Declarar el conector (`manifest.ts`)

- `id`: único, minúsculas y guiones. `contract: 3`. `version` del conector.
- `name` (obligatorio) y `description` (opcional, y la galería la muestra) en **español e inglés**,
  los dos. Los textos del conector van aquí, no en los archivos de idioma de la app: sumar un
  conector no los toca. El generador deja un `TODO` en la descripción del manifiesto y en la de
  `package.json`, y nada lo detecta: antes de dar el conector por listo, `grep -rn TODO
  packages/connector-<id>`.
- `config.fields`: los datos de la conexión. Cada campo es de una de cinco clases: `text`,
  `secret`, `integer`, `boolean` o `select`. De esa lista salen el formulario, la validación, qué
  se cifra y los tipos al compilar. **Todo lo que sea una credencial es `secret`**: se guarda
  cifrado, no vuelve nunca a la pantalla y la suite lo busca en todo lo que el conector escribe.
- `resource.fields` (familias `tabular` y `api`): las opciones de lo que se lee de un recurso.
  `resource.upload` si el contenido lo sube una persona (un archivo): las extensiones que aceptas
  y, sin valor por defecto, cuáles de ellas son texto y en qué codificaciones (sección 5).
- `capabilities`: lo que sabe hacer. Declara solo lo que cumples; cada una exige su método en la
  sesión y el compilador lo comprueba.

  | Capacidad                   | Promete                                                          | Método                              |
  | --------------------------- | ---------------------------------------------------------------- | ----------------------------------- |
  | `catalog`                   | Listar los recursos con sus columnas                             | `introspect`                        |
  | `streaming`                 | Entregar sin tener todo el resultado en memoria                  | (el protocolo de lotes)             |
  | `cancel`                    | Al cancelar, la fuente **deja de trabajar** (no solo el cliente) | (la señal)                          |
  | `estimate` (`sql`)          | Decir el costo sin ejecutar                                      | `estimate`                          |
  | `read_only_session` (`sql`) | La sesión rechaza lo que no es lectura, y lo decide la fuente    | (ver abajo)                         |
  | `async_jobs` (`sql`)        | Lanzar una consulta y recogerla después, desde otra sesión       | `start`, `check`, `collect`, `stop` |

  `read_only_session` promete el efecto: aunque la credencial pueda escribir, la sesión
  rechaza, sin ejecutarla, toda sentencia que no sea de lectura. Quien decide qué es una lectura
  es **la fuente**, de una de dos formas: abre la sesión en modo de solo lectura (Postgres), o
  clasifica cada sentencia antes de ejecutarla y tu conector rechaza la que no es lectura y la
  que la fuente no clasificó (la bodega). **Un filtro tuyo que lee el texto de la consulta no
  cuenta**: no la declares por eso. La suite no distingue una cosa de la otra, así que lo mira
  quien revisa tu conector.

- `requirements`: lo que exige de la instalación. Son cuatro: `outbound_network` (salir a la
  red), `native_binaries` (correr programas compilados para la máquina), `local_disk` (un disco
  donde escribir archivos temporales) y `local_files` (leer archivos del servidor donde corre la
  instalación). Si llegas a la fuente por la red, declara `outbound_network`: es el único que la
  suite comprueba (falla si lo usas sin declararlo); los otros tres los declaras tú. Una fuente
  local, como un archivo del servidor, declara `local_files` y no `outbound_network` (ver
  [Una fuente sin red ni credencial](#una-fuente-sin-red-ni-credencial)).
- **Si cambias `config.fields`**, otros tres archivos tienen que seguirte: el tipo `Connection` de
  `source.ts` sale de los campos, así que el compilador marca lo que falta; `testing/fake-source.ts`
  (lo que lee de `config`) y `testing/harness.ts` (los datos de las cuentas de prueba).
- `settingsVersion`: la versión de lo que se guarda de tu conector. **Si cambias los campos de la
  conexión, súbela y escribe la conversión** de la versión anterior en `upgrades` (hay un ejemplo
  comentado en `connector.ts`). Sin la conversión, el conector no se registra. Añade además en el
  arnés un ejemplo guardado por la versión vieja (`storedExamples`, con el ejemplo comentado en
  `testing/harness.ts`), o la suite no puede saber si la conversión funciona. Esto vale desde
  que alguien guardó una conexión con tu conector, no mientras lo armas: al partir de la
  plantilla, cambiar sus campos de ejemplo no pide subir la versión (queda en 1).

### Paso 3. Escribir el driver (`driver.ts`)

Es el único archivo que habla con tu fuente. Implementa dos funciones y una conexión:

```ts
export const miDriver: SourceDriver = {
  resolve(config, context) {
    /* a dónde conectarse: context.network.endpoint(...) */
  },
  connect(endpoint, config, context) {
    /* abre la conexión y devuelve un SourceLink */
  },
};
```

Un `SourceLink` tiene `authenticate`, `checkRead`, `detectWrite`, `version`, `catalog`, `scan` y
`close`. Con `resolve` y `connect` del driver, arman los cinco pasos de la prueba de conexión, en
este orden: `resolve`, `connect`, `authenticate`, `read` (`checkRead`) y `write_check`
(`detectWrite`). Un conector informa solo los pasos que le aplican: una fuente local no tiene
`resolve` (su driver entrega `open` en vez de `resolve` y `connect`), y una sin credencial no
tiene `authenticate` (su `SourceLink` no lo trae).

`detectWrite` dice si la credencial puede escribir. **`not_detected` es una revisión completa**:
dilo solo si miraste todo lo que tu fuente deja mirar y no encontraste ningún permiso de
escritura. Si miraste una parte (la primera tabla, las primeras cien) y ahí no había, o no hay
forma de saberlo, devuelve `unknown`. Con un solo permiso que encuentres, `detected`.

Reglas que **no se negocian** (la suite o `pnpm lint` las comprueban):

1. **La red.** Nunca abras una conexión por tu cuenta. El destino sale de
   `context.network.endpoint({ host, port })`, que lo revisa (destinos internos, de metadatos) y es
   el punto donde se suma un túnel; un servicio HTTP usa `context.network.fetch`. Importar `net`,
   `tls`, `http`, `https`, `dns`, `undici` o llamar al `fetch` global en el código del conector es
   un error de `pnpm lint` (regla 5). Los archivos de `src/testing/` y las pruebas están exentos.
2. **Los errores.** Todo problema de la fuente se lanza como `SourceError(clase, mensajeFijo, {
   sourceMessage })`. Hay siete clases:

   | Clase            | Cuándo                                                                                      |
   | ---------------- | ------------------------------------------------------------------------------------------- |
   | `configuration`  | Los datos o lo pedido están mal: un recurso que no existe, un destino no permitido          |
   | `authentication` | La credencial es mala                                                                       |
   | `permission`     | La credencial entra pero no puede leer (o la sesión es de solo lectura y se pidió escribir) |
   | `syntax`         | La consulta está mal escrita (familia `sql`)                                                |
   | `limit_exceeded` | La fuente cortó por un límite suyo                                                          |
   | `timeout`        | La fuente tardó de más                                                                      |
   | `unavailable`    | No se llega a la fuente                                                                     |

   Si el problema se arregla en la fuente y sabes cómo, el error puede llevar `help`: un texto en
   cada idioma y, si sirven, órdenes para copiar. La pantalla lo muestra en lugar del texto
   general de la clase, a quien administra (ADR 0234).

   El **mensaje fijo** (en inglés) sale por la API a cualquiera que reciba el error: nunca nombra
   tablas, columnas ni valores. El mensaje original de la fuente va aparte en `sourceMessage`, y
   solo lo ve quien administra. Lo que lances que no sea un `SourceError` se trata como falla del
   conector y sale como error interno.
3. **Los secretos.** Nunca los escribas en un error, ni en el registro, ni en lo que devuelves.
4. **Los tipos.** Cada columna tiene uno de diez tipos comunes (`text`, `integer`, `decimal`,
   `float`, `boolean`, `date`, `datetime`, `time`, `json`, `binary`), y cada uno viaja de **una
   sola forma** (los enteros grandes y los decimales como texto, los instantes en UTC con `Z`...).
   No conviertas a mano: `createRowEncoder(columnas)` convierte una fila cruda de tu librería, y
   lo que un tipo no puede representar (NaN, años fuera de 0001–9999) llega como nulo; un valor que
   la fuente entrega bien no (`24:00:00`, ver abajo), y una hora que no existe es un error.
   Traduce el
   tipo de la fuente al común en tu `catalog` y en `scan`; el tipo original va en `sourceType`.
   Lo que acepta `createRowEncoder` de la librería, por tipo (el detalle, en `toCommonValue`, de
   `packages/connectors/src/values.ts`): `text`, solo texto; `integer`, entero exacto, `bigint` o
   texto de dígitos; `decimal`, texto, `bigint` o número; `float`, número, `bigint` o texto
   numérico; `boolean`, solo `true` o `false` (si tu fuente guarda 0 y 1, conviértelo antes);
   `date`, texto `AAAA-MM-DD` (no un `Date`); `datetime`, texto con fecha y hora, con o sin zona,
   o un `Date`; `time`, texto `HH:mm[:ss[.fracción]]`; `json`, cualquier valor JSON (si tu fuente
   lo guarda como texto, pásalo antes por `JSON.parse`: un texto es un texto); `binary`, bytes o
   base64.
   **El fin del día y el segundo intercalar** (decisión del equipo del 21-nov-2026, ADR 0066 punto
   10): como Postgres, un `time` acepta `24:00:00` (el fin del día, el mayor de los `time`) y el
   segundo 60 pasa al minuto siguiente, con su fracción (`23:59:60` queda `24:00:00` y
   `12:00:60.5`, `12:01:00.5`). Un `datetime` con `24:00:00` o con segundo 60, con zona o sin
   ella, llega en el día o el minuto siguiente: el mismo instante. La hora escrita no pasa de
   `24:00:00`: `24:00:00.5`, `23:59:60.5`, `25:00:00` o `10:61:00` son un error, como en
   Postgres, y nunca un nulo: `createRowEncoder` lanza el error interno y la consulta falla. Si
   tu fuente tiene horas más anchas que un día (una duración), declara esa columna como `text`.
   No normalices a mano: pasa las horas tal cual por `createRowEncoder`. Si tu fuente no admite
   `24:00:00` en un parámetro `time`, el error de la fuente se ve: no se cambia el valor en
   silencio.
5. **Cancelar.** Cada llamado trae `call.signal`. Si se activa, termina pronto (con cualquier
   error) y suelta lo que tenías tomado. Con la capacidad `cancel`, además la fuente deja de
   trabajar. Mira también si la señal **ya viene cancelada** al empezar.
6. **Los lotes.** El resultado se entrega por lotes con al menos una fila, ninguno más grande que
   `maxBatchRows`, `null` al final y de nuevo después, y nunca menos filas que `maxRows` (el motor
   cuenta; tú no cortas antes). `connector.ts` ya lo hace por ti a partir de las filas de `scan`.
7. **Las opciones de `read`.** Llegan validadas contra `resource.fields` y con sus valores por
   defecto: lo hace el contrato antes de llamar a tu `read`. Con opciones que no calzan (un entero
   en 0 donde el mínimo es 1, un 1,5, una clave que no declaraste), tu `read` ni siquiera se
   llama. No las revises de nuevo; revisa solo lo que una lista de campos no puede decir.
8. **Los límites.** `request.limits` (en `execute`, `read`, `start` y `collect`) y
   `maxResources` (en `introspect`) llegan revisados: cada uno es un número finito y mayor que 0.
   Un `NaN`, un infinito, un 0, un negativo o algo que no es un número se rechaza antes, y tu
   método ni siquiera se llama (ADR 0106). Te llega una copia congelada con solo los límites del
   contrato. No hace falta revisarlos de nuevo. Lo que sí puede llegar es una fracción o un número
   muy grande: si tu fuente pide un entero, o tiene un máximo (un plazo de un temporizador, un
   tamaño de página), redondea o recorta tú, como hace Postgres con su plazo.

### Paso 4. Escribir el arnés (`testing/harness.ts`)

La suite trae sus propios datos inventados; **tú le entregas cómo cargarlos en tu fuente de
prueba**. El arnés devuelve tu conector y una función `start(fixture)` que levanta la fuente, le
carga las tablas de `fixture.tables` y devuelve un `ConformanceSource`:

| Campo                         | Qué es                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `config`                      | Una cuenta que puede leer todo lo cargado                                            |
| `wrongCredential`             | Los mismos datos con una credencial que la fuente rechaza                            |
| `unreachable`                 | Datos que apuntan a un servidor donde no atiende nadie                               |
| `noReadPermission`            | Una cuenta que entra pero no puede leer                                              |
| `writer`                      | Una cuenta que puede escribir (para comprobar que la prueba de conexión lo advierte) |
| `partialWriter`               | Una que escribe solo en una parte, y no en lo primero que la fuente lista            |
| `network`                     | La puerta a la red que llega hasta la fuente de prueba                               |
| `path(tabla)` / `read(tabla)` | Dónde quedó cada tabla de la suite y cómo pedirla (con `upload`, si se sube)         |
| `missingRead(marca)`          | Una lectura de algo que no existe. Obligatoria si tus lecturas no traen `resource`   |
| `slow`                        | Algo que tarda varios segundos en entregarse, para probar que cancelar corta         |
| `activeWork()`                | Cuántas lecturas siguen corriendo en la fuente. Obligatoria si declaras `cancel`     |
| `stop()`                      | Apaga la fuente y borra lo cargado                                                   |

El archivo `testing/harness.ts` de la plantilla está comentado campo por campo. Ejemplos con
fuentes de verdad: el de Postgres crea una base nueva en un servidor de pruebas (`TEST_DATABASE_URL`), las tablas con `create table` y cuentas con permisos distintos; el de API
levanta un servicio simulado; el de archivos escribe los datos como CSV.

`partialWriter` es la cuenta que delata una revisión a medias: escribe en una sola tabla, que
no es la primera. Con ella la suite exige que la prueba de conexión no diga `not_detected`. Falta
solo si tu fuente no da permisos por recurso.

`missingRead(marca)` es para un conector sin catálogo, que define lo que lee por opciones o por
lo que se sube: la suite no sabe pedirle algo que no exista, así que se lo entregas tú, con la
marca que te pasa en la ruta o en el nombre (en el conector de API, `path: "/" + marca`). Tiene que
fallar como `configuration`, y el mensaje fijo no puede repetir la marca. Con catálogo no hace
falta: la suite arma sola la ruta que no existe.

Si tu fuente no puede dar algo, el arnés lo omite y **la suite lo salta diciéndolo en el informe**
(sin credencial no hay una equivocada; sin red no hay un servidor al que no se llegue; una fuente
que no admite nombres raros declara `hostileNamesUnsupported` con la razón). Una omisión sin razón
no pasa. Los datos de prueba que pongas son inventados y las contraseñas de prueba tienen al menos
8 caracteres y son reconocibles: la suite las busca en todo lo que el conector entrega o escribe.

Todo el arnés debe poder correr **sin que nadie lo prepare a mano**: si la fuente es un contenedor,
el arnés lo levanta; si no se puede (no hay credenciales), el conector se prueba contra un
simulador, como el de API y el de la bodega.

### Paso 5. Correr la suite

```sh
pnpm conformance packages/connector-hojas-de-calculo/src/testing/harness.ts#hojasDeCalculoHarness
pnpm conformance:connectors connector-hojas-de-calculo   # el tuyo, descubierto como lo hace el CI
pnpm conformance:connectors                              # todos (el de Postgres pide TEST_DATABASE_URL, ver su arnés)
pnpm --filter @mixto/connector-hojas-de-calculo test    # la misma suite desde vitest
```

El informe imprime una línea por comprobación: `PASS`, `FAIL` (con el motivo) o `SKIP` (con la
razón). Sale con 0 si no falla nada. Son 28 comprobaciones: las 22 del ADR 0023, las cuatro que
sumó el ADR 0066 (`read_options`, `parameter_types`, `string_escape` y `single_statement`),
`limits` del ADR 0106 y `formulas` del ADR 0228. Una
`FAIL` te dice cuál comprobación y qué esperaba; corre una sola con `--only id,id`.

Un conector `tabular` que declara `catalog` pasa 18 y salta 10 (las de consultas y las de
capacidades `sql`). Un `sql` con credencial y red pasa 23 y salta 5 (`read_options`, que es de
quien lee recursos, y `formulas`, `estimate`, `async_jobs` y `read_only_session`, si no las declara);
uno local, sin credencial ni red, 19 y 9. **Saltar es válido solo si el informe da la razón y es
cierta**: una prueba que pasa porque casi todo se saltó no prueba nada. Por eso
`conformance.test.ts` exige que _pasen_ las comprobaciones que tu manifiesto hace obligatorias
(`wrong_credential` y `secrets` si tienes un campo secreto, `unreachable` si declaras
`outbound_network`, las de consultas si eres `sql`, `formulas` si las declaras, `read_options` si
lees recursos, `abort` si declaras `cancel`, y siempre las dos de errores y `limits`). La lista sale del manifiesto
(`testing/required-checks.ts`): no hay que cambiarla al cambiar de familia, y conviene que la
mantengas. Solo acepta que se salten tres, y solo con su razón: `no_read_permission` (tu fuente no
tiene permisos), `identifier_names` (tu fuente no admite nombres con comillas, y lo dices con
`hostileNamesUnsupported` en el arnés) y `single_statement` (tu dialecto declara que dos
sentencias se separan sin punto y coma). Cualquier otra saltada hace fallar la prueba.

### Paso 6. Tus propias pruebas

La suite usa las consultas y lecturas más simples posibles; un conector que entiende solo eso
pasa. Todo lo propio de tu fuente lo pruebas tú, en `src/*.test.ts` (vitest): paginación, cada
código de error de la fuente a su clase, tipos raros, un servidor que se corta a la mitad, que un
secreto no aparece en un mensaje. Mira `packages/connector-api/src/connector.test.ts` como molde.

**Si tu conector carga recursos** (declara `resource` y la app guarda lo que lee en el almacén),
trae además dos pruebas que viven en la app, porque lo que prueban es el camino entero y no solo tu
carpeta. Son archivos nuevos: no cambian ninguno que ya exista.

- **Su prueba en la app**, contra la base y el almacén de verdad: cargar, consultar desde un
  dataset, refrescar y ver el cambio, las formas de fallar (la carga anterior queda entera), los
  permisos y que ningún secreto salga por ninguna salida. Moldes:
  `apps/web/src/server/resource-load.test.ts` (tarea 28) y `resource-load-spreadsheet.test.ts`
  (tarea 23).
- **Su recorrido**, de punta a punta en el navegador: la conexión, la carga, el dataset en el
  editor y el refresco. Moldes: `apps/web/e2e/recurso-api.spec.ts` (tarea 28) y
  `apps/web/e2e/planilla.spec.ts` (tarea 23).

### Paso 7. Las reglas del repo

Antes de dar el conector por listo corre, desde la raíz: `pnpm lint`, `pnpm typecheck`,
`pnpm test` (necesita el Postgres y el S3 de pruebas, ver la sección 2), `pnpm build` y
`pnpm check:agnostic`, y busca lo que el generador dejó por escribir (`grep -rn TODO
packages/connector-<id>`). Lo que mira cada una y te puede tocar:

- **Agnosticismo.** Ningún archivo nombra una marca ajena o un cliente, ni fija una zona horaria
  ni una moneda. Los ejemplos y los datos de prueba son inventados. Un conector **puede** nombrar
  las direcciones públicas de su propia fuente (por ejemplo, un dominio de una nube): declara cuáles
  en su `package.json`, y solo vale dentro de su carpeta:

  ```json
  "mixto": { "platforms": ["googleapis"], "conformance": "src/testing/harness.ts#miArnes" }
  ```

  `platforms` son los nombres de la lista de `scripts/agnostic.config.json` que tu conector
  necesita. Una plataforma que no declaras sigue prohibida.
- **Dependencias.** Declara en tu `package.json` los paquetes del repo que usas. `core` no importa
  a nadie y nadie importa `apps/web`.
- **Ningún conector depende de otro.** Tu `package.json` no declara ningún `@mixto/connector-*`,
  en ningún campo de dependencias: quitar un conector es borrar su carpeta, y eso deja de valer si
  otro lo usa. Lo mira `pnpm lint` (`check:deps`), y `scripts/conectores-independientes.test.mjs`
  borra cada conector en una copia y comprueba que los demás instalan.
- **Lo que dos conectores comparten va en `packages/source-kit`** (`@mixto/source-kit`, ADR 0095),
  nunca en uno de ellos: se mueve allí, se le suma su línea de `exports` y cada conector que lo usa
  lo declara. Hoy trae la inferencia y la conversión de celdas (`./cells`), los topes de una tabla
  de texto (`./limits`), la llave de una cuenta de servicio (`./service-account`), un cliente HTTP
  por `context.network` (`./http`) y los lectores de archivos (ver "`tabular` con contenido subido"
  en la sección 5). Ese paquete
  corre dentro de los conectores, con sus credenciales, así que le valen las mismas reglas: todo su
  código vive en su `src/` (paso 8), no sale a la red por su cuenta y no depende de ningún
  conector. Un cambio en `packages/source-kit/src/` pasa por la misma revisión que el `src/` de un
  conector.
- **El arnés se descubre solo.** `mixto.conformance` en tu `package.json` (`archivo#exportación`)
  es lo que lee `pnpm conformance:connectors`, que es lo que corre el CI. Un conector sin esa línea
  hace fallar el comando; no se salta en silencio.
- **Textos y colores.** Un conector no dibuja pantallas: sus textos van en el manifiesto, en `es` y
  `en`. Si tu fuente necesita una pantalla propia, no es de esta guía.
- **Todo documento guardado lleva su versión de esquema**: por eso `settingsVersion` y `upgrades`.

### Paso 8. Instalarlo en la app

No hay nada que hacer: la app lleva **todos** los conectores de `packages/connector-*` y los
descubre sola (ADR 0081). Lo que hace falta ya lo hiciste en los pasos anteriores:

1. `package.json` del conector, con `"name": "@mixto/connector-<id>"`, `"exports"` apuntando a su
   `src/index.ts` y `"mixto": { "factory": "createHojasDeCalculoConnector", ... }`: el nombre de la
   función que crea el conector. `pnpm connector:new` ya lo deja escrito. La función puede crear
   también una lista, cuando un mismo código sirve para varios tipos de conexión que declaran cosas
   distintas (MySQL y MariaDB): cada uno con su `id` y su caso de la imagen (paso 9).
   **Todo el código del conector que la app carga vive en su `src/`** (ADR 0094): `exports` (y
   `main`, `module`, `types`, `imports` si los pones) solo apuntan a archivos de `./src/`, cada
   entrada escrita entera: sin `..`, sin comodines (`"./*": "./src/*"` no vale) y sin enlaces
   simbólicos. La carpeta del conector es una carpeta de verdad (no un enlace a otra), su `src/`
   se llama así, en minúsculas, y bajo `src/` no hay enlaces ni una carpeta `node_modules`. Ningún
   archivo de `src/` importa nada de fuera de `src/` (ni `../lib`).
   Lo que no sea `src/` (la carpeta `imagen/`, por ejemplo) la app no lo carga. La regla de rutas
   sensibles revisa aparte todo cambio en `src/`; por eso no puede haber código que la app lleve
   y que viva en otro lado. Si no se cumple, la instalación y la generación del registro fallan
   nombrando el conector y el campo o el archivo, y `pnpm check:deps` nombra el import.
2. `pnpm install`: `.pnpmfile.cjs` le suma el conector a la app (`@mixto/web`) y escribe el
   conector en `pnpm-lock.yaml` (no se edita a mano). Sube tu carpeta y el lockfile.

En cada `build`, `dev`, prueba y `typecheck` de la app, `scripts/generar-conectores.mjs` arma
`apps/web/src/server/connectors.generated.ts` (no se sube al repo) con un `import` por conector, y
`connectors.ts` los registra. Con eso la app lo muestra en la galería de "Nueva conexión", dibuja su
formulario desde el manifiesto, cifra sus secretos, explora su catálogo y lo ofrece en los datasets,
sin cambiar rutas ni pantallas. **No** hay que tocar `apps/web/package.json`, `connectors.ts`,
`next.config.ts`, el `Dockerfile` del modo servidor, el CI, la regla de agnosticismo, la lista de
recorridos ni la prueba de la imagen (cada conector trae su caso, paso 9).

Si algo está mal, el armado se detiene con un error que nombra el paquete: una carpeta
`packages/connector-*` sin `package.json` o con otro nombre, sin `mixto.factory`, o cuya función no
existe; un `exports` que sale de `src/` o usa un comodín; un enlace simbólico en el lugar de la
carpeta o bajo `src/`; dos conectores con el mismo `id`; o un conector que `pnpm install` todavía
no enlazó a la app. Nada se salta ni se pisa en silencio. La plantilla (`mixto.template: true`) es
la única carpeta que la app no lleva.

### Paso 9. El caso de la imagen (`imagen/caso.mjs`)

Mixto Lab se instala como una imagen de Docker (`deploy/server/Dockerfile`), y un conector puede
funcionar en el repo y no dentro de ella: una dependencia que la imagen no instala, un binario que
falta, una ruta que cambia. La prueba de la imagen (`deploy/server/image-connectors.test.mjs`)
construye la imagen de verdad, la levanta con un Postgres temporal y le corre a cada conector su
caso. Es lo que te dice, antes de entrar a main, que tu conector sirve en una instalación (ADR 0087).

**El caso viaja con el conector**, en su carpeta y fuera de `src/` (no es código del producto):

```text
packages/connector-<id>/imagen/caso.mjs             obligatorio; `pnpm connector:new` lo deja escrito
packages/connector-<id>/imagen/caso-<otro>.mjs      uno por cada conector más del mismo paquete
packages/connector-<id>/imagen/fuente-simulada.mjs  solo si tu fuente no corre en la prueba
```

**Si tu fuente es un servidor que corre en un contenedor** (un MySQL, por ejemplo), `caso.mjs`
exporta además `servicio`: `{ imagen, entorno, listo }`, con la imagen de etiqueta fija, sus
variables y el comando que sale bien cuando ya atiende. La prueba lo levanta en la red de la app y
tu caso lo alcanza con `ctx.servicio(connectorId)`: `{ host, exec(args, { input }) }`. La clave que
necesite la inventa el propio módulo al cargar. El modelo está en `packages/connector-mysql/imagen/`.

La prueba descubre los casos como la app descubre los conectores (`scripts/connectors-installed.cjs`
y `scripts/imagen-casos.mjs`): **no hay lista que anotar** y no se toca nada de `deploy/`. Un
conector sin `imagen/caso.mjs` hace fallar la prueba con un mensaje que lo nombra; nunca se salta.

`caso.mjs` exporta el `id` de tu manifiesto (`connectorId`) y una función `run(ctx)` que lanza si algo
falla (usa `node:assert/strict`). Todos los casos cargan en el mismo espacio: dale a tus tablas un
nombre que ningún otro caso use (por ejemplo, con el de tu conector), o la carga choca con
`table_taken`. `ctx` trae `api(ruta, opciones)` (llama a la app, en el espacio de la
prueba, y devuelve `{ status, text, json }`), `db` y `psql(sql)` (un Postgres temporal, para sembrar
datos) y `fuenteUrl(id)` (dónde atiende tu fuente simulada). Los modelos están en
`packages/connector-postgres/imagen/` (con una base de verdad), `packages/connector-api/imagen/` y
`packages/connector-bigquery/imagen/` (con fuente simulada) y `packages/connector-files/imagen/`
(sube un archivo y lo consulta).

**Qué tiene que probar un caso**, todo contra la imagen en marcha y no contra el código del repo:

1. **Que la conexión se prueba**: `POST /connections/test` con una configuración válida y
   `report.ok === true`. Es lo que ejercita el driver y sus dependencias tal como la imagen las instaló.
2. **Que se guarda**: `POST /connections` responde 201 (cifra los secretos con la clave de la imagen).
3. **Que lee algo de la fuente**: una consulta (`POST /queries/run`), o la carga de un archivo, y las
   filas que vuelven son las esperadas. Una conexión que abre y no lee no prueba el driver.
4. **Datos inventados**, y ningún secreto real: la fuente es la tuya de mentira.

La plantilla trae solo el piso (que la imagen lleve tu conector y la app lo anuncie) y un `TODO`:
cuando el driver exista, el caso tiene que llegar hasta el punto 3. Si tu fuente no puede correr en
un contenedor de la prueba, escribe `imagen/fuente-simulada.mjs`: un módulo **sin imports** cuyo
`export default async (req, res, p) => …` responde y devuelve `true` si atendió la petición (`p`:
`{ path, method, headers, readJson(req), sendJson(res, status, cuerpo) }`). La prueba la corre en la
misma red que la app, bajo `http://mock-sources:8080/<id>/`; tu caso lee la dirección con
`ctx.fuenteUrl(id)`. Para probarla en tu máquina:

```sh
node --test deploy/server/image-connectors.test.mjs      # pide Docker; construye la imagen entera
```

**Cuándo corre.** En el CI, y en el control local, solo si el cambio puede afectar la imagen:
`node scripts/imagen-afectada.mjs <base> <punta>` escribe `si` o `no` mirando qué archivos cambiaron
(`deploy/`, el lockfile, `pnpm-workspace.yaml`, los `package.json`, `.pnpmfile.cjs`, los guiones que
arman el registro y la carpeta de un conector, la tuya incluida). Ante la duda dice `si`. Un cambio
solo de código de la app no la corre.

## 4. Qué archivos cambian fuera de tu carpeta

El criterio de la fase es que sumar un conector no modifique ningún archivo fuera de su carpeta
salvo el lockfile, y hoy se cumple (ADR 0081; antes tocaba dos archivos de la app, ADR 0044). Lo
mide en una copia del repo `packages/connector-plantilla/verificacion/crear-conector.test.ts`, que
corre en `pnpm test`:

| Acto                                                                                       | Archivos fuera de la carpeta del conector | Por qué                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Crear** el conector, instalarlo, que pase la suite, el lint, los tipos y el agnosticismo | Solo `pnpm-lock.yaml`                     | Es un archivo generado: `pnpm install` lo escribe al sumar un paquete al workspace. Nadie lo edita. No se puede evitar con pnpm                                                                                            |
| **Instalarlo** en la app                                                                   | Ninguno                                   | `.pnpmfile.cjs` le suma a la app todo `packages/connector-*` al instalar, y el registro de la app se genera en cada build, prueba y arranque de desarrollo (`apps/web/src/server/connectors.generated.ts`, que no se sube) |

Un conector que carga recursos suma además su prueba en la app y su recorrido (paso 6): son
archivos nuevos en `apps/web`, y no cambian ninguno que ya exista. Y si necesita código que ya
tiene otro conector, ese código se mueve a `packages/source-kit` (paso 7): mover el archivo sí
toca al otro conector, una sola vez, y no se le abre un `exports` a ningún conector.

Lo que antes tocaba y hoy no: la lista de transpilación de `next.config.ts` (ADR 0044), los pasos
de conformidad del CI, la lista `platformAllowedDirs` de la regla de agnosticismo, los recorridos,
y desde la tarea 27 `apps/web/package.json` y `apps/web/src/server/connectors.ts`.

**La regla de dependencias sigue entera.** "Cada paquete declara en su `package.json` los paquetes
del repo que usa": para la app, esa declaración es su `package.json` más lo que `.pnpmfile.cjs`
le suma, y `pnpm check:deps` comprueba que el lockfile instale exactamente eso para `apps/web`.
Es código que corre al instalar: su huella queda en `pnpm-lock.yaml` (`pnpmfileChecksum`) y
`pnpm install --frozen-lockfile` falla si el archivo cambió sin el lockfile.

### Cómo se comprueba

`pnpm test` corre `verificacion/crear-conector.test.ts` en `packages/connector-plantilla`. Hace una
copia desechable del repo, crea ahí un conector inventado (`hojas-inventadas`) con
`pnpm connector:new`, le corre `pnpm install`, los tipos, sus pruebas, la suite de conformidad por
comando y por el descubrimiento del CI, el lint y las reglas de dependencias y de agnosticismo, y
compara el contenido de cada archivo antes y después. Después mira que la app lo vea: que su
registro generado lo importe, que sus tipos compilen y que su registro lo liste. Y que la regla de
dependencias falle si el lockfile no calza, que la instalación congelada falle si cambia
`.pnpmfile.cjs` sin su huella, y que un conector a medias detenga el armado con un error.

Falla si cambia algo fuera de la carpeta que no sea el lockfile, si aparece un archivo que nombra
a los conectores en la app, si pasan menos de 15 comprobaciones, o si esta guía no nombra
`pnpm-lock.yaml` y `.pnpmfile.cjs`.

**Lo que no mide**: que la app se construya (`pnpm build`) y funcione de punta a punta con el
conector instalado. Eso lo corren el CI y el control local en el PR que instala un conector de
verdad (ADR 0081).

## 5. Lo que cambia para cada familia

### `sql`

Declara además un `dialect` en el manifiesto (el motor arma la consulta con él):

- `name`: el nombre de tu variante de SQL, en minúsculas, números, guiones y guion bajo (hasta 40
  caracteres, empezando con letra): `mi-sql`. Lo ve quien escribe la consulta, una persona o el
  agente.
- `identifierQuote`: `double_quote`, `backtick` o `bracket`.
- `identifierEscape`: `doubled` (la comilla se repite) o `backslash` (se le antepone una barra
  invertida). **Se declara mirando la documentación de la fuente**, no por parecido con otra: un
  valor equivocado deja que un nombre armado a propósito cierre las comillas y siga como consulta.
- `stringEscape`: lo mismo para los **textos entre comillas simples**: `doubled` (`''`) o
  `backslash` (`\'`, y la barra también se escapa). No tiene por qué ser igual al de los nombres:
  hay fuentes que repiten la comilla en los nombres y leen la barra invertida en los textos. Con
  él leen tu consulta el analizador y el filtro de solo lectura. Si tu fuente lo cambia con un
  ajuste del servidor, fíjalo al abrir la sesión (Postgres lo hace en `connection.ts`).
- `statementSeparator`: `semicolon` si dos sentencias necesitan un punto y coma entre ellas, u
  `optional` si basta un espacio o un salto de línea. Con `optional` el filtro de solo lectura
  rechaza además las palabras que abren una sentencia (`drop`, `create`, `exec`...); si tu fuente
  tiene otras, súmalas a `STATEMENT_START_WORDS` de `packages/query/src/read-only.ts`, con su
  prueba. Declarar `semicolon` en una fuente que no lo pide deja pasar `select 1 drop table t`.
- `parameters`: un objeto con su estilo: `{ style: "numbered", prefix: "$" }` (`$1`),
  `{ style: "positional" }` (`?`), `{ style: "named", prefix: "@" }` (`@p1`) o `{ style: "inline" }`.
  Los valores **nunca** se pegan en el texto: viajan aparte con su tipo. Con `inline` (una fuente sin
  parámetros) debes entregar además `literal`, tu función de escape, y la suite la ataca con
  valores armados para romper la consulta.
- `parameterTypes` (opcional): cómo se llama en tu fuente el tipo de cada parámetro
  (`{ integer: "bigint", decimal: "numeric", ... }`; el texto no lleva). Con eso el motor escribe
  la marca con su tipo, `CAST($1 AS bigint)`, y un parámetro es del tipo que se declaró aunque no
  tenga una columna al lado (`{{a}} < {{b}}`). **Decláralo si tu fuente recibe los valores como
  texto y adivina su tipo por el lugar** (Postgres). Si los recibe con su tipo por el protocolo
  (la bodega), no declares nada. `datetime` son dos claves: `instant` (termina en `Z`) y
  `datetime` (hora de reloj). La suite lo comprueba comparando dos parámetros sin columna. Los
  elementos de una lista (`id in ({{ids}})`) van siempre con la marca sola, declares lo que
  declares: tienen al lado una columna que les da tipo.
- `rowLimit`: `limit`, `fetch_first`, `top` o `none`.
- `grouping` (opcional): cómo compara tu fuente un texto letra por letra. Declararlo promete que
  la fuente acepta la consulta del autor dentro de otra (ADR 0226). Prueba también si conserva el
  orden de esa consulta: si lo pierde al numerar las filas, declara `losesQueryOrder`; si lo pierde
  hasta al filtrarlas, además `filteringLosesOrder` ([ADR 0267](../adr/0267-mariadb-resume-en-la-fuente.md)).
- `formulas` (opcional, pide `grouping`): una plantilla por cada operación de una fórmula, con sus
  huecos numerados (`divide: "({0} / NULLIF({1}, 0))"`). La lista, con lo que tiene que dar cada
  una, está en `FORMULA_OPERATIONS` (`packages/connectors/src/manifest.ts`), y `formula-postgres.ts`
  es el molde. Sin declararlo, tu conector no calcula fórmulas en la fuente. **Una plantilla
  que se ve bien suele fallar en una orilla** (el último día del mes, un texto con tilde, dividir por
  cero): declárala solo si puedes probarla contra una base de verdad. La comprobación
  `formulas` la compara con el cálculo del servidor; para eso, tu arnés carga la tabla
  `fixture.formulas` y dice dónde quedó con `formulasPath()`. Si tu fuente guarda menos fechas y horas
  que los años 0001 a 9999, dilo con `instantRange`.
- `exactNumbers` (opcional): cuántas cifras enteras y cuántos decimales guarda tu fuente en un número
  exacto, si tiene tope. Declararlo junto con `formulas` pide tres operaciones más (`fits`, `multiply` y
  `short_float`), porque **una cuenta que no cabe tiene que fallar, nunca dar otra cifra**. Antes de decir
  que no hay tope, multiplica dos números largos y pasa uno por una subconsulta: hay fuentes que
  recortan sin avisar. `packages/connector-mysql/src/formulas.ts` es el molde ([ADR 0266](../adr/0266-las-formulas-en-mysql.md)).
- `valueTypes` (opcional): el tipo de columna que guarda cada valor de una fórmula. Solo si tu fuente no sabe nombrar un
  valor sin decir de qué tipo es: entonces la plantilla `once` lo escribe con `{3}`
  ([ADR 0270](../adr/0270-las-formulas-en-mariadb.md)). Prueba tus plantillas en varias versiones de tu fuente: si alguna
  da otra cifra, la sesión lo revisa antes de correr la fórmula, como en `packages/connector-mysql/src/formula-check.ts`.
- `nestedSelects` (opcional): cuántos `SELECT` admite tu fuente uno dentro de otro, sin contar el de afuera, si tiene
  tope. Se compara con la consulta terminada: la que lo pasa se rechaza antes de enviarla, con su motivo.

La sesión tiene `execute(consulta, parámetros, límites)` en lugar de `read`.

**Convertir la plantilla a `sql` son seis cambios.** Los hace y los mide
`packages/connector-plantilla/verificacion/conversion-a-sql.test.ts`, que corre en `pnpm test`:
con la credencial y la red de la plantilla, la suite pasa 23 comprobaciones y salta 5
(`read_options`, y `formulas`, `estimate`, `async_jobs` y `read_only_session`, que no se declararon).

1. `manifest.ts`: `family: "sql"`, quita `resource` y agrega `dialect`.
2. `source.ts`: en `SourceLink`, `scan(path, call)` pasa a `execute(sql, params, call)`, que
   devuelve lo mismo (`columns` y `rows`). Un error de la consulta es `syntax`.
3. `connector.ts`: en la sesión, `read` pasa a `execute(request, call)`, que llama a
   `link.execute(request.sql, request.params, call)` y reparte en lotes con `request.limits`.
   Ya no hay `firstRows`: los límites los trae la petición.
4. `testing/fake-source.ts` (o tu fuente de prueba): que entienda las consultas que arma la suite
   con el dialecto. Son pocas formas, y están listadas en
   `packages/connectors/src/conformance/harness.ts`:
   - `SELECT * FROM <tabla> [WHERE <columna> = <valor>]`, donde el valor es la marca (sola o con
     su tipo, `CAST(<marca> AS <tipo>)`, si declaras `parameterTypes`) o un texto entre comillas
     simples escrito con tu `stringEscape`;
   - `SELECT * FROM <tabla> WHERE <valor> < <valor>`, dos parámetros sin columna al lado;
   - dos de esas seguidas sin punto y coma, que tienen que fallar si declaras `semicolon`;
   - una mal escrita y, si declaras `read_only_session`, un `DELETE` con la cuenta `writer`.

   Una consulta mal escrita, o una tabla o columna que no existe, es `syntax`. Y como en SQL,
   comparar con un parámetro nulo no devuelve filas: la suite lo comprueba. **Con una base de
   verdad no hay nada que escribir.** Con una fuente de mentira en memoria tampoco, si tu
   dialecto usa comillas dobles y marcas `$n`: `planMemoryQuery`, de
   `@mixto/connectors/testing`, lee justo esas consultas y elige las filas (es lo que usa la
   prueba de arriba). Con otro dialecto, parte de ese lector
   (`packages/connectors/src/testing/memory-sql-connector.ts`) o del de la bodega
   (`packages/connector-bigquery/src/testing/sim-sql.ts`).
5. `testing/harness.ts`: quita `read` y, si declaras `cancel`, pon `slow: { sql: "SELECT * FROM
   <tabla lenta>" }`, con la tabla citada por `qualifiedName(manifest.dialect, ruta)`.
6. `index.ts`: quita la exportación de los campos del recurso, que ya no existen.

`conformance.test.ts` no cambia. Modelos completos: `packages/connectors/src/testing/memory-sql-connector.ts`
(todas las capacidades, sobre una fuente en memoria), `memory-inline-connector.ts` (dialecto
`inline` con `literal` y escape de barra invertida), `packages/connector-postgres` (parámetros
nativos, sesión de solo lectura, cancelación) y `packages/connector-bigquery` (estimación,
trabajos que se recogen después, límite de bytes).

### `api`

Igual que `tabular`: `read(recurso, opciones, límites)`. Lo propio es todo lo que rodea al HTTP: la
credencial va en una **cabecera, nunca en la dirección**; las peticiones salen por
`context.network.fetch`, que revisa el destino en cada salto; las redirecciones se siguen solo
dentro del mismo origen; se paginan con un tope de páginas y de peticiones, y se aplana el JSON a
filas. Mira `packages/connector-api` (ADR 0036). El arnés levanta un servicio simulado.

### `tabular` con contenido subido (archivos)

Si el contenido lo sube una persona, declara `resource.upload` y `read` recibe `request.upload`
(`stream()` entrega los bytes) y `request.typeOverrides` (los tipos que la persona corrigió a mano:
entrégalos con ese tipo o falla con `configuration`). Un conector así puede no tener credencial ni
red: el arnés omite `wrongCredential` y `unreachable` y la suite salta esas dos comprobaciones.
Mira `packages/connector-files` (ADR 0040).

`resource.upload` tiene dos partes, las dos obligatorias:

```ts
upload: {
  // Las que aceptas: sin punto, en minúsculas, sin repetir.
  extensions: ["csv", "xlsx"],
  // Cuáles de esas son texto, y en qué codificaciones puede venir cada una.
  text: [{ extension: "csv", encodings: ["utf-8", "windows-1252"] }],
},
```

- **`text` dice qué es texto.** Una extensión que está en `text` es texto; una aceptada que no está
  no lo es (un libro de cálculo, que es un zip). Si ninguna es texto, escribe `text: []`: no hay
  valor por defecto, porque cualquiera sería una suposición sobre tus archivos.
- **Las codificaciones van con su nombre de `TEXT_ENCODINGS`** (`packages/connectors/src/uploads.ts`):
  las del estándar de codificación de la web, que es lo que lee el decodificador de la plataforma,
  como `utf-8`, `windows-1252`, `utf-16le` o `shift_jis`. Otro nombre de la misma codificación
  (`latin1`, `utf8`) se rechaza, y el error dice cuál escribir. Declara solo las que tu conector
  sabe leer: la plataforma acepta un archivo que sea texto en cualquiera de ellas.
- **Lo que la revisión rechaza** al registrar tu conector (`defineConnector` y `checkConnector`),
  con un error que dice qué falta y dónde: que falte `text`; una extensión de texto sin
  codificación; una codificación que la plataforma no conoce, o repetida; una extensión de texto
  que no está entre las aceptadas, o declarada dos veces.
- **Lo que hace la plataforma con eso.** Al completar una subida de una extensión de texto, mira
  los primeros 8 KiB y la rechaza (`not_text`) si no son texto en ninguna de tus codificaciones:
  con controles que ningún texto lleva (un nulo, por ejemplo) o con bytes que ninguna lee (ADR 0079).
  Tu conector no ve ese archivo. Una extensión que no es texto pasa sin esa revisión: **lo que
  trae lo revisas tú** al leer, y si no lo puedes leer fallas con `configuration`. Si la versión
  instalada de tu conector ya no acepta la extensión de una subida que empezó antes, la subida se
  quita al completarla, con `unsupported_extension`.
- **Una codificación amplia pesa en la revisión.** Con `utf-16le` o con una que lee cualquier byte
  (`windows-1252`, `x-user-defined`), más archivos que no son texto pasan la revisión: los ves tú al
  leer. Declara las que de verdad necesitas.
- **Qué comprueba la suite.** La comprobación `manifest` mira que lo que sube tu arnés calce con la
  declaración: que subas solo si declaras `upload`, que cada archivo tenga una extensión aceptada
  y que el comienzo de cada archivo de una extensión de texto sea texto en tus codificaciones, con
  la misma regla de la plataforma. Si no, la plataforma rechazaría el archivo con que se prueba tu
  conector. De la lectura lenta (`slow`) mira solo el nombre.
- **Si declaras `upload`, tu arnés sube.** Al menos una de las dos tablas que la suite lee de tu
  conector (`types` y `long`) tiene que llegar como archivo subido (`read(tabla)` con `upload`). Si
  tu conector además lee de un catálogo y tu arnés pide todo por ahí, `manifest` falla: la suite no
  leería ninguna subida y tu declaración pasaría sin que nadie la mire. La lectura lenta no cuenta.

La regla de qué es texto (`looksLikeText`, `TEXT_SNIFF_BYTES`) y la extensión de un nombre
(`uploadExtensionOf`, lo que sigue al último punto, en minúsculas) están en `uploads.ts`, y las usan
igual la plataforma y la suite.

**Para leer un CSV, un libro de Excel o un JSON, no escribas tu lector.** `@mixto/source-kit/file-reader`
(`readFile`) es la lectura que usan el conector de archivos y el de archivo remoto: el mismo archivo
da la misma tabla, subido o leído de afuera (ADR 0108). Recibe el contenido como una subida
(`UploadedContent`) y qué es (`kind`: texto, libro, JSON o JSON Lines), y devuelve el cursor de
filas, con la
inferencia de tipos, los topes y los lotes ya resueltos. Las opciones de lectura de un archivo (sus
campos en el manifiesto y su validación) están en `./file-options`, el lector de CSV en `./csv` y
el de libros `.xlsx`, con sus topes de lo descomprimido, en `./workbook`. Si el contenido no llega
de una subida de la plataforma, pásalo por `textChecked` antes de leerlo como texto: es la misma
revisión que hace la plataforma con una subida (ADR 0100). Las pruebas tienen sus armadores en
`./testing/csv-text` y `./testing/workbook`.

### Una fuente sin red ni credencial

Un archivo del servidor o algo embebido. La revisión de la tarea 20 lo probó con un conector
inventado de la familia `sql` sobre un archivo SQLite local. Hoy lo mide la misma prueba de la
conversión (`verificacion/conversion-a-sql.test.ts`, la variante local): la suite pasa 19
comprobaciones y salta 9, cada una con su razón. Lo que cambia:

- **Manifiesto:** ningún campo `secret`, y `local_files` en vez de `outbound_network` (los datos
  de la conexión pueden ser solo la ruta del archivo). `local_disk` es otra cosa: un disco para
  archivos temporales.
- **Driver:** entrega `open(config, context)` en vez de `resolve` y `connect` (`LocalDriver`, en
  `source.ts`). No hay servidor que encontrar: la prueba de conexión no informa el paso `resolve`,
  y nadie te pide un destino de red. Si tu fuente tampoco tiene credencial, tu `SourceLink` no
  trae `authenticate` y ese paso tampoco se informa. `open` comprueba que el archivo existe
  (`configuration` si no).
- **Permisos:** abrir el archivo para leer es trabajo de `checkRead`, que lanza `permission` si
  no se puede: así, "una cuenta que entra y no puede leer" es un archivo sin permiso de lectura.
  `detectWrite` mira si el archivo se puede escribir.
- **Arnés:** omite `wrongCredential` y `unreachable` (la suite los salta con su razón). Arma
  `config` con un archivo de solo lectura, `writer` con una copia que se puede escribir (para que
  la prueba de conexión avise) y `noReadPermission` con un archivo sin permiso de lectura.
  `network` puede ser `createTestContext().network`, de `@mixto/connectors/testing`.
- **`conformance.test.ts`:** no cambia.

**Cuidado con lo que lees.** Un conector local lee del servidor donde corre la instalación, y
hoy nada le impide leer cualquier archivo que el proceso pueda abrir. El contrato todavía no tiene
una puerta a los archivos, como la de la red, donde la instalación diga qué carpetas se pueden
leer (ADR 0066, queda abierto). **Un conector local no entra a main sin ella**: si vas a escribir
uno, esa puerta es lo primero.

## 6. Lo que la suite no comprueba (lo pruebas tú)

- Que un resultado **se corte e informe** al llegar al límite: lo hace el motor, que cuenta. La
  suite solo exige que no entregues menos que el límite y que termines a tiempo al cancelar.
- Que entregues **por partes de verdad** (`streaming`): solo se comprueba el protocolo de lotes.
- Consultas más largas o complejas que las de la suite, o más de un recurso a la vez.
- Que `identifierEscape` sea el de tu fuente **cuando la fuente no admite nombres raros**: con
  `hostileNamesUnsupported`, `identifier_names` se salta y el escape queda sin probar. Verifícalo
  contra la documentación de la fuente y deja la prueba escrita.
- Que el mensaje fijo no repita datos de la **conexión** (servidor, usuario): no hay forma de
  buscarlos sin falsos avisos. Las contraseñas sí se buscan.
- Que `cancel` detenga de verdad el trabajo, si tu arnés no entrega `activeWork`: sin él la suite
  no lo ve. Entrégalo siempre que tu fuente deje contar lo que está corriendo.
- La seguridad propia de tu fuente: qué sentencias o funciones pueden escribir aunque la consulta
  empiece con `SELECT`. La credencial de solo lectura es la garantía real.
- Que `read_only_session` la decida **la fuente** y no un filtro tuyo: la suite manda un `DELETE`
  con una cuenta que escribe y exige que se rechace, y eso lo pasa igual un filtro de texto bien
  hecho. Deja escrito en el ADR de tu conector cuál de las dos formas usa tu fuente.
- Que `detectWrite` mire **todo** antes de decir `not_detected`, si tu arnés no entrega
  `partialWriter`.
- Que tu `stringEscape` sea el de la fuente con **cualquier ajuste del servidor**: la suite corre
  contra tu fuente de prueba, con sus ajustes de fábrica.
- Que **leas cada codificación que declaras** en `resource.upload.text`: la suite mira que tu
  archivo de prueba sea texto en alguna, no que tu conector las lea todas. Prueba un archivo en
  cada una (`packages/connector-files/src/connector.test.ts` lo hace con windows-1252).
- Que **rechaces lo que no puedes leer** de una extensión que no es texto: la plataforma no lo
  revisa por ti. Un archivo roto o de otro formato con esa extensión falla con `configuration`.
- Las **extensiones que tu arnés no sube**: la suite mira solo los archivos que le entregas. Si
  declaras `csv` y `tsv` y subes solo `.csv`, de `tsv` no mira nada. Prueba un archivo de cada
  extensión que declaras.

## 7. Lo que el contrato todavía no dice

La segunda ronda del contrato (ADR 0066, aprobada por el equipo el 20-nov-2026) cerró siete de los
huecos que esta sección listaba. Primero lo que se cerró, con lo que haces ahora; después lo que
sigue abierto. **Lo abierto no se cambia aquí:** el contrato lo decide el equipo.

### Lo que cerró la segunda ronda

| Hueco                                                              | Cómo quedó                                                                                                                                                              |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| La suite no podía provocar "un recurso que no existe" sin catálogo | El arnés entrega `missingRead(marca)`, obligatoria sin catálogo. `error_classes` y `error_messages` ya no se saltan (paso 4).                                           |
| `checkConnector` no validaba las opciones de `read`                | Las valida y completa el contrato antes de llamar a `read`. No las revises de nuevo (paso 3, regla 7).                                                                  |
| El dialecto no declaraba el escape de los textos                   | `stringEscape`, obligatorio y sin valor por defecto. Lo comprueba `string_escape` (sección 5).                                                                          |
| El dialecto no declaraba la marca de un parámetro con su tipo      | `parameterTypes`: el motor escribe `CAST($1 AS bigint)`. Nadie tiene que escribir `{{n}}::int`. Lo comprueba `parameter_types` (sección 5).                             |
| Sentencias sin punto y coma                                        | `statementSeparator`, obligatorio y sin valor por defecto. Lo comprueba `single_statement` (sección 5).                                                                 |
| Qué promete `read_only_session`                                    | El efecto, y que decide la fuente: sesión de solo lectura, o clasificar cada sentencia. La bodega la declara (paso 2).                                                  |
| Una fuente local no tenía requisito ni paso propio                 | Requisito `local_files`; la prueba de conexión informa solo los pasos que aplican; la plantilla admite un driver local (sección 5, "Una fuente sin red ni credencial"). |

Dos cosas más que quedaron escritas: `not_detected` es una revisión completa de los permisos de
escritura (paso 3), y un número de más de 1.000 dígitos llega como nulo también si tu librería lo
entrega como `bigint`.

**Lo que cuesta la marca con tipo**, para que lo sepas al declarar `parameterTypes` (medido contra
Postgres 16 en `packages/connector-postgres/src/postgres.dialect.test.ts`): un parámetro número
que no se declaró entero viaja como decimal y, comparado con una columna entera, la base no usa
su índice; un número comparado con una columna de texto deja de correr; y donde la base pide un
entero chico (`left(nombre, {{n}})`) hay que seguir escribiendo la conversión. Cuando la fuente
rechaza una consulta así, el editor le dice a la persona con qué tipo viajó cada parámetro y qué
declarar. Las listas no pagan nada de esto: van sin tipo, como antes.

### Lo que cerró la versión 3

La versión 3 (ADR 0100, 22-nov-2026) cerró un hueco que dejó la revisión de que una
subida es texto (ADR 0079): el contrato no decía qué subidas son texto, y la plataforma revisaba
todas como si lo fueran, con las codificaciones que leía del campo `encoding` del conector de
archivos (y solo `utf-8` si un conector no tenía ese campo).

| Hueco                                                                         | Cómo quedó                                                                                                                                                 |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El contrato no decía qué subidas son texto ni en qué codificaciones           | `resource.upload.text`, obligatorio y sin valor por defecto: cada extensión de texto con sus codificaciones. Las demás aceptadas no son texto (sección 5). |
| La revisión de texto leía las codificaciones de un campo con nombre fijo      | Las lee de `resource.upload.text`. El nombre de tus campos no importa.                                                                                     |
| Una subida que no es texto (un libro de cálculo) se rechazaba como `not_text` | Si no la declaras texto, pasa sin esa revisión y la revisas tú al leer.                                                                                    |

**De la 2 a la 3 cambia un número y, si tienes subidas, una lista.** `contract: 3` en el manifiesto
y, si declaras `resource.upload`, su `text`. Un conector escrito para la 2 se rechaza al
registrarlo. Nada guardado cambia: el manifiesto no se guarda.

### Los límites llegan revisados

Un cambio del 22-nov-2026 (ADR 0106, decisión del equipo) cerró un hueco que dejó la revisión del
conector de API (ADR 0072): el contrato no revisaba los límites que recibe un conector, y uno que
no se defendía perdía su tope con un `NaN` (comparar con `NaN` da siempre falso). El conector de
API leyó 40 MiB así.

| Hueco                                                     | Cómo quedó                                                                                                                             |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `checkConnector` no revisaba los límites de cada llamado  | Los revisa en `execute`, `read`, `start` y `collect`, y `maxResources` en `introspect`, antes de llamar a tu método (paso 3, regla 8). |
| Cada conector tenía que defenderse solo de un límite malo | Un límite que no es un número finito y mayor que 0 falla con un error interno (`invalid_limits`) que dice cuál y por qué, y se anota.  |
| La suite no lo comprobaba                                 | La comprobación `limits` lo exige a todo conector (paso 5).                                                                            |

**No cambia la versión ni hay nada que hacer en tu conector.** Si ya revisabas tus límites, puedes
dejarlo: no estorba. Lo que el contrato no exige todavía es que sean enteros: una fracción pasa.

### Lo que sigue abierto

1. **`fetch` no separa `resolve` de `connect`** (ADR 0035). Un conector HTTP no puede informar los
   dos pasos por separado; `connector-api` pide `network.endpoint` antes como sonda del paso
   `resolve`, con una resolución más por prueba. _Propuesta:_ un paso propio para HTTP.
2. **`estimate` no devuelve el tipo de sentencia** (ADR 0035): hay dos ensayos por consulta cuando
   el motor la pide. _Propuesta:_ que `estimate` pueda devolverlo.
3. **`introspect` entrega el catálogo de una vez, hasta un tope** (ADR 0022): una fuente con más
   recursos que el tope deja fuera lo que sobra, y no hay forma de pedir una parte. _Qué haces:_
   ordena el catálogo por lo que más importa y avisa con `truncated`.
4. **Consultas largas en modo serverless** (ADR 0034). No es un hueco, pero conviene saberlo: una
   fuente `sql` que quiera consultas largas sin atar una petición declara `async_jobs` (el
   comprobante de un trabajo es un dato JSON chico, sin secretos, que sirve desde otra sesión), y
   la suite prueba sus cuatro métodos. Sin `async_jobs`, una consulta larga ocupa una petición.
5. **Agregar un conector toca dos archivos de la app y el lockfile** (sección 4). No es un hueco
   del contrato sino de la forma de anotar los conectores (ADR 0027). Está medido y nombrado, y la
   propuesta es que el registro de la app se arme sin escribir cada conector (por ejemplo,
   generado al construir a partir de las dependencias de la app); decide el equipo.
6. **La puerta a los archivos de una fuente local** (ADR 0066). `local_files` solo declara que
   el conector lee archivos del servidor: nada le impide leer cualquiera. Falta una puerta, como
   la de la red, donde la instalación diga qué carpetas se pueden leer. _Qué haces:_ no escribas
   un conector local sin ella; es lo primero que pide.
7. **Lo demás que el analizador deduce del dialecto** (ADR 0030, 0066). Qué abre un comentario
   (`#`, `--` sin espacio) y si `$$` o `'''` abren un texto lo sigue deduciendo de cómo cita los
   nombres. Con parámetros aparte, una lectura equivocada solo rechaza o hace fallar la consulta,
   y en una fuente sin parámetros el analizador ya lee todas las variantes. _Qué haces:_ si tu
   fuente lee algo de eso distinto, anótalo en el ADR de tu conector.
8. **Nadie lee todavía `requirements`** (ADR 0066). Los requisitos son una declaración: la app no
   se niega a registrar un conector que pide algo que la instalación no ofrece. _Qué haces:_
   decláralos igual; es lo que leerá la app cuando lo compruebe.
9. **Los límites no tienen que ser enteros** (ADR 0106; propuesta de este punto). El contrato rechaza lo que no es un
   número finito y mayor que 0, pero deja pasar una fracción y un número muy grande. Ningún
   llamador de la app los manda hoy. _Qué haces:_ si tu fuente pide un entero o tiene un máximo,
   redondea o recorta tú (paso 3, regla 8).

## 8. Dónde mirar

| Si necesitas…                                        | Mira                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| El contrato, tipo por tipo                           | `packages/connectors/src/connector.ts`, `manifest.ts`, `fields.ts`, `values.ts`, `errors.ts` |
| Un conector mínimo que pasa la suite                 | `packages/connector-plantilla`                                                               |
| Una fuente SQL con todas las capacidades, en memoria | `packages/connectors/src/testing/memory-sql-connector.ts`                                    |
| Las comprobaciones de la suite                       | `packages/connectors/src/conformance/checks.ts` y el ADR 0023                                |
| Cómo se arma un arnés para una fuente real           | `packages/connector-postgres/src/testing/harness.ts` y el resto de los `harness.ts`          |
| Cómo la app anota y muestra los conectores           | ADR 0027, ADR 0081 y `apps/web/src/server/connectors.ts`                                     |
