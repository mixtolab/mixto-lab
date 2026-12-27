# 0036. Conector de API

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en otra sesión el mismo día (ver
"Cambios de la revisión", al final). Tarea 18 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: la implementación de referencia de la familia API, un servicio HTTP genérico que
responde JSON. Pone a prueba la autenticación por cabecera, la paginación y el aplanado de
respuestas. Queda terminada cuando pasa la suite de conformidad contra un servidor simulado, con
paginación y límite de peticiones, y cuando ningún destino interno ni de metadatos se alcanza
(con la validación de la tarea 4).

## Decisión

**Un paquete propio, `@mixto/connector-api`** (`packages/connector-api`, id `http-json`). Se anota
en el registro con `createApiConnector()`, en un solo lugar de la app (`server/connectors.ts`).
No trae dependencias de terceros: habla con el servicio solo por `context.network.fetch`.

**Qué declara el manifiesto.** Familia `api`, `settingsVersion` 1.

| Parte       | Valor                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------- |
| Conexión    | `baseUrl`, `authType`, `headerName`, `token` (secreto), `testPath`, `allowPlainHttp`      |
| Recurso     | `path`, `query`, `recordsPath`, `pagination` y sus parámetros, `maxPages`, `flattenDepth` |
| Capacidades | `cancel`, `streaming`                                                                     |
| Requisitos  | `outbound_network`                                                                        |
| No declara  | `catalog`: un servicio HTTP genérico no dice qué rutas tiene                              |

La conexión es el servicio (su dirección y su credencial). Qué se lee lo dicen las opciones de
cada recurso, que el manifiesto declara como campos: el formulario sale de ahí.

**La credencial va en una cabecera, nunca en la dirección.** Tres modos: `Authorization: Bearer`,
una cabecera con el nombre que elija la persona, o ninguna. Una cabecera propia no puede ser una
de las que maneja la conexión (`Host`, `Content-Length`, `Cookie`...). La dirección del servicio
no puede traer usuario, parámetros ni fragmento, y `http` solo se acepta con
`allowPlainHttp` encendido (como `sslMode` en Postgres: lo seguro es el valor por defecto).

**Una ruta siempre cuelga del servicio.** `path` empieza con una barra, no trae parámetros (van
en `query`) ni sube de carpeta. Una ruta que cambia de servidor (`//otro`, una dirección
completa, `/../`) se rechaza antes de pedir nada.

> **Nota (2026-11-25, [ADR 0156](0156-rutas-codificadas-en-el-conector-de-api.md)).** «No sube de
> carpeta» se juzga sobre la ruta decodificada y sin blancos del todo, partida por `/` y `\`:
> `/..%2Fadmin`, `/%5C..%5Cadmin`, `/%252E%252E%252F` o `/%2%20e%2%20e/` se rechazan. Una barra
> codificada que no deja un segmento de puntos (`/archivos/a%2Fb`) se pide como se escribió.

**Paginación, cuatro estilos y uno sin paginar.**

| Estilo     | Cómo pide la siguiente                                                              |
| ---------- | ----------------------------------------------------------------------------------- |
| `none`     | Una sola petición.                                                                  |
| `page`     | Número de página, desde `firstPage`. Termina en una página vacía.                   |
| `offset`   | Desplazamiento, sumando lo que llegó (no lo que se pidió). Termina en una vacía.    |
| `cursor`   | El cursor que dio la página anterior (`nextPath`). Termina cuando falta o es vacío. |
| `next_url` | El enlace que dio la página anterior, solo si es del mismo origen que el servicio.  |

La primera página se pide al abrir la lectura, porque de ella salen las columnas. Las demás se
piden a medida que quien lee pide lotes: no se guarda más de una página a la vez, y al llegar al
tope de filas (o al cerrar el resultado) no se pide ninguna más.

**Límite de peticiones, en dos partes.**

- _Por lectura_ (`maxPages`, 100 por defecto): una lectura que necesita más peticiones se detiene
  con un error `limit_exceeded`, en vez de pedir sin fin. Si el servicio repite la página
  anterior, o da un cursor o un enlace que ya se pidió (un servicio que ignora la paginación o
  da vueltas), la lectura se detiene antes, con un error `configuration`.
- _Del servicio_: ante un 429, o un 503 con `Retry-After`, espera lo que dice (hasta 10 segundos,
  hasta 3 reintentos, y cortando si se cancela). Si sigue pidiendo esperar, o pide más de 10
  segundos, la lectura se detiene con `limit_exceeded`.

**Aplanado y tipos.** Cada registro tiene que ser un objeto. Los objetos anidados se aplanan
hasta `flattenDepth` niveles (3 por defecto) con el nombre unido por puntos (`cliente.dir.ciudad`);
las listas y lo que pasa de ese nivel quedan como una columna JSON. Las columnas y sus tipos
salen de los registros de la primera página: entero, flotante, booleano, fecha y fecha y hora
(si todos los valores tienen la forma ISO; una fecha que no existe, como `0000-00-00`, llega nula
en una columna de fechas y hace texto de cualquier otra), texto y JSON; si los valores se
mezclan, texto (o JSON, si hay objetos o listas). Un objeto que en algún registro viene nulo o
vacío no suma una columna aparte. Un campo que cambia de forma en una página posterior (un
objeto que pasa a ser un valor suelto) es un error que nombra el campo; un valor suelto que pasa
a ser un objeto se lee con el tipo de su columna. Lo que el JSON no distingue (decimales, horas,
binarios, un entero guardado como texto, un documento que no debe aplanarse) lo corrige la
persona con los tipos corregidos de la lectura (`typeOverrides`); una columna corregida se lee
entera. Un entero que no cabe exacto en un número (como un identificador de 19 dígitos) llega
con todos sus dígitos.

**Los errores caen en las siete clases** por el estado de la respuesta: 401 `authentication`, 403
`permission`, 404 y los demás 4xx `configuration`, 408 y 504 `timeout`, 429 `limit_exceeded`, 5xx
`unavailable`. El mensaje fijo no trae la ruta ni nada de lo que respondió el servicio; el de la
fuente trae el estado y la ruta que escribió la persona (con el número de página, si no es la
primera), nunca una dirección que dio el servicio. Nunca se copia el cuerpo de una respuesta.

**Destinos de red.** Toda petición sale por `context.network.fetch`, que revisa el destino de
cada salto. Además, el conector no deja que el servicio elija otro servidor: sigue una
redirección solo si es del mismo origen que la dirección del servicio (de a una, hasta 5, cada
salto otra vez por la puerta), y rechaza sin pedirlo el enlace de la página siguiente que
apunta a otro origen. Así la petición no llega a un servidor interno que la instalación deja
alcanzar pero nadie escribió, ni pasa a `http` cuando la conexión pide cifrado, y la credencial,
en la cabecera que sea, no sale del origen del servicio.

**Abrir una sesión pide una vez la ruta de prueba**, igual que la prueba de conexión. Así una
credencial mala, un permiso que falta o un servicio caído se ven al abrir, que es lo que exige la
suite, y no en la primera lectura.

## Propuestas (no estaban pedidas)

- **El nombre del paquete, el id `http-json` y los tres modos de credencial.** El plan decía solo
  "autenticación por cabecera".
- **`allowPlainHttp`**, apagado por defecto: con `http` la credencial viaja sin cifrar.
- **Cuatro estilos de paginación y los campos que cada uno pide.** El plan decía "paginación".
- **Parar en una página vacía** (`page`, `offset`) en vez de en una más corta que lo pedido: un
  servicio que acota el tamaño de página da menos de lo pedido y aún tiene más. Cuesta una
  petición más.
- **El límite de peticiones por lectura y la espera ante 429 / `Retry-After`**, con los topes de
  3 reintentos y 10 segundos.
- **Cortar al repetirse una página, un cursor o un enlace.**
- **`write_check` con `OPTIONS` y `Allow`.** Nunca se manda una petición que escriba. Si la
  ruta de prueba anuncia métodos de escritura, el diagnóstico dice `detected`. Que no los anuncie
  no prueba nada, así que nunca dice `not_detected`: queda `unknown`. Es una señal débil y la
  pantalla no debe presentarla como garantía.
- **Los tipos se infieren de la primera página**, con fechas ISO reconocidas; una columna que
  aparece en una página posterior no entra (salvo que la persona la corrija a un tipo), y un valor
  posterior que no cabe en el tipo de su columna es un error `configuration` que nombra la
  columna y no el valor, en vez de un nulo.
- **Enteros grandes sin perder dígitos** al leer la respuesta (`JSON.parse` con el texto original
  del número).
- **Tope de 16 MiB por respuesta y de 500 columnas.** Una respuesta más grande no se corta a
  medias: es un error de límite, porque el JSON cortado no se puede leer. La revisión sumó un
  tope de un millón de valores por respuesta (ver "Cambios de la revisión").
- **Sin catálogo.** Una lectura con `resource` o con `upload` se rechaza con un error de
  configuración; el recurso lo definen las opciones.
- **El servicio simulado** vivía en un archivo con `.test.` en el nombre, para pasar la regla 5
  de `scripts/check-deps.mjs`. La revisión lo cambió: ahora es `src/testing/simulated-service.ts`
  y la regla exceptúa las ayudas de prueba de los conectores (ver "Cambios de la revisión").

## Lo que cuesta

- **Sin catálogo no hay explorador.** La persona escribe la ruta. Descubrir rutas (un archivo
  OpenAPI, por ejemplo) sería otra capacidad o una familia nueva.
- **Las columnas son las de la primera página.** Una columna que solo trae alguna página se pierde
  en silencio, salvo que se corrija. Un servicio con registros muy desparejos necesita esa
  corrección.
- **Un entero en la primera página y un decimal en la tercera** es un error: el JSON no distingue
  `10` de `10.0`. La persona corrige la columna a flotante.
- **Las fechas en número** (segundos desde 1970) no se leen: no están entre las formas que
  `toCommonValue` acepta para `datetime`. Se leen como entero y se convierten en la consulta.
- **`page` y `offset` piden una página de más** (la vacía que confirma el final), y esa cuenta
  entra en `maxPages`.
- **Solo GET.** Un servicio que se consulta con `POST` (GraphQL, por ejemplo) no cabe todavía.
- **La ruta de prueba por defecto es `/`.** Muchos servicios no responden ahí. Como abrir una
  sesión la pide, una ruta de prueba que da 404 impide leer: por eso el campo está a la vista y
  no plegado, y la persona la cambia a una ruta que sí responda y pida la credencial.
- **Sin espaciar las peticiones por su cuenta.** Solo reacciona a un 429: un límite por segundo
  del servicio se descubre chocando con él.
- **Las respuestas no se descomprimen** (la puerta a la red no lo hace) y no se pide `gzip`.
- `cancel` aquí significa cortar la petición en curso y no pedir más: lo que el servicio ya
  empezó a hacer para esa petición depende de él.
- **Un servicio que entrega desde otro servidor no se puede leer.** Una redirección a otro origen
  (otro dominio, otro puerto, o `http` en vez de `https`) es un error. La persona escribe en la
  conexión la dirección a la que redirige el servicio.
- **Una respuesta con más de un millón de valores no se lee**, aunque pese menos de 16 MiB. Pasa
  con un servicio que entrega todo en una sola página; con paginación no se llega.

## Para las tareas que siguen

- **Tarea 16 y 17 (materialización).** Quien lee este conector pasa `options` y, casi siempre,
  `typeOverrides`. Un conector sin catálogo no se puede explorar: el formulario del dataset debe
  pedir la ruta y mostrar las columnas que salen de una lectura corta (con `maxRows` bajo).
- **Tarea 20 (guía).** Dos huecos del contrato que este conector encontró (no se cambian aquí,
  los cambios al contrato son del equipo):
  - La suite salta `error_classes` y `error_messages` para un conector que define su recurso por
    opciones: solo provoca "un recurso que no existe" si la lectura trae `resource`. El arnés no
    tiene cómo dar una lectura que falle. Se cubre con las pruebas propias del paquete
    (`connector.test.ts`, "cada estado cae en su clase").
  - El envoltorio de `checkConnector` valida los datos de la conexión pero no las opciones del
    recurso, y `ResourceOptionsOf` las tipa con sus valores por defecto ya puestos. Quien llama a
    `read` tiene que escribir todo, y el conector revisa otra vez con `parseFieldValues`. Lo
    natural es que el envoltorio las valide y complete, como hace con la conexión.
- **Tarea 19 (retención, auditoría).** El mensaje de la fuente trae el estado y la ruta que
  escribió la persona, sin parámetros.
- **Tarea 22 y 23.** Comparten con este conector la regla de que el servicio no elige otro
  servidor: una redirección o un enlace se siguen solo dentro del origen que escribió la persona.
  Con la regla de la instalación por defecto, la puerta a la red deja llegar a esta máquina y a
  la red privada, así que seguir una redirección a otro origen lleva a donde nadie eligió.

## Cómo se prueba

- **La condición de la tarea**, en `conformance.test.ts`: la suite pasa 13 de 22 contra el
  servicio simulado, y se saltan 9 con su motivo a la vista:
  `catalog`, `estimate`, `async_jobs` y `read_only_session` (no los declara); `parameters`,
  `malicious_values` e `identifier_names` (solo la familia `sql` ejecuta consultas); y
  `error_classes` y `error_messages` (ver arriba). La prueba comprueba que la suite pasó por
  varias páginas con el cursor que dio el servicio, que el servicio limitó (429) y el conector
  esperó, que no hubo ninguna petición de escritura y que no quedó nada en curso en el servicio.
- **El servicio simulado** (`testing/simulated-service.ts`) escucha en un puerto que pide el
  sistema, con datos inventados: una credencial en cabecera con tres cuentas, una tabla por
  estilo de paginación, límite de peticiones y una ruta lenta.
- **Propias del conector** (`connector.test.ts`, 44): cada paso de la prueba de conexión, cada
  estilo de paginación (qué pidió, en qué orden), los topes de filas y de bytes, el límite de
  peticiones y el 429, la cancelación en medio, durante una espera y mientras se busca el nombre del servidor, cerrar un resultado o la sesión con una página en camino (corta en el acto y deja el servicio sin trabajo), cada estado a su clase y que
  el mensaje no repite la ruta ni el cuerpo, que la credencial no sale en ningún error,
  informe ni registro aunque el servicio la repita, y los destinos: metadatos (como dirección,
  por un nombre, tras una redirección y como enlace de la siguiente página), redes privadas
  cerradas, una ruta o un enlace que cambia de servidor, y una redirección a otro servidor. Cada
  una de estas pruebas falla si se quita la regla que cuida (se comprobó quitándola).
- `records.test.ts` (17): aplanar, tipos, valores y enteros grandes.
- Tras la revisión: 77 pruebas en el paquete (antes 62): 54 en `connector.test.ts`, 22 en
  `records.test.ts` y la de la suite. Detalle abajo.

## Cambios de la revisión

Revisión en frío del 2026-11-18, en otra sesión, con el modelo revisor del plan. La condición de
la tarea se cumplía: la suite pasa 13 de 22 contra el servicio simulado (por comando y en
`conformance.test.ts`), con paginación y con el límite de peticiones de verdad. La revisión buscó
por dónde una petición podía llegar a otro lado, qué límite no acotaba lo que decía y dónde un
dato se perdía en silencio. Cada arreglo tiene su prueba, y cada prueba nueva falla con el código
de antes.

**Graves, cerrados**

- **El servicio elegía a qué servidor iba la petición.** Con credencial `bearer` o sin
  credencial, una redirección se seguía a cualquier origen que la regla de la instalación
  dejara alcanzar. Con la regla por defecto eso incluye esta máquina y la red privada: un
  servicio de afuera que redirige a `http://10.0.0.5/...` hacía que la app pidiera ahí y
  devolviera esas filas. También lo lograba un editor, sin poder crear conexiones, si el
  servicio tenía una ruta que redirige a donde se le pida (`path` y `query` los escribe quien
  arma el dataset). Por el mismo camino, una redirección a `http` se seguía aunque la conexión no
  permitiera `http`. Ahora el conector pide con `redirect: "manual"` y sigue una redirección solo
  si es del mismo origen que la dirección del servicio, de a una y hasta 5, cada salto otra vez
  por la puerta a la red. Una a otro origen es un error `configuration` que no nombra la
  dirección. Como la credencial ya no sale del origen, tampoco hace falta que una cabecera propia
  impida toda redirección: ahora una redirección dentro del servicio funciona con cualquier
  credencial.
- **El tope de 16 MiB no acotaba la memoria.** Una respuesta de 15 MB hecha de objetos vacíos
  ocupaba más de 1,2 GB mientras se leía y bloqueaba el proceso 2,6 segundos (medido). La
  memoria depende de cuántos valores trae la respuesta, no de sus bytes, y el `reviver` que
  guarda los enteros grandes la triplicaba. Ahora se cuentan los valores antes de leer (una
  pasada por el texto, sin contar lo que va dentro de un texto): con más de un millón, la lectura
  se detiene con `limit_exceeded`. Y el `reviver` corre solo si la respuesta trae una corrida de
  16 cifras, que es lo mínimo para un entero que no cabe exacto en un número.

**Menores, cerrados**

- **Un cursor que daba vueltas entregaba filas repetidas.** Solo se cortaba si el mismo cursor
  venía dos veces seguidas: con A, B, A, B... la lectura entregaba las mismas filas hasta el
  tope de filas o de peticiones. Ahora se recuerdan todos los cursores y enlaces pedidos (su
  huella, no el texto) y uno repetido corta con `configuration`. La página anterior también se
  compara por su huella, sin guardar su texto.
- **Un campo que cambiaba de forma después de la primera página quedaba nulo en silencio**, contra
  lo que este ADR prometía. Un número que pasaba a objeto, o un objeto aplanado en columnas que
  pasaba a número, daban columnas nulas. Ahora un objeto que deja de serlo es un error que nombra
  el campo; un valor suelto que pasa a objeto se lee con el tipo de su columna (texto o JSON lo
  reciben, un número no y es un error); y nulo, `{}` o `[]` siguen siendo nulos.
- **Un cursor numérico de 19 cifras** llegaba como entero grande y se rechazaba ("no es texto ni
  número"). Ahora viaja con todas sus cifras.
- **Una fecha que no existe hacía de una columna una fecha con todo nulo.** `0000-00-00` o
  `2031-02-30` en la primera página daban una columna `date` cuyos valores llegaban nulos. Ahora
  una fecha que no existe solo llega nula en una columna con otras fechas de su misma forma (como
  todo lo que el tipo no puede representar); en cualquier otra columna, la vuelve texto y
  conserva su valor. Un primer arreglo de la revisión la descartaba sin más, y una columna con
  `5` y `0000-00-00` pasaba a entero y fallaba: se vio antes de fusionar y tiene su prueba.
- **Un objeto que a veces viene nulo sumaba una columna vacía.** Con `{ "a": { "b": 1 } }` y
  `{ "a": null }` salían `a.b` y una columna `a` de texto, siempre nula; y como `a` era columna,
  un `a` que después llegaba como número no se notaba. Ahora un objeto que en la primera página
  viene a veces nulo, `{}` o `[]` no suma columna, y sigue contando como objeto.
- **El mensaje de la fuente traía la ruta entera de la dirección**, también la de un enlace que
  dio el servicio, que puede traer una firma o una clave en la ruta (el ADR 0025 no escribe rutas
  en ningún error). Ahora trae la ruta que escribió la persona y, si no es la primera, el número
  de página: `HTTP 500 on GET /pedidos (page 3)`.
- **Cerrar la sesión no cortaba una lectura que esperaba su primera página**: seguía hasta que
  respondiera el servicio y después entregaba un resultado de una sesión cerrada. Ahora la corta
  en el acto.
- **Los topes de 16 MiB por respuesta y de 500 columnas no tenían prueba.** Ahora la tienen (con
  y sin tamaño anunciado), y fallan si se quita el tope.

**La regla 5 de `check-deps` y el servicio simulado.** El constructor dejó el servicio simulado en
un archivo con `.test.` en el nombre, excluido de vitest, para que pudiera abrir un servidor. La
revisión lo cambió: el servicio no es una prueba sino una ayuda que usan la suite por comando y
los recorridos, y el nombre abría un hueco en la regla (cualquier archivo llamado así la salta,
y este lo exporta el paquete). Ahora `src/testing/` de un paquete `@mixto/connector-*` queda
fuera de la regla 5, porque sus ayudas levantan servidores de mentira en la propia máquina, y
una regla nueva impide que el resto del conector importe esas ayudas (por ruta relativa o por
`<paquete>/testing`). Esto cambia lo que decidió la revisión de la tarea 5 (ADR 0026: "las
ayudas de prueba siguen bajo la regla") solo para los paquetes de conectores; las de
`@mixto/connectors` siguen bajo ella. Sirve también a las tareas 17, 22 y 23, que necesitarán un
servidor de mentira. El servicio quedó en `src/testing/simulated-service.ts`.

**Propuestas de la revisión** (no estaban pedidas, van por defecto): seguir redirecciones solo
dentro del origen del servicio; el tope de un millón de valores por respuesta; que una fecha que
no existe llegue nula entre fechas y vuelva texto cualquier otra columna; que un objeto a veces
nulo no sume columna; el número de página en el mensaje de la fuente; y la excepción de
`src/testing/` en la regla 5 con su regla contra importar las ayudas.

**Revisado y sin cambios**: toda petición sale por `context.network.fetch` y no hay otra salida
a la red; una ruta, la de prueba y la dirección del servicio no se escapan del servicio (puntos,
`//`, barras invertidas, espacios, `%2e`); el enlace de la página siguiente vale solo en el mismo
origen; la credencial va solo en una cabecera, no puede ir en una que maneja la conexión, y un
valor con saltos de línea se rechaza sin repetirlo; la credencial no aparece en errores,
informes ni registros aunque el servicio la repita; la espera ante 429 tiene tope de 3
reintentos y 10 segundos y se corta al cancelar; solo se piden `GET` y `OPTIONS`, y
`write_check` nunca dice `not_detected`; el contrato del conector (ADR 0022) no se tocó.

**Los dos huecos del contrato, confirmados** (no se cambiaron, son del equipo):

- La suite no puede provocar "un recurso que no existe" en un conector cuyo recurso lo definen las
  opciones: `provokeErrors` (`conformance/checks.ts`) solo lo intenta si la lectura del arnés trae
  `resource`. Por eso `error_classes` y `error_messages` se saltan aquí. Lo cubren las pruebas
  propias del paquete. Para cerrarlo, el arnés podría entregar una lectura que debe fallar.
- `checkConnector` envuelve `test` y `open` con `assertFieldValues`, pero devuelve la sesión tal
  cual: `read` recibe `options` sin validar, aunque `ReadRequest.options` dice "ya validadas" y
  `ResourceOptionsOf` las tipa con los valores por defecto puestos. El conector las revisa otra
  vez con `parseFieldValues`.

**Queda abierto**

- Agregar este conector tocó tres archivos de la app (`server/connectors.ts`, `package.json`,
  `next.config.ts`), el lockfile, el CI y los recorridos (`conexiones.spec.ts` cambió porque con
  dos conectores aparece la galería). Es lo mínimo con la forma en que la app anota los
  conectores hoy (ADR 0027), pero el criterio de F1 "agregar un conector no modifica ningún
  archivo fuera de su carpeta" no se cumple al pie de la letra. Queda para la tarea 20 o 21.
- La regla nueva impide que el código del conector importe sus ayudas de prueba, pero no que lo
  haga el código de la app que no es prueba.
- Una clave vacía en un registro (`""`) sale como una columna sin nombre: el almacén de la
  materialización (tareas 16 y 17) tendrá que darle uno.
- Un entero grande dentro de una columna JSON pierde cifras: el tipo JSON lleva números.
- Un entero en la primera página y un decimal en otra sigue siendo un error (ver "Lo que cuesta").
- Las esperas ante 429 pueden sumar 30 segundos por página. Lo que acota la lectura entera es el
  plazo que pone el motor.

## Cambio de la tarea 26 (ADR 0066, 2026-11-20)

Los dos huecos del contrato que este conector encontró quedaron cerrados en el
[ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md): el arnés entrega una lectura que
tiene que fallar (`missingRead`: una ruta que el servicio no tiene), así que `error_classes` y
`error_messages` ya no se saltan; y las opciones de `read` las valida y completa el contrato
antes de llamar al conector. La suite pasa 16 comprobaciones y salta 10.

## Cambio del arreglo (ADR 0072, 2026-11-20)

Dos cosas de este ADR quedaron mejor dichas en el
[ADR 0072](0072-presupuesto-del-cuerpo-y-503-en-el-conector-de-api.md). El tope de bytes de una
lectura se hace cumplir al leer cada cuerpo, con el menor entre el tope de una respuesta y lo que
queda del presupuesto, y no después. Y un 503 con `Retry-After`, igual que un 429, es
`limit_exceeded` cuando se agotan los reintentos: la lista de clases de más arriba ("5xx
`unavailable`") vale para un 5xx sin `Retry-After`.

## Nota del 2026-11-25

Cómo se une la dirección del servicio con una ruta, y qué pasa con una `//` en la dirección, lo
dice el [ADR 0155](0155-una-sola-barra-entre-la-direccion-del-servicio-y-la-ruta.md): una
dirección sin ruta armaba `//ruta`.
