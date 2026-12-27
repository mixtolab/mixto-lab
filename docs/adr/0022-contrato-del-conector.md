# 0022. Contrato del conector

Fecha: 2026-11-18. Estado: aprobada por el equipo el 2026-11-18, con todas las propuestas (contrato
de una sola vez). Tarea 1 de F1. Lo marcado como propuesta no estaba pedido. Revisada en una
sesión nueva el mismo día: lo que cambió está en "Cambios de la revisión", y el equipo aprobó esos
cambios el 2026-11-18.

Lo pedido: el contrato que cumple cualquier fuente de datos para conectarse al producto, en
`packages/connectors`: manifiesto, métodos, diez tipos comunes y siete clases de error. Queda
terminado cuando un conector de mentira, en memoria, compila contra el contrato y se registra.

## Decisión

**Un conector son tres cosas.** Su manifiesto, `test` (prueba una conexión) y `open` (abre una
sesión). Los demás métodos van sobre la sesión. El conector no guarda nada entre sesiones y no
ve nada de la app: recibe sus datos de conexión ya validados y un contexto con la señal para
cancelar, la puerta a la red y el registro.

**El manifiesto es un dato llano**, sin funciones: sale por la API tal cual. Declara:

| Parte                                          | Qué dice                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `contract`                                     | Para qué versión del contrato fue escrito. Hoy, 1.                                  |
| `id`, `version`, `name`, `description`, `icon` | Identidad. Los textos van en español e inglés.                                      |
| `family`                                       | `sql` (la fuente ejecuta la consulta), `tabular` o `api` (la fuente entrega filas). |
| `config.fields`                                | Los campos de la conexión, con cuáles son secretos.                                 |
| `dialect` (solo `sql`)                         | Comillas de los nombres y su escape, estilo de parámetros y cómo limitar.           |
| `resource` (solo `tabular` y `api`)            | Los campos que dicen qué se lee, y si el contenido lo sube una persona.             |
| `capabilities`                                 | Lo que sabe hacer.                                                                  |
| `requirements`                                 | Lo que exige de la instalación.                                                     |
| `settingsVersion`                              | La versión de lo que se guarda de este conector.                                    |

**Seis capacidades**: `catalog` (listar recursos y columnas), `estimate` (costo sin ejecutar),
`cancel` (cancelar detiene el trabajo en la fuente), `streaming` (entrega sin tener todo en
memoria), `read_only_session` (abre la sesión en solo lectura) y `async_jobs` (lanza una
consulta y la recoge después). Las tres que dependen de ejecutar una consulta (`estimate`,
`read_only_session`, `async_jobs`) son solo de la familia `sql`.

**Tres requisitos**: `outbound_network`, `native_binaries` y `local_disk`.

**Los métodos de la sesión salen de lo declarado**, y el compilador lo exige: un conector que
declara una capacidad y no trae su método no compila.

| Declara                   | La sesión tiene                          |
| ------------------------- | ---------------------------------------- |
| familia `sql`             | `execute(consulta, parámetros, límites)` |
| familia `tabular` o `api` | `read(recurso, opciones, límites)`       |
| `catalog`                 | `introspect`                             |
| `estimate`                | `estimate`                               |
| `async_jobs`              | `start`, `check`, `collect` y `stop`     |
| siempre                   | `close`                                  |

**Los valores nunca se pegan en el texto de la consulta.** Viajan aparte, con su tipo. El
dialecto dice cómo los recibe la fuente: con número (`$1`), en orden (`?`), con nombre (`@p1`)
o `inline`. Con `inline` la fuente no tiene parámetros y el conector está obligado a entregar
`literal`, su función de escape. Una lista de valores la expande el motor: una marca por valor.

**Un resultado se lee por lotes**: `columns`, `next()` (un lote o `null`), `stats()` y
`close()`. Quien lo pide siempre lo cierra. Los límites (`maxRows`, `maxBatchRows`,
`timeoutMs`, `maxBytesRead`) los hace cumplir el motor contando; el conector los recibe para
pedirle menos trabajo a la fuente cuando puede.

**Diez tipos comunes, cada uno con una sola forma de viajar**, que cabe en JSON sin perder nada:

| Tipo       | Cómo viaja                                                                  |
| ---------- | --------------------------------------------------------------------------- |
| `text`     | Texto.                                                                      |
| `integer`  | Número si cabe exacto; si no, texto con sus dígitos.                        |
| `decimal`  | Siempre texto, con sus decimales: `-1234.5600`.                             |
| `float`    | Número.                                                                     |
| `boolean`  | `true` o `false`.                                                           |
| `date`     | `AAAA-MM-DD`.                                                               |
| `datetime` | `AAAA-MM-DDTHH:mm:ss`, con `Z` al final si es un instante (siempre en UTC). |
| `time`     | `HH:mm:ss`.                                                                 |
| `json`     | Un valor JSON.                                                              |
| `binary`   | Texto en base64.                                                            |

Cualquiera puede ser nulo. Lo que el tipo no puede representar (NaN, infinitos, años fuera de
0001 a 9999) llega como nulo. `toCommonValue` hace la conversión y `isCommonValue` la comprueba.

**Siete clases de error**, como `SourceError`: `configuration`, `authentication`, `permission`,
`syntax`, `limit_exceeded`, `timeout` y `unavailable`. Cada una lleva un mensaje fijo, escrito
por el conector, y aparte el mensaje original de la fuente. La clase y el mensaje fijo salen por
la API a cualquiera que reciba el error. El mensaje original no: puede nombrar tablas o traer
el valor de una fila, así que solo lo entrega la ruta a quien tiene permiso para verlo. Lo que
un conector lance y no sea un `SourceError` se trata como falla del conector: sale como error
interno, sin detalle.

**La prueba de conexión devuelve un diagnóstico por pasos**: `resolve`, `connect`,
`authenticate`, `read` y `write_check`, cada uno pasó, falló o se saltó, con el error del que
falló. Además dice si la credencial puede escribir: `detected`, `not_detected` o `unknown`.

**El registro** (`createConnectorRegistry`) revisa cada conector al anotarlo, rechaza un `id`
repetido y entrega los manifiestos ordenados.

**Un conector de mentira de cada clase** vive en `@mixto/connectors/testing`, sobre una fuente
en memoria con cuentas, tablas y trabajos: `memory-sql` declara las seis capacidades y
`memory-rows` lee recursos y contenido subido. Los datos son inventados.

## Propuestas (no estaban pedidas)

El equipo las aprobó todas el 2026-11-18, tal como estaban. La revisión cambió después dos puntos de
lo aprobado: quién ve el mensaje original de la fuente y cómo se escapan los nombres citados.
El equipo aprobó los dos cambios el mismo día (ver "Cambios de la revisión").

- **Sesiones.** El plan listaba los métodos sueltos, cada uno con los datos de la conexión.
  Aquí `open` devuelve una sesión y los métodos van sobre ella. Así el motor reutiliza
  conexiones, decide cuántas abrir y siempre las cierra, y el modo de solo lectura y la
  cancelación tienen dónde vivir. Una sesión atiende un llamado a la vez.
- **Campos declarados en vez de un esquema Zod por conector.** El plan decía "esquema Zod".
  Un esquema Zod es código: no viaja por la API ni dice cómo dibujar un formulario. El conector
  declara una lista de campos de cinco clases (texto, secreto, entero, sí o no, lista cerrada)
  y de esa sola lista salen el formulario, la validación, qué se cifra y los tipos al compilar.
  Zod se sigue usando por dentro para revisar el manifiesto.
- **Los textos del conector van en su manifiesto**, en español e inglés obligatorios. Sumar un
  conector no toca los archivos de idioma de la app.
- **`settingsVersion` y conversiones.** Lo guardado de un conector lleva versión, igual que todo
  documento (ADR 0005). Cambiar sus campos exige subirla y entregar la conversión de cada
  versión anterior; sin ella el conector no se registra. Lo guardado por una versión más nueva
  se rechaza, no se adivina.
- **La puerta a la red.** Un conector nunca abre una conexión por su cuenta: pide el destino a
  `context.network.endpoint` o usa `context.network.fetch`. Ahí se revisan los destinos (tarea
  4), y es el punto de "transporte" que pedía el plan: un túnel se suma ahí sin tocar ningún
  conector.
- **Código de error nuevo en `core`: `source_error`, estado 424.** Así la clase de la falla y
  el mensaje fijo del conector salen por la API en vez de quedar como error interno. Se eligió
  424 y no 502 porque los intermediarios suelen cambiar la respuesta de un 502 por una página
  propia.
- **La forma exacta de cada tipo**: el entero como número cuando cabe, la `Z` que distingue un
  instante de una hora de reloj, la fracción de segundo sin ceros al final, y nulo para lo que
  no se puede representar. El plan solo fijaba que enteros grandes y decimales viajan como texto.
- **Trabajos que se recogen después** como cuatro métodos con un comprobante que se guarda y
  sirve desde otra sesión. Es lo que necesita una consulta larga en modo serverless (tarea 11).
- **Opciones de recurso, contenido subido y tipos corregidos.** `read` recibe las opciones
  declaradas en `resource.fields`, el contenido que subió una persona (`upload`) y los tipos
  que corrigió a mano (`typeOverrides`). La tarea 17 confirma o ajusta estas dos últimas.
- **Los parámetros pueden ser de ocho tipos**: todos menos `json` y `binary`.
- **El dialecto no declara tipos.** El plan los nombraba. La traducción de tipos la hace el
  conector en código y cada parámetro viaja con su tipo común, así que el motor no los
  necesita. Si el editor o el agente los piden, se agregan como dato opcional.
- **Versión del contrato en el manifiesto** (`contract: 1`). Un conector escrito para otra
  versión se rechaza al registrarlo con un mensaje claro.
- **El ícono es un SVG opcional** que la interfaz muestra solo como imagen, nunca insertado en
  la página.
- **Topes**: 64 campos, textos de 500 caracteres, mensaje de la fuente de 4.000, números de
  1.000 dígitos.

## Cambios de la revisión (2026-11-18)

Otra sesión revisó el contrato desde cero. Los dos primeros cambian lo que el equipo había aprobado:
los propuso la revisión y el equipo los aprobó el 2026-11-18. El resto son arreglos.

- **El mensaje original de la fuente ya no sale solo por la API.** Antes iba en el detalle
  público de todo `source_error`. Una fuente contesta cosas como "no es un número: (el valor)",
  con el dato de una fila, o nombra tablas que la persona no puede ver: quien solo mira una
  página lo habría recibido, y la tarea 25 promete que un dato sin permiso no sale por ningún
  camino. Ahora el error público trae la clase y el mensaje fijo del conector. El original va
  en el error (`sourceMessage`) y en `toSourceErrorData`, y lo agrega la ruta para quien edita
  la consulta o administra la conexión. El diagnóstico de la prueba de conexión lo sigue
  trayendo, porque es para quien administra la conexión.
- **El dialecto declara cómo se escapa un nombre citado** (`identifierEscape`: `doubled` o
  `backslash`), sin valor por defecto. Antes se repetía siempre la comilla. En las fuentes que
  leen la barra invertida como escape dentro de un nombre citado, eso no encierra el nombre: uno
  armado a propósito cerraba las comillas y seguía como consulta. Entre las referencias de F1
  hay una fuente así (tarea 15).
- El conector revisado (`checkConnector`, `defineConnector`, el registro) hace cumplir dos
  promesas en cada llamado: `test` y `open` reciben los datos de la conexión validados contra
  los campos del manifiesto, y la sesión que entrega `open` trae `close` y cada método
  declarado. Antes eran reglas que quien llama debía recordar.
- Los caracteres de control que se rechazan en un campo de una línea y en un nombre incluyen
  ahora el segundo bloque de control y los separadores de línea y de párrafo.
- Un JSON con más de 64 niveles llega como nulo, igual que lo demás que un tipo no puede
  representar. Antes hacía fallar la consulta entera como error del conector.
- `localize` con una variante regional que el conector no trae (`es-419`) entrega el idioma
  (`es`) antes de caer al inglés.
- Quedó escrito lo que estaba implícito: la señal del contexto cancela solo la prueba o la
  apertura; mientras un resultado sigue abierto, la sesión está ocupada; y el mensaje fijo de un
  error no trae nombres ni valores de la fuente.

Revisado y sin cambios: los campos declarados en vez de un esquema Zod por conector y el
dialecto sin tipos se sostienen. Ningún problema de `fields.ts` nombra un valor, `placeholder`
solo escribe nombres llanos, y los tipos que atan la sesión al manifiesto (`SessionOf`,
`AnyConnector`) hacen lo que dicen.

## Lo que cuesta

- Un formulario que no cabe en cinco clases de campo no se puede declarar. El caso conocido es
  entrar a una fuente con una ventana de permiso (OAuth con redirección). No está en F1; cuando
  llegue, se agrega una clase de campo.
- Declarar los campos con sus textos en dos idiomas es más largo que un esquema.
- Los tipos que atan la sesión al manifiesto son densos de leer. A cambio, el error aparece al
  compilar y no en producción.
- `introspect` devuelve el catálogo de una vez, hasta un tope, y avisa si quedó cortado. No hay
  forma de pedir solo una parte (un esquema, lo que calza con una búsqueda). En una fuente con
  más recursos que el tope, lo que queda fuera no se puede explorar. Si la tarea 7 lo necesita,
  se agrega como dato opcional del pedido (anotado por la revisión).

## Para las tareas que siguen

- **Tarea 2 (suite de conformidad).** Parte de `@mixto/connectors/testing`. Debe comprobar con
  `missingSessionMethods` que la sesión cumple lo declarado, con `isCommonValue` que cada valor
  viene en su forma única, que el resultado respeta el protocolo de lotes, que `literal`
  resiste la lista de entradas maliciosas, y exigir un ejemplo guardado por cada
  `settingsVersion` anterior. La lista de entradas maliciosas debe atacar también los nombres:
  crear en la fuente de prueba una tabla o columna con comillas y barras invertidas en el
  nombre y leerla citada con `quoteIdentifier`, para comprobar que el `identifierEscape`
  declarado es el de la fuente. Y comprobar que el mensaje fijo de un error no repite lo que se
  le mandó a la fuente.
- **Tarea 3 (conexiones y secretos).** `splitSecrets` separa lo que se cifra. Lo guardado se
  lee con `readStoredConfig`. El contrato oculta contraseñas escritas dentro de una dirección;
  falta quitar de errores y registros los secretos de la conexión por su valor, antes de que
  salgan a cualquier parte. Eso cubre también una contraseña escrita como `clave=valor` en el
  mensaje de la fuente, que el contrato no reconoce.
- **Tarea 4 (destinos de red).** Implementa `ConnectorNetwork`. Conviene una regla que impida a
  un conector importar la red directamente.
- **Tarea 6 (formulario).** Se dibuja desde `config.fields`: `advanced` pliega, `visibleWhen`
  muestra u oculta, `example` va en gris, y un secreto `multiline` acepta un archivo de llave.
- **Tarea 9 (motor).** Hace cumplir los límites contando, aunque el conector no los respete, y
  usa `quoteIdentifier`, `qualifiedName` y `placeholder` para armar la consulta. El tope de
  tamaño del resultado es suyo: no viaja al conector. Anota cada falla de la fuente completa
  (`toSourceErrorData`) en el historial y en el registro, porque el registro general no trae
  el mensaje original.
- **Rutas que devuelven una falla de la fuente (6, 9, 13).** El error público no trae el
  mensaje original. La ruta lo agrega solo después de preguntar con `can` si quien pide puede
  editar esa consulta o administrar esa conexión.
- **Tarea 15 (bodega).** Declara el `identifierEscape` de su fuente mirando su documentación.
- **Tareas 5, 15, 17 y 18.** Cada conector declara con `defineConnector` y se anota en el
  registro al arrancar la app. Ninguno nombra su plataforma fuera de su propia carpeta.

## Cómo se prueba

- 239 pruebas en `packages/connectors` y una nueva en `core`.
- Los dos conectores de mentira se declaran, se registran y se usan de punta a punta: prueba
  de conexión con cada falla, catálogo, consulta con los diez tipos, parámetros, lotes,
  límites, cancelación, estimación, trabajos entre sesiones, lectura de recursos y de
  contenido subido.
- `contract.types.test.ts` comprueba lo que no debe compilar: una capacidad sin su método, una
  sesión sin `close`, un dialecto `inline` sin `literal`, un campo que el manifiesto no declara.
- La contraseña de prueba no aparece en ningún diagnóstico, error ni línea del registro.
- El dato de una fila que la fuente repite en su mensaje no aparece en el error público.
- Un nombre armado para cerrar las comillas con una barra invertida queda encerrado.

## Segunda ronda del contrato (ADR 0066, 2026-11-20)

El equipo aprobó el 2026-11-20 la segunda ronda, que cambia este contrato. El detalle está en el
[ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md). Lo que dejó de ser como dice arriba:

- La versión del contrato es la 2 (`contract: 2`).
- El dialecto declara además cómo escapa los textos (`stringEscape`) y qué separa dos sentencias
  (`statementSeparator`), y puede declarar el nombre de cada tipo de parámetro
  (`parameterTypes`): con eso la marca va con su tipo.
- Los requisitos son cuatro: se suma `local_files`.
- `read_only_session` promete el efecto y dice que decide la fuente: abre la sesión en solo
  lectura, o clasifica cada sentencia antes de ejecutarla.
- `not_detected` es una revisión completa de los permisos de escritura; quien miró una parte
  dice `unknown`.
- Las opciones de `read` las valida y completa `checkConnector` antes de llamar al conector.
- El tope de 1.000 dígitos vale también para un `bigint`.
