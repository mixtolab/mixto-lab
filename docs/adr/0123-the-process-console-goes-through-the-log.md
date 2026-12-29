# 0123. La consola del proceso pasa por el registro

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo (N4, frontera F1-5), que
sale del menor 3 de la revisión (ADR 0117). Toca el criterio de F1 "Ningún
secreto sale por API, registros, errores ni auditoría". No toca ninguna ruta de
`docs/templates/sensitive-routes.md`. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

El error de una consulta que falla lo arma la capa de datos (`DrizzleQueryError`) con los valores
que se mandaron: en su mensaje (`Failed query: <consulta>\nparams: <valores>`) y en su propiedad
`params`. El registro de la app ya lo tapaba (`redact` escribe la consulta sin los valores), pero
solo lo que pasa por el registro.

Un error que nadie atrapa en una página, una ruta o una acción no pasa por el registro: lo imprime
Next con `console.error(error)`, y Node lo muestra entero, con su mensaje, sus propiedades y su
causa. Con la tabla de sesiones trabada y un plazo de consulta corto, la lectura de la sesión falla
y la salida del proceso dice `params: <token de la cookie>,2592000`. Se reprodujo en la página de la
cuenta, en la ruta que vuelve a identificar con el proveedor y en la acción de identificarse con la
contraseña.

Además, el mensaje de Postgres puede repetir un valor recibido aunque la consulta no lo muestre:
`invalid input syntax for type uuid: "<valor>"` (clase 22), `syntax error in tsquery: "<valor>"`
(clase 42).

Next imprime estos errores por varios lados: al fallar una página, una acción o una ruta (y recién
después llama a `onRequestError`), al fallar el servidor, en los errores y promesas que nadie
atrapó en el proceso, y en lo que corre después de responder (`after`). Todos pasan por la consola.

## Decisión

### 1. La consola del proceso sale como líneas del registro

`routeConsoleThroughLog()` (en `packages/core/src/log.ts`, junto al registro) cambia los métodos
de la consola que imprimen valores. La llama `register()` en `apps/web/src/instrumentation.ts`,
antes de cargar el arranque de la app. Next espera a `register()` antes de atender.

- Cada llamada sale como **una línea JSON** del registro, `msg: "console.<método>"`. Lo que es texto
  o número va en `text`, con las marcas de formato (`%s`, `%d`…) aplicadas. Los objetos y los
  errores van en `args` sin convertirlos a texto, y el registro los tapa por su forma: un error de
  consulta sale con la consulta y sin `params`. Si una marca de formato recibe un objeto, la marca
  queda en `text` y el objeto va a `args`: un objeto nunca se convierte a texto aquí.
- La línea se entrega al método que había antes (el `log` para la salida estándar, el `error`
  para la de error), sin escribir por su cuenta. Lo que Next puso antes en la consola sigue andando.
- Cada método sigue haciendo lo suyo:
  - `assert` escribe solo si su primer argumento es falso.
  - `group` escribe su título y no corre la sangría, así ninguna línea empieza con espacios.
  - `trace` lleva los pasos de su traza en `stack`.
  - `dir` y `table` escriben el valor, no sus opciones.
  - `count`, `timeLog` y `timeEnd` no se cambian: escriben por `this.log`, que es el nuevo, y lo
    suyo sale tapado igual.
  - `countReset`, `time`, `groupEnd`, `clear`, `profile` y `timeStamp` no imprimen valores y quedan
    como están.
- El registro propio de la app escribe directo a la salida (`process.stdout.write`): sus líneas no
  pasan por la consola ni se vuelven a envolver.
- Llamarla dos veces sobre la misma consola no la cambia dos veces: la marca va en la consola, con
  una llave de `Symbol.for`, porque la app carga este módulo más de una vez en el mismo proceso.
  Devuelve con qué deshacerla. Importar el módulo no cambia nada.
- Solo en Node. En el runtime de borde no se cambia nada: ahí no se consulta la base.

### 2. El mensaje de Postgres se escribe solo para una lista cerrada de clases

Un error con un código SQLSTATE (cinco dígitos o mayúsculas) escribe su mensaje solo si su clase
(los dos primeros caracteres) está en una lista cerrada, comprobada con errores de verdad:

| Clase | Qué es                   | Ejemplo de mensaje                                                       |
| ----- | ------------------------ | ------------------------------------------------------------------------ |
| 08    | Conexión y protocolo     | `bind message supplies 1 parameters, but prepared statement…`            |
| 23    | Integridad               | `duplicate key value violates unique constraint "x"` (valor en `detail`) |
| 25    | Estado de la transacción | `current transaction is aborted…`                                        |
| 40    | Vuelta atrás             | `deadlock detected`, `could not serialize access…`                       |
| 55    | Objeto no disponible     | `could not obtain lock on row in relation "t"`                           |
| 57    | Intervención             | `canceling statement due to statement timeout`                           |

- Cualquier otra clase escribe `[redacted]` en lugar del mensaje, y conserva el código y los
  nombres que trae el error: rutina, esquema, tabla, columna, tipo y restricción. La traza se rehace
  con el mensaje tapado.
- Quedan fuera a propósito: la 22 (repite el valor), la 42 (`tsquery`, `regclass` y `set_config`
  repiten el valor), la P0 (el texto de un `RAISE` lo escribe quien hace la función) y la 53, que no
  se pudo provocar en las pruebas. Lo que no se comprobó no entra.
- `detail` nunca se escribe: ahí va la fila o la llave repetida.
- El error de Postgres se reconoce por su forma: trae `severity` y un código de cinco dígitos o
  mayúsculas. No por el nombre de su clase, que puede venir acortado en la app construida. Sin
  `severity`, un código de cinco letras es de otro lado (`EPIPE`, `EPERM`, de Node) y su mensaje se
  escribe como siempre.
- `cleanError` es el de `redact`, así que esto vale en todo lo que pasa por él, no solo en el
  registro. Fuera del registro lo usa `describeFailure`, el motivo que se guarda de una corrida
  fallida de un trabajo: ahí también el mensaje de una clase de afuera queda `[redacted]`. La
  auditoría pasa por `redact` lo de antes y lo de después de un cambio, que no son errores.

### 3. El `digest` de Next (propuesta)

Cuando Next muestra un 500, le pone al error un `digest`, que también ve quien abrió la página. El
registro lo escribe, solo si son dígitos, para encontrar la línea de ese error. Una redirección
lleva la dirección en su `digest` y no se escribe.

## Lo que se supone, y qué pasa si falla

- **Que todo lo que imprime Next pasa por los métodos de la consola, y que nadie guardó uno de esos
  métodos antes de `register()`.** Si una versión futura escribe directo a la salida, o una librería
  guardó `console.error` al cargarse antes, eso se imprime como antes de este arreglo: el valor
  podría salir por ese camino. No se pierde ni se cambia nada más. El recorrido
  `error-sin-atrapar.spec.ts` corre la salida que se despliega y da rojo si un error de consulta
  sale crudo, así que una subida de Next que cambie esto se ve ahí.
- **Que la lista de clases es correcta.** Si una clase de la lista repitiera un valor en un mensaje
  que no se probó, ese valor saldría. Por eso la lista tiene solo lo comprobado. Lo que se pierde
  con la lista es solo diagnóstico: los mensajes de las clases de afuera (22, 42, P0, 53 y las
  demás), en el registro y en el motivo guardado de un trabajo que falló. Nunca se filtra un valor
  por estar fuera de la lista: el código, los nombres y la consulta sin valores siguen diciendo qué
  falló.
- **Que un error de Postgres trae `severity`.** El conductor lo pone siempre en los errores que
  manda el servidor. Si una capa nueva copiara el código y no `severity`, su mensaje se escribiría
  como el de cualquier error (con `scrub`), y un valor que repitiera saldría. Quien sume una capa
  así suma su caso en `log.test.ts`.
- Lo que Next imprime antes de `register()` sale como siempre: la versión, las direcciones y
  "✓ Ready". No trae valores, y ninguna petición se atiende antes de que `register()` termine. Lo
  que imprime después sale como línea JSON.

## Se descartó

- **`onRequestError` de la instrumentación.** Next lo llama después de imprimir el error, y no cubre
  lo que imprime fuera de una petición.
- **Atrapar el error en cada ruta.** Son muchas, y una nueva que se olvide vuelve a filtrar. Tampoco
  cubre lo que Next imprime fuera de una petición.
- **Cambiar `process.stdout.write`.** Recibe texto ya armado, donde no se puede saber qué es un valor,
  y volvería a envolver las líneas del registro de la app.
- **Cambiar cómo se muestra cada clase de error** (`util.inspect.custom`). Cubre solo las clases que
  se conocen; la de un error nuevo vuelve a mostrarse entera.
- **La lista al revés (escribir todo menos las clases que repiten valores).** Una clase que no se
  comprobó escribiría su mensaje.

## Lo que cuesta

- `packages/core/src/log.ts` pasa de 358 a 632 líneas. Queda en el mismo archivo porque
  `index.ts` ya lo exporta entero; un archivo aparte que `log.ts` volviera a exportar armaría una
  importación circular.
- Los mensajes de Postgres de las clases de afuera ya no se leen en el registro ni en el motivo
  guardado de un trabajo que falló (ver arriba).
- Cada llamada a la consola pasa por `redact`. En producción la consola se usa poco: errores y
  avisos de Next.

## Cómo se prueba

- `packages/core/src/log-console.test.ts`: una consola de Node de verdad (`new Console`) con sus dos
  salidas a la vista; cada método usado de verdad, la entrega al método anterior, la marca y el
  deshacer, y la contraparte (sin el cambio, la consola imprime el token).
- `packages/core/src/log.test.ts`: un caso por clase de la lista y por clase de afuera, el código
  de cinco letras sin `severity` (`EPIPE`), y el `digest`.
- `packages/db/src/log-query-errors.test.ts`: errores de verdad contra Postgres, con una contraseña
  y una llave inventadas en la consulta (42P01, 22P02, 42601 de `tsquery`, 23505 y 57014).
- `apps/web/src/instrumentation.test.ts`: `register()` cambia la consola antes de cargar el arranque,
  y fuera de Node no.
- `apps/web/e2e/error-sin-atrapar.spec.ts`: la salida `standalone`, con la tabla de sesiones trabada,
  en una página, una ruta y una acción; lee toda la salida del proceso (la estándar y la de error) y
  no encuentra el token ni `params`. También mira que no salga la contraseña escrita en la acción,
  por si Next imprimiera lo que recibió; hoy la acción falla antes de usarla, así que esa
  afirmación no tiene una rotura que la ponga en rojo. Una ruta que atrapa el error escribe su
  `api.failed` una vez y sin envolver.

## Para las tareas que siguen

- El código de la app escribe con el registro (`createLogger`), no con la consola. Lo que pase por
  la consola sale como `console.<método>`, tapado, pero sin el nombre de lo que pasó.
- Una clase SQLSTATE entra a la lista solo con un error de verdad comprobado y su caso en
  `log.test.ts` (y en `log-query-errors.test.ts` si se puede provocar contra Postgres).
- Un proceso nuevo de la app que no arranque por `register()` (otro runtime, un trabajador aparte)
  llama a `routeConsoleThroughLog()` al empezar.
- Al subir de versión Next o Node se corre `error-sin-atrapar.spec.ts`: es el que ve si cambió por
  dónde se imprime un error.

## Queda abierto

- Otro cambio (mantenimiento, N3): con la base caída, salir borra la cookie pero deja viva la sesión. Se
  vio al reproducir este issue; no es de esta tarea. Cerrado el 27-dic-2026 por el
  [ADR 0245](0245-without-deleting-the-session-there-is-no-sign-out.md).

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-23). No pasó sin graves: tres, los tres
arreglados en `packages/core/src/log.ts`. Cada uno tiene pruebas que fallan con el código como llegó
a la revisión: 10 en core (`log.test.ts` y `log-console.test.ts`) y 3 contra Postgres de verdad
(`packages/db/src/log-query-errors.test.ts`).

1. **Grave, de la fase por la letra: la traza rehecha dejaba salir valores de la consulta.** Para
   quitar el mensaje de la traza se cortaba en el primer `\n    at `. Pero el mensaje va antes y
   puede traer eso mismo: un valor recibido con un salto de línea y un `at` con su sangría dejaba en
   la traza todo lo que le seguía.
   - Con Postgres de verdad y una consulta armada para la prueba: `select * from no_existe where a =
     $1 and b = $2`, con `"x\n    at y"` en el primer valor y una contraseña en el segundo, imprimía
     `at y,<contraseña>` en `stack`.
   - Lo mismo en la rama nueva del mensaje tapado: un `22P02` con un valor de varias líneas lo
     repetía en la traza de la causa.
   - La revisión no encontró en el producto una consulta que hoy ponga un texto libre de varias
     líneas antes de un secreto: las tablas con secretos (`session`, `account`) llevan delante
     identificadores. Lo que salía hoy es el resto de ese texto y los valores que le sigan. Es de la
     fase porque la promesa nombra la traza, no porque haya hoy un secreto que salga.
   - El corte ya estaba en main para los errores de consulta; este PR lo extendió a los mensajes
     tapados y prometió que la traza no repite el mensaje.
   - Ahora (`stackSteps`) se busca dónde **termina** el mensaje, que se conoce entero, y solo valen
     los pasos si lo que sigue son únicamente líneas `    at …`. Si el mensaje no está en la primera
     línea de la traza, o le sigue otra cosa, no se escribe ningún paso.
2. **Grave, de mantenimiento: un `RAISE` con un código de la lista escribía su texto.** La P0 quedó
   fuera porque el texto de un `RAISE` lo escribe quien escribe la función, pero un
   `RAISE … USING ERRCODE` lleva el código que quiera, también uno de la lista.
   - El de la migración 0004 (`workspace % must keep at least one owner`, `check_violation`, clase
     23) repite el identificador del espacio. No es un secreto, pero desmiente que la clase 23 esté
     comprobada sin valores.
   - Con Postgres de verdad: una función con `raise exception 'repetido: %', v using errcode =
     'unique_violation'`, llamada con `$1`, escribía el valor recibido.
   - El servidor dice de dónde sale el error: el campo `routine` de un `RAISE` de PL/pgSQL es
     `exec_stmt_raise`. Ahora su mensaje no se escribe, sea cual sea su clase. El código y los
     nombres (`constraint`, `table`) se siguen escribiendo.
3. **Grave, de mantenimiento: un valor enorme por la consola tumbaba el proceso.** La consola de
   Node corta lo que imprime (100 elementos, 10 000 caracteres, los primeros bytes de un binario).
   La cambiada escribía todo, hasta 6 niveles.
   - `console.error("x", new Uint8Array(64 MB))`: el proceso se quedaba sin memoria y moría (con
     1 GB de tope, salida 134). Con la consola de Node: 1 ms y 371 bytes.
   - Un `Buffer` de 64 MB: 3,5 s con el proceso detenido y una línea de 134 MB. Además sus bytes
     salían uno por uno, sin pasar por `scrub`.
   - Ahora las líneas de la consola llevan topes (`Limits`): un binario sale como
     `[binary N bytes]`, una colección se corta en 100 elementos, un texto dentro de un objeto en
     10 000 caracteres (primero se tapa y después se corta, para no partir un secreto) y la línea
     entera en 10 000 valores. Lo cortado queda marcado con `[truncated]`. El texto suelto de la
     llamada sale entero, como en Node.
   - Los topes son solo de la consola. El registro de la app y `redact` no cambian: ahí quien
     escribe elige sus campos, y la auditoría guarda entero lo que le pasan.

### Lo que se supone desde la revisión, y qué pasa si falla

- **Que el mensaje de un error es el mismo con que se armó su traza, o no es un trozo inicial de
  aquel.** Si alguien acorta el mensaje después, justo antes de un `\n    at ` que venía en un
  valor, ese trozo saldría como si fuera un paso. Cualquier otro cambio del mensaje deja la traza
  sin pasos: se pierde dónde pasó, no sale nada.
- **Que las funciones de la base de la instalación son de PL/pgSQL.** Es lo único que crean las
  migraciones. Una función en otro lenguaje que lance un error con un código de la lista y un valor
  en el texto lo escribiría: su `routine` es otra. Quien sume otro lenguaje suma su rutina y su
  caso.
- **Que lo que la consola corta no hacía falta entero.** Es lo mismo que ya cortaba Node. Lo que se
  pierde es diagnóstico, y la marca `[truncated]` dice que se cortó.

### Lo que la revisión provocó y quedó como estaba

- **Errores que nadie espera, en la salida `standalone`.** Con una precarga que lanza un error con
  forma de consulta: una promesa rechazada sin `await`, una excepción en `setTimeout`, en
  `setImmediate` y en `queueMicrotask`, y un `emit("error")` sin oyente. Los cinco los imprime Next
  por la consola (sus manejadores de `unhandledRejection` y `uncaughtException`), salen tapados y el
  proceso sigue atendiendo.
- **Las seis clases, con errores de verdad.** `08P01`, `25006`, `25P02`, `40001`, `40P01`, `55P03`
  (con `nowait` y con `lock_timeout`) y `57014`, contra Postgres 16: ninguno repite un valor.
- **El borde.** `proxy.ts` corre en Node (el manifiesto del borde sale vacío), renueva la sesión y
  atrapa su error: lo escribe el registro de la app.
- **`describeFailure`.** El error de una consulta de una persona llega envuelto por el conector
  (`SourceError`, con su `sourceMessage`), no como error de Postgres: lo que ve en pantalla no
  cambia. Nadie muestra `job_run.error`.
- **Las pruebas de main y la compuerta.** `log.test.ts` solo suma casos al final. La compuerta,
  contra el main del que partió la rama (`20a8736`), da las cifras que escribe el PR.

### Menores (no se arreglan aquí)

1. **Un aviso de Node con el error ya vuelto texto.** `process.emitWarning(error)` llega a la
   consola como texto (`(node:…) Error: Failed query: …\nparams: …`) y el valor sale. No se
   encontró ningún camino del producto, de Next ni de la librería de sesiones que lo haga con un
   error de consulta.
2. **`describeFailure` deja `error: [redacted]`, sin el código,** cuando el error de arriba es uno
   de Postgres de una clase de afuera. El registro sí lleva el código; el motivo guardado, no.
3. **Las clases 08, 25, 40 y 55 se prueban con errores armados,** no contra Postgres. La revisión
   los provocó de verdad y coinciden, pero eso no quedó como prueba.
4. **La clase 55 puede repetir un nombre recibido** si es el de un objeto que existe:
   `currval($1::regclass)` nombra la secuencia y `set_config($1, …)` el parámetro (`55000`,
   `55P02`).
5. **`console.trace` lanza si `Error.prepareStackTrace` devuelve un objeto o un número**
   (`framesOf` llama a `indexOf`), y la línea se pierde. La consola de Node no lanzaba. Con un
   arreglo, que es lo que devuelven las librerías que lo cambian, no lanza: la traza sale vacía.
6. **Lo que la consola de Node mostraba y la cambiada no:** una función o una clase sale como
   `null`, y `Headers` o `Response` como `{}` (Node: `Headers { 'x-uno': '1' }`). `console.log()`
   sin argumentos escribe una línea JSON y no una línea vacía.
7. **Las líneas de Next llevan sus códigos de color** dentro de `text` (`\u001b[31m⨯`).
8. **El registro de la app sigue sin topes** y escribe un `Buffer` byte por byte. Ahí quien escribe
   elige sus campos; ponerle topes pide mirar antes qué guarda la auditoría.
9. **El PR dice 33 roturas (31 de vitest y 2 del recorrido)** y enumera 29 y 2.
10. **Next imprime dos veces una excepción sin atrapar** fuera de una petición (tiene dos
    manejadores). Ya pasaba antes de este arreglo; las dos salen tapadas.

## Migración y dependencias

Ninguna migración, ninguna dependencia nueva, sin cambios en `pnpm-lock.yaml`.
