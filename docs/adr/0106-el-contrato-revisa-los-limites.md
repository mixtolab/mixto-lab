# 0106. El contrato revisa los límites antes de llegar al conector

Fecha: 2026-11-22. Estado: aceptada, revisada. N4, contrato que aprueba el equipo, con la
decisión del equipo del 22-nov-2026: **el contrato los rechaza** (la salida 1 del issue). Cambia el
contrato del conector ([ADR 0022](0022-contrato-del-conector.md)) igual que el punto 4 de la segunda
ronda ([ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md)) lo hizo con las opciones de
`read`. Viene de la revisión del [ADR 0072](0072-presupuesto-del-cuerpo-y-503-en-el-conector-de-api.md).
Toca rutas sensibles: `packages/connectors/src/` y pruebas en `packages/connector-*/src/`. Lo
marcado como propuesta no estaba pedido.

## Qué pasaba

El contrato no revisaba los límites que recibe un conector. Cada conector tenía que defenderse
solo de un límite que no es un número finito, y uno que no lo hacía perdía su tope sin aviso:
comparar con `NaN` da siempre falso, así que la pregunta "¿me pasé?" nunca dice que sí.

- **El conector de API** leyó un cuerpo de 40 MiB con un presupuesto `NaN` (medido en la revisión). La revisión lo cerró de su lado: `readWithinBudget` y `readBody` cierran en vez de
  abrir.
- **El catálogo** tenía el mismo hueco por `maxResources`. Leído en el código: con `NaN`, la bodega
  corta la lista con `slice(0, NaN)` y entrega un catálogo vacío con `truncated` en falso (dice "no
  hay nada", sin aviso), y Postgres manda `NaN + 1` a su consulta.

## Decisión

### 1. Qué es un límite

Un número finito y mayor que 0: de tipo `number`, que no es `NaN` ni infinito, y que es más que 0
(el `-0` también queda fuera). Una fracción y un número muy grande pasan: el equipo decidió "finito y
positivo", no "entero" (ver "Queda abierto").

### 2. Dónde se revisa

En la sesión que entrega `checkConnector`, que es lo mismo que devuelve `defineConnector` y lo que
registra la app (`registry.register` vuelve a pasar todo por `checkConnector`). Antes, la sesión de
un conector `sql` pasaba sin envolver; ahora se envuelve la de toda familia.

| Método       | Qué se revisa                                                         |
| ------------ | --------------------------------------------------------------------- |
| `execute`    | `request.limits`                                                      |
| `read`       | `request.limits`, y las opciones como antes (ADR 0066, punto 4)       |
| `start`      | `request.limits`                                                      |
| `collect`    | `request.limits` (el pedido es el segundo argumento)                  |
| `introspect` | `request.maxResources` (propuesta: lo único que suma a lo del equipo) |

- Vale también para un método que el manifiesto no declara (propuesta). Quien llama pregunta por el método y
  lo usa (el motor llama a `session.execute` si existe), así que todo método presente se revisa.
- `estimate`, `check`, `stop` y `close` no reciben límites: pasan tal cual, con su `this`.
- En `read` se revisan primero los límites y después las opciones (propuesta). Con los dos mal,
  sale el error de los límites.

### 3. Lo que llega al conector (propuesta)

Una copia nueva y congelada, con solo los cuatro límites del contrato (`maxRows`, `maxBatchRows`,
`timeoutMs` y `maxBytesRead`). `maxBytesRead` puede faltar, y si falta no aparece. Cada valor se lee
una sola vez: un objeto que lee distinto la segunda vez (un `get` que primero da 10 y después
`NaN`) no cuela, porque al conector le llega lo que se revisó (hay prueba). Lo demás del pedido
(`sql`, `params`, `resource`, `upload`, `typeOverrides`) pasa tal cual. Una clave de más dentro de
`limits` no llega. En `introspect`, el pedido llega con su `maxResources` revisado.

### 4. El error

`AppError` de código `internal`, motivo `invalid_limits`:

```text
Invalid limits for "read" of connector "api": maxBytesRead is NaN. Every limit must be a finite number above 0
```

- `details`: `connector`, `method` y `problems`, una entrada por límite con su nombre y su problema:
  `missing`, `not_an_object` (para `limits` entero), `not_a_number`, `nan`, `infinite` o
  `not_positive`.
- El mensaje dice qué es cada valor malo: el número si es un número (`NaN`, `Infinity`, `-5`) y el
  tipo si no lo es (`is a string, not a number`). Nunca repite un texto.
- No lleva nada de la conexión: ni sus datos ni sus secretos. Hay prueba, también con el conector
  envuelto por `guardConnector`, que es como lo llama la app.
- **Por qué `internal` y no `validation_failed`** (propuesta del constructor, de acuerdo con el
  coordinador). Las opciones de `read` salen de lo que guardó una persona, y un error ahí lo puede
  arreglar ella. Los límites los arma siempre la plataforma: el motor, la carga, los trabajos y el
  catálogo. Lo que pide una persona por la API ya se valida antes, con enteros de 1 o más
  (`query-api.ts`). Un límite malo es una falla de la plataforma, nunca de quien pidió. En la API
  sale como `500 Internal error`, sin detalle.
- **El detalle queda en el registro, y lo escribe el contrato** (propuesta de la revisión). Antes
  de lanzar el error, la sesión escribe una línea de nivel `error` en el registro del contexto con
  que se abrió (`context.log`, que en la app es el registro de la instalación, con la redacción de
  siempre):

  ```text
  connector.invalid_limits  connector, method, problems, detail
  ```

  `problems` es la lista de `details` (límite y problema) y `detail` es el mensaje del error, que
  no repite ningún texto. Lo anota quien lo detecta porque ningún otro lugar lo hacía: la API
  responde un `AppError` interno sin escribir nada, el historial de consultas guarda solo el motivo
  (`invalid_limits`, sin el límite ni el método), y con una política de acceso el error se cambia
  por "The query failed". Sin esta línea, una falla de la plataforma no dejaba rastro de cuál
  límite fue ni de dónde salió. Solo se anota el rechazo por límites: unas opciones que no calzan
  o un error del conector siguen su camino sin ella.

- El motor ya usaba el motivo `invalid_limits` para un límite que pide una persona, con
  `validation_failed` (`narrowLimits`). Es la misma regla vista desde otro lado, y el código dice
  de quién es la falla. Como un error interno sale sin detalles, la interfaz nunca muestra el
  texto del motor para este.

### 5. La versión del contrato no cambia

Sigue en 3. El número dice qué declara un conector, y el manifiesto no cambia: un conector escrito
para la 3 sigue valiendo tal cual, y ahora recibe más garantías. Lo mismo pasó con el punto 4 del
ADR 0066, que no subió la versión por sí solo. Nada guardado depende de esto: ningún archivo de
`packages/db` ni de `packages/core` nombra la versión (buscado), y los límites no se guardan con
el conector.

### 6. La suite de conformidad: `limits`

Una comprobación nueva, la 27, entre `row_limit` y `read_options`:

- Por cada método con límites que la sesión tiene, manda cada límite con cada valor que no lo es
  (`NaN`, `Infinity`, `-Infinity`, `0`, `-1`, un texto y `null`), cada obligatorio que falta, y un
  pedido sin límites. Cada uno tiene que fallar como `invalid_limits`. Son 32 pedidos por método.
- Con `async_jobs`: lanzar, y recoger un trabajo de verdad, ya terminado. Después lo recoge con
  límites que valen, y tiene que traer sus filas.
- Con `catalog`: `introspect` con cada `maxResources` que no vale, y sin él.
- Al final, la misma sesión lee la tabla `types` y tiene que traer sus filas: nada de lo rechazado
  la dejó ocupada.

Como `read_options`, ningún conector puede romperla: lo hace cumplir el contrato. Sirve para que un
cambio al contrato que deje de revisar los límites haga fallar la suite de todo conector. Con el
`connector.ts` de antes, falla en los seis conectores del repo y en los de mentira. Cómo cambia la
cuenta:

| Conector          | Pasan antes | Pasan ahora |
| ----------------- | ----------- | ----------- |
| Postgres          | 24          | 25          |
| Bodega            | 24          | 25          |
| Archivos          | 12          | 13          |
| API               | 16          | 17          |
| Planilla en línea | 16          | 17          |
| Plantilla         | 17          | 18          |
| `memory-sql`      | 25          | 26          |
| `memory-rows`     | 17          | 18          |
| Plantilla en sql  | 22          | 23          |
| Una fuente local  | 18          | 19          |

La plantilla la suma a su mínimo (`testing/required-checks.ts`). La copia de la planilla en línea
no se tocó: la comprobación corre igual y pasa.

### 7. Lo que queda igual en los conectores

Ningún código de conector cambia.

- **El conector de API** se queda con su arreglo (`readWithinBudget` y `readBody`) como segunda
  defensa. Sus dos pruebas con un presupuesto `NaN` o infinito ahora prueban dos cosas por
  separado. Por la sesión, el contrato rechaza el pedido y no se pide nada a la red. Llamando al
  lector directo (`readResource`), sin el contrato, el tope de 16 MiB sigue en pie. Si se rompe
  `readWithinBudget` a propósito, con la cuenta de antes de la revisión, la prueba directa
  da rojo (medido).
- **Postgres** sigue recortando su plazo (`serverTimeout`), con su prueba. La consulta con un plazo
  infinito por la sesión ahora espera el rechazo del contrato.

## Lo que cambia para lo que ya está guardado

Nada. Ningún documento guardado lleva límites del conector ni la versión del contrato, y no hay
conversión. Lo que cambia es que un pedido con un límite malo falla en vez de correr.

## Lo que cuesta

- **Un llamador con un límite malo falla.** Hoy no hay ninguno en el producto (abajo, "Lo que se
  supone"). Las pruebas de la app (1423 al juntar main por última vez) pasan sin cambios.
- **Pruebas que ya existían y cambiaron**:
  - `connector.test.ts`: la sesión `sql` ya no es el mismo objeto que entregó el conector. La
    prueba ahora dice que pasa todo con su `this`.
  - `memory-connectors.test.ts`: `maxRows: 0` daba un resultado vacío y ahora se rechaza.
  - Las dos de API y la de Postgres, las de la sección 7.
  - Los conteos fijados de la suite: en `@mixto/connectors` (`conformance.test.ts` y
    `command.test.ts`), en las pruebas de conformidad de API, bodega, Postgres y archivos, y en
    `verificacion/` de la plantilla (`minimo-de-comprobaciones` y `conversion-a-sql`).
- **Cada llamado arma una copia** de los límites y del pedido. Son cuatro números: no se nota.

## Lo que se supone, y qué pasa si falla

- **Todo llamador del producto manda límites finitos y mayores que 0.** Comprobado leyendo cada
  llamado a la sesión:
  - el motor (`executeQuery`: `Math.max(1, …)` en el plazo, `Number.MAX_SAFE_INTEGER` como tope de
    filas con un filtro de filas);
  - los trabajos (`query-jobs.ts`: `Math.max(1, …)`, y lo guardado se valida con enteros de 1 o
    más);
  - la carga y la vista previa de recursos y de archivos (`resource-load.ts`, `files.ts`: topes de
    la configuración, que se valida con enteros de 1 o más);
  - el catálogo (`catalog.ts`: `Math.min(tope, CATALOG_MAX_RESOURCES)`).

  Medido: las pruebas de la app, del motor y de la plataforma pasan sin cambios. Si un llamador
  igual manda uno malo, el pedido falla con un error interno que se ve en el registro, sin leer
  nada de la fuente. No se pierde ni se corrompe ningún dato: es justamente lo que se quiere.

## Queda abierto

- **No se exigen enteros.** El equipo decidió "finito y positivo", y el coordinador estuvo de acuerdo
  en no sumar "entero" (22-nov-2026). Hoy, con una fracción, un conector puede entregar un lote más
  grande que `maxBatchRows`: con 1,5, la plantilla junta lotes de 2 filas (corta cuando el lote
  llega a 1,5 o más). O la fuente puede rechazar el pedido, porque la bodega le pasa el tamaño de
  página a su API. Ningún llamador manda fracciones. No se pierden datos: es un error que se ve o
  un lote más grande.
- **Un límite finito muy grande pasa la regla**, por ejemplo un plazo de más de 24,8 días, el
  máximo de un temporizador de Node. Qué hace cada conector con él lo dice su propia prueba
  (Postgres lo recorta). Ningún llamador lo manda.
- **El almacén de materialización** (`packages/platform/src/materialization/`) entrega una sesión
  que no pasa por `checkConnector`, así que esta revisión no lo cubre. Sus límites los arma el
  motor, igual que los de un conector. Puede usar `assertExecutionLimits`, que se exporta. No se
  tocó, porque es de otro hilo: otro cambio, que entró a main mientras tanto, no cambió esto.
- **La copia de `required-checks.ts` de la planilla en línea** no exige `limits`. La comprobación
  corre igual y pasa. Se suma cuando se toque ese conector.

## Para las tareas que siguen

- **Quien escriba un conector:** sus límites y su `maxResources` llegan revisados, como las
  opciones. No hace falta revisarlos. Una defensa propia barata, como la del conector de API, no
  estorba.
- **Quien sume un método a la sesión que reciba límites:** lo suma a `LIMITED_REQUEST_AT`
  (`connector.ts`) y a la comprobación `limits` (`checks.ts`), con su prueba en `connector.test.ts`.
- **Quien sume un límite a `ExecutionLimits`:** lo suma a `EXECUTION_LIMIT_KEYS` y a
  `parseExecutionLimits` (`limits.ts`). Si es obligatorio, es un cambio de contrato con su versión.
- **El almacén de materialización:** ver "Queda abierto".

## Cómo se prueba

- **El contrato** (`packages/connectors`):
  - `connector.test.ts`, "los límites de cada llamado":
    - cada límite con cada valor malo, en `execute`, `start`, `collect` y `read`, no llega al
      conector;
    - lo que falta, y un pedido sin límites o que no es un pedido;
    - el error nombra el límite y por qué, sin repetir un texto;
    - la copia congelada, sin claves de más;
    - el `get` que cambia;
    - un método que el manifiesto no declara;
    - la sesión sigue sirviendo después de un rechazo;
    - `read`, con límites y opciones;
    - `maxResources` de `introspect`;
    - el error no deja ver la conexión, también con `guardConnector`.
    - cada rechazo deja su línea en el registro, y solo un rechazo por límites; la línea tampoco
      deja ver la conexión (las tres, de la revisión).
  - `limits.test.ts`: la revisión sola.
- **La suite** (`conformance.test.ts`, "los límites de cada llamado"):
  - con `memory-sql` y `memory-rows`, la suite manda cada método con límites que no valen, pasa, y
    al conector solo le llega lo que vale;
  - corrida sobre una sesión que el contrato no revisó, la comprobación falla con
    `a read with maxRows set to NaN was accepted`.
- **Fallan con el código de antes** (medido, devolviendo solo `connector.ts` al de main):
  - fallan 59 de las 494 pruebas de `@mixto/connectors`: las 11 de los límites en
    `connector.test.ts`, la de `maxRows: 0`, las de la suite que corren la comprobación nueva y cada
    versión rota (que ahora falla también en `limits`);
  - falla la suite de los seis conectores del repo, también la planilla en línea;
  - fallan además las dos de API y la de Postgres de la sección 7.

## Para el equipo

Lo que cambia, en llano:

1. **Un límite que no es un número finito y mayor que 0 no llega nunca al conector.** Un `NaN`, un
   infinito, un cero, un negativo o algo que no es un número se rechaza antes, con un error que dice
   qué límite y por qué. Vale para todo método que recibe límites, en todos los conectores. Es lo
   que aprobaste.
2. **La suite de conformidad lo comprueba para todos los conectores**, con una comprobación nueva
   (`limits`). Es lo que aprobaste.
3. **El arreglo del conector de API se queda** como segunda defensa, con su prueba. Es lo que
   aprobaste.
4. **Lo único que suma (propuesta): también `maxResources` de `introspect`** (cuántas tablas pedir al listar el
   catálogo), con la misma regla. Con un `NaN`, la bodega entregaba un catálogo vacío sin avisar.
5. **El contrato sigue en la versión 3** y no hay nada guardado que convertir.
6. **Un límite malo es una falla de Mixto Lab, no de quien pide** (propuesta). Los límites los arma siempre la
   plataforma, así que el error es interno: quien pide ve "Internal error" y el detalle queda en el
   registro. No se pide que sean enteros: eso queda abierto.
7. **Cada rechazo deja una línea en el registro** (propuesta de la revisión): qué conector, qué
   método y qué límite, sin nada de la conexión. Es lo que hace cierto el punto 6: antes de la
   revisión el detalle no llegaba al registro.

## Cambios de la revisión

Revisión propia (2026-11-22), en otra sesión y desde cero. Un hallazgo grave, de
mantenimiento (no pierde datos ni abre un acceso), arreglado con su prueba. Los menores quedaron
en el informe de la revisión, para un issue.

**El detalle del rechazo no llegaba al registro (grave: el PR y este ADR afirmaban que sí).** La
sección 4 y el "Para el equipo" decían que quien pide ve "Internal error" y que el detalle queda en el
registro, y por eso el error podía ser interno. Medido en la app, con un límite malo puesto a
propósito:

- En el catálogo (`maxResources` en `NaN`), la respuesta fue `500 Internal error` y el registro
  quedó sin ninguna línea. Lo mismo, medido con el contrato de antes del arreglo, en la vista
  previa, la primera carga y el refresco de un recurso (`maxBytesRead` en `NaN`).
- Leído en el código, no medido: `errorResponse` (`apps/web/src/server/api.ts`) solo anota los
  errores que no son un `AppError`; y en una consulta, `query.run.failed` y el historial guardan
  solo el motivo (`invalid_limits`), sin el límite, el método ni el problema (`storedError`, en
  `query-run.ts`).

Se arregló en el contrato, que es quien detecta la falla y tiene el registro del contexto: la
sesión escribe `connector.invalid_limits` antes de lanzar (sección 4). Así no depende de que cada
llamador, de hoy o de después, lleve el error a un lugar que lo anote. Con el arreglo, la misma
medición deja una línea por rechazo y la respuesta sigue sin detalle. Tres pruebas nuevas en
`connector.test.ts`; dos fallan sin el arreglo y la tercera cuida que la línea salga solo con un
rechazo por límites. `@mixto/connectors` queda en 497 pruebas.

**Lo que la revisión comprobó y se sostiene** (medido, salvo donde dice leído):

- **Ningún camino se escapa** (leído). La app abre sesiones en un solo lugar (`connection-vault.ts`), con
  el conector del registro (revisado) envuelto en `guardConnector`. Los que arman límites (el
  motor, los trabajos, la carga, los archivos y el catálogo) salen de la configuración, que pide
  enteros de 1 o más, de constantes o de `Math.max(1, …)`.
- **Cada parte de la regla da rojo si se rompe.** Quitando de a uno `introspect`, `execute`,
  `read`, `start` y `collect` de `LIMITED_REQUEST_AT` fallan de 16 a 47 pruebas, y en todos falla
  la comprobación `limits` de la suite. Lo mismo dejando pasar un infinito, un 0, un negativo o un
  `maxBytesRead` sin revisar. Sin la rama de `NaN` o sin la copia congelada fallan las pruebas del
  contrato.
- **Lo que afirma el PR se reproduce.** Con el `connector.ts` de main fallan 59 de 494. Con
  `readWithinBudget` como estaba antes de la revisión falla la prueba directa del lector
  con `NaN`, y con `readBody` roto fallan sus dos pruebas. En Postgres, sin la rama de `NaN` o sin
  el recorte de `serverTimeout` falla la prueba del plazo. `pnpm conformance:connectors`: 9
  arneses, 0 con falla.
- **La envoltura no cambia nada más.** El error del conector llega tal cual (el mismo objeto,
  también si lo lanza sin esperar), el resultado es el mismo objeto y los argumentos de más pasan.
  Leído: ningún conector lee de `limits` algo fuera de los cuatro.
- **Un límite malo no pierde datos.** Un refresco con `maxBytesRead` en `NaN` deja la tabla
  anterior entera y lista, y el refresco siguiente funciona. Una primera carga no deja tabla.
- **El almacén de materialización, medido con cada valor malo** (sigue abierto, menor): con un
  plazo malo corta con `timeout`; con `maxRows` en `NaN`, infinito o ausente entrega todas las
  filas (3000 de 3000) y el corte queda solo en el motor; con `maxBatchRows` infinito entrega un
  solo lote. Ningún llamador manda esos valores, y el motor corta igual por filas, bytes y tiempo.
- **Un límite finito enorme** (sigue abierto, menor; leído, no medido): Postgres recorta su plazo
  (eso sí tiene prueba), y la bodega deja de mandar su tope de bytes cobrados sobre 9e15 pero sigue
  comparando la estimación. La configuración no deja pasar de 1e15 bytes.
