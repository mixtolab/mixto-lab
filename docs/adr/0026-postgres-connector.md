# 0026. Conector de Postgres

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en frío el 2026-11-18 (ver
"Cambios de la revisión", al final). Tarea 5 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: la implementación de referencia de la familia SQL sobre servidor, con Postgres. Pone
a prueba parámetros nativos, sesión de solo lectura, cancelación y esquemas. Queda terminada
cuando pasa la suite de conformidad contra un contenedor.

## Decisión

**Un paquete propio, `@mixto/connector-postgres`** (`packages/connector-postgres`). Todo lo que
nombra a Postgres vive ahí: el contrato, el motor y la interfaz no lo conocen. Se anota en el
registro con `createPostgresConnector()`; quien lo anota es la app, en un solo lugar (tarea 6).
Declara `pg` y `pg-cursor` y los paquetes del repo que usa. (Desde otro pendiente, `pg-cursor` solo
corre una vez lo que no cabe en un cursor de la base: [ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md).)

**Qué declara el manifiesto.** Familia `sql`, `settingsVersion` 1 (nada que convertir todavía).

| Parte       | Valor                                                                       |
| ----------- | --------------------------------------------------------------------------- |
| Campos      | `host`, `port` (5432), `database`, `user`, `password` (secreto), `sslMode`  |
| Dialecto    | Nombres con comillas dobles, la comilla se repite; parámetros `$1`; `LIMIT` |
| Capacidades | `catalog`, `estimate`, `cancel`, `streaming`, `read_only_session`           |
| Requisitos  | `outbound_network`                                                          |
| No declara  | `async_jobs`: Postgres no lanza una consulta para recogerla después         |

El destino (servidor, puerto, base, usuario) va en campos legibles y solo la contraseña es
secreta, como pide el ADR 0024.

**Cómo conecta.** Pide el destino a `context.network.endpoint` y conecta a la dirección ya
revisada. El nombre que escribió la persona viaja aparte (`servername`) para comprobar el
certificado; si escribió una dirección numérica, el certificado se comprueba contra esa. Nada sale a la red por otro camino: la regla 5 de `check-deps` lo exige y una
prueba lo comprueba con una política que no deja pasar el destino.

**Cada sesión parte fijada** con opciones de arranque: instantes en UTC, fechas en formato ISO,
decimales completos, binarios en hexadecimal y `default_transaction_read_only`. Así el resultado
no depende de cómo esté configurado el servidor. La zona UTC es técnica, para que un instante
salga siempre igual; no es la zona de ninguna instalación.

**Solo lectura, en tres capas.** (1) La sesión parte en solo lectura. (2) Cada consulta corre en
`begin read only` seguida de un `select 1` que fija el modo: antes de la primera consulta el
servidor deja pasar un `set transaction read write`, y esta sesión no se lo deja a quien escribe
la consulta. (3) Siempre termina en `rollback`. Una escritura sale como error de clase
`permission`. La credencial sigue siendo la única garantía real, y la prueba de conexión
advierte cuando puede escribir.

**Un resultado se lee con un cursor del servidor**, por lotes del tamaño que pide el motor, sin
cargar nada entero en memoria. Se leen solo las filas que faltan hasta `maxRows`. Cerrar un
resultado a medias suelta el cursor y deshace la transacción. (Cambió con otro pendiente: el cursor
es de la base, `declare … cursor for` y `fetch`, y la sesión fija los plazos antes y después de
cada lote. Lo que no cabe en un cursor ya no entrega filas. Ver el
[ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md).)

**Los valores viajan como parámetros** y como texto: el servidor decide el tipo por el lugar
donde aparece cada uno. Los resultados vuelven como texto y se convierten aquí por tipo (la
librería no interpreta nada), así que un entero grande, un decimal o una fecha llegan en la forma
única del contrato.

| Tipo de Postgres                                | Tipo común                                   |
| ----------------------------------------------- | -------------------------------------------- |
| `bool`                                          | `boolean`                                    |
| `int2`, `int4`, `int8`, `oid`                   | `integer`                                    |
| `float4`, `float8`                              | `float` (`NaN` e infinitos llegan como nulo) |
| `numeric`                                       | `decimal`                                    |
| `date`, `time`                                  | `date`, `time`                               |
| `timestamp`, `timestamptz`                      | `datetime` (con `Z` solo la que lleva zona)  |
| `json`, `jsonb`                                 | `json`                                       |
| `bytea`                                         | `binary`                                     |
| el resto (`uuid`, arreglos, intervalos, rangos) | `text`, tal como lo escribe el servidor      |

**Cancelar corta el trabajo en el servidor.** Cuando se activa la señal mientras algo corre, el
conector abre otra conexión y llama a `pg_cancel_backend` sobre la primera; después espera ese
corte antes de deshacer la transacción, para que no le caiga a lo que viene. La sesión queda
usable. Si no logra cortar (no puede abrir la otra conexión, o el servidor contesta que ese
proceso no es suyo), la conexión se da por perdida y se cierra, y el llamado termina igual. Un llamado que parte ya
cancelado no llega al servidor. El plazo (`timeoutMs`) se fija además en el servidor con
`statement_timeout`, y su error sale como clase `timeout`. (Desde otro pendiente se fija antes de
cada lote, con lo que queda, junto con el plazo de la transacción ociosa: una consulta ya no se lo
puede quitar. ADR 0059.)

**Errores.** Cada código del servidor (SQLSTATE) y cada error de red van a una de las siete
clases (`errors.ts`): rechazo de la credencial, permisos o sesión de solo lectura, base que no
existe, plazo, recursos, caída de la conexión, sintaxis o dato que no calza. El mensaje fijo es
nuestro y no repite nada de lo que se mandó; el original va en `sourceMessage`. No se guarda el
error del servidor como causa: trae campos con datos de la fuente.

**La prueba de conexión.** `resolve` (la puerta a la red), `connect` y `authenticate` (la
librería los hace juntos: si el servidor contestó y fue él quien no dejó entrar, cuenta como
`authenticate`), `read` y `write_check`. La versión sale como `PostgreSQL <versión>`.

**El catálogo** lista tablas, vistas, vistas materializadas, particionadas y externas de los
esquemas de la persona (sin los del sistema), solo las que su credencial puede leer (también si
el permiso es sobre algunas columnas: lista esas y no las otras), con columnas, tipo de la
fuente, si admiten nulos, comentario y un conteo estimado. `estimate` usa
el plan del servidor (`explain`): filas y bytes calculados, sin ejecutar nada.

**La suite.** `testing/harness.ts` (`postgresHarness`) la corre contra un Postgres de verdad:
crea una base con nombre al azar, la carga con los datos de la suite, crea tres cuentas con
contraseña al azar (una que lee, una que escribe y una sin permisos) y lo borra todo al
terminar. Va por la puerta a la red real. `TEST_DATABASE_URL` apunta a una cuenta que pueda
crear bases y cuentas. La integración continua lo corre contra el contenedor de Postgres que ya
usa para las pruebas.

## Propuestas (no estaban pedidas)

- **Un paquete aparte**, y no una carpeta dentro de `@mixto/connectors`. Así sumar o quitar un
  conector no toca el contrato, y la regla 5 de `check-deps` ya lo cubre (`@mixto/connector-*`).
- **`pg-cursor` como dependencia nueva**, además de `pg` (que ya usa `@mixto/db`). Es lo que
  da lotes de verdad con parámetros nativos y una consulta de solo lectura que el servidor
  rechaza con el código de permisos.
- **Cifrado de la conexión**: tres opciones y por defecto la más estricta, cifrar y verificar
  el certificado. Quien conecta a un servidor sin certificado válido elige la que no verifica o
  la que no cifra, y el formulario lo dice.
- **`estimate` con el plan del servidor**, aunque el plan lo exigía solo para la bodega. Es
  barato y la interfaz lo puede mostrar.
- **No declarar `async_jobs`.** La tarea 11 (consultas largas por la cola) no cuenta con este
  conector para recoger después: una consulta larga corre en una sesión que el motor mantiene
  abierta.
- **Qué significa "puede leer" en la prueba.** Falla solo si hay tablas o vistas y la
  credencial no puede leer ninguna. Una base vacía pasa.
- **Qué significa "puede escribir".** Ser superusuaria, poder escribir todo (`pg_write_all_data`),
  poder escribir en alguna tabla o poder crear objetos en algún esquema.
- **Lo que no tiene tipo común llega como texto** (`uuid`, arreglos, intervalos): es lo que
  escribe el servidor, sin adivinar una estructura.
- **El `select 1` que fija el modo de la transacción** (ver arriba).
- **El arnés crea y borra bases y cuentas** del servidor de prueba, y el nombre de cada una
  lleva un sufijo al azar para que dos corridas a la vez no se pisen.

## Lo que cuesta

- Cancelar usa una conexión más, con la misma credencial. En un servidor sin conexiones libres
  el corte falla y la conexión se pierde (la consulta igual termina por su plazo, que desde otro
  pendiente no se puede quitar: ADR 0059).
- La sesión es una sola conexión. Quien la maneja (el motor, tarea 9) decide cuántas abrir.
- Un `set_config` dentro de la consulta no llega al llamado siguiente: se deshace con la
  transacción (hay prueba). Un `set` ya no corre como consulta: no es una lectura (ADR 0059). Lo que sí queda en la sesión, aunque la transacción se
  deshaga, son los candados que no son de la transacción (`pg_advisory_lock`) y las sentencias
  preparadas (`prepare`). El motor debe dejar pasar solo consultas de lectura (el filtro de la
  tarea 9) y esta sesión no lo sustituye.
- Cerrar una sesión con un llamado en curso, sin cancelarlo antes, termina el llamado, pero el
  servidor sigue con la consulta hasta que acaba o se le cumple el plazo (que la consulta no se
  puede quitar desde otro pendiente, ADR 0059).
- El certificado de un servidor con una autoridad propia solo se acepta si la instalación la
  tiene (`NODE_EXTRA_CA_CERTS`); no hay un campo para subirla. Va como pendiente.
- Los arreglos y los tipos compuestos llegan como texto de Postgres, que la persona debe
  interpretar o convertir en la consulta (`to_json`).
- `rowCount` del catálogo es el que el servidor estima en sus estadísticas, y falta mientras la
  tabla no se haya analizado.

## Para las tareas que siguen

- **Tarea 6.** Anota el conector con `createPostgresConnector()` en un solo lugar de la app. El
  formulario sale del manifiesto: `advanced` pliega `sslMode`, el selector tiene tres opciones.
- **Tarea 7 (catálogo).** `introspect` entrega el catálogo entero hasta `maxResources`: para una
  fuente con mil tablas la foto del catálogo va por ahí; pedir solo una parte sigue sin
  existir en el contrato.
- **Tarea 9 (motor).** `rowLimit: "limit"`: el motor puede agregar `LIMIT`; este conector igual
  deja de leer al llegar al límite. Una consulta con `LIMIT` propio es cosa del motor.
- **Tareas 15, 17 y 18.** Este paquete y su arnés son el ejemplo de cómo se escribe un conector
  que pasa la suite contra un servicio real.

## Cómo se prueba

- `conformance.test.ts` corre la suite entera contra Postgres: 21 comprobaciones pasan y se
  salta la de los trabajos, que el conector no declara.
- `postgres.test.ts` (35 pruebas, 22 antes de la revisión): escrituras rechazadas con una
  credencial que puede escribir, también `select … for update` y `set transaction read write`; cortar una consulta
  que corre en el servidor (`pg_sleep`) y que la sesión siga sirviendo, sin trabajo que quede;
  el plazo en el servidor; un llamado que parte cancelado; una sesión que atiende un llamado a
  la vez; cerrar con un resultado abierto; `maxRows`; un resultado sin filas con sus columnas;
  los tipos sin tipo común y los que no se pueden representar; el catálogo (con y sin permiso);
  la estimación; cada paso de la prueba de conexión, una base que no existe, cifrar y
  verificar contra un nombre que el certificado no tiene, y un destino que la puerta a la red
  no deja pasar; y que una contraseña equivocada no aparece en el diagnóstico.
- `errors.test.ts` y `values.test.ts` (39): cada código del servidor y cada error de red, y la
  conversión de cada tipo.
- Se corrió contra un Postgres 16 local y contra un contenedor `postgres:16`.

## Cambios de la revisión

Revisión en frío del 2026-11-18, en un PR sobre la rama de la tarea. La condición se cumple: la
suite pasa contra un contenedor `postgres:16`, 21 de 22. La que falta es `async_jobs` y se salta
con su razón escrita en el informe ("the connector does not declare async_jobs"): no es un
hueco, el conector no declara esa capacidad y la sesión no trae sus métodos (`session_methods`
lo comprueba). El revisor automático no revisó este PR (estaba en borrador): no dejó hallazgos.

La revisión probó el conector con lo que la suite no manda. Lo que encontró quedó cerrado, y
cada prueba nueva falla con el código de antes.

**Fallas graves**

- **Una consulta `COPY … TO STDOUT` tumbaba el proceso entero.** El servidor contesta con una
  copia y el cursor de la librería no tiene con qué recibirla: el error saltaba fuera de todo
  llamado. Cualquiera que pudiera escribir una consulta botaba la app. Ahora la sesión la
  rechaza como error de clase `syntax`. Una copia ya empezada solo se corta soltando la
  conexión, así que esa sesión queda perdida y se abre otra.
- **Cerrar tarde un resultado que falló colgaba cinco segundos y perdía la sesión.** Si una
  consulta fallaba a medio camino (una división por cero en el segundo lote) y quien leía
  hacía cualquier otra cosa antes de cerrar, el cierre esperaba una respuesta del servidor que
  ya había pasado. Lo mismo, con los mismos cinco segundos, al cerrar la sesión con un llamado
  en curso, cuando el servidor cortaba la conexión y cuando no se lograba cortar una consulta
  cancelada. Ahora un cursor que falló no se vuelve a cerrar en el servidor, y con la conexión
  perdida no se espera nada.

**Otras fallas**

- **Un corte que no cortaba se daba por bueno.** El servidor contesta "no" cuando el proceso
  no existe o no es suyo, y esa respuesta no se miraba: el llamado cancelado seguía esperando
  a que la consulta terminara sola. Ahora ese "no" cuenta como no haber cortado, y el plazo de
  cinco segundos cubre el pedido entero, no solo la conexión.
- **Un plazo muy largo rompía todas las consultas.** Con `timeoutMs` sobre 2.147.483.647 (o
  sin tope) el servidor rechazaba la transacción y cada consulta salía como mal escrita. Ahora
  se recorta al tope del servidor.
- **El permiso dado columna por columna no contaba.** Con una cuenta que solo puede leer
  algunas columnas, la prueba de conexión decía que no podía leer nada y el catálogo no listaba
  la tabla. Ahora cuenta, y el catálogo lista solo las columnas que se pueden leer.
- **Cancelar la prueba de conexión.** Cancelada a medio conectar salía como un paso que falló,
  y después de conectar no miraba la señal: si el servidor dejaba de contestar, la conexión
  quedaba abierta. Ahora sale con el motivo de quien canceló y suelta la conexión.
- **El paso que falla.** Un servidor que contesta y no deja entrar (sin permiso sobre la base,
  tope de conexiones) salía como falla de `connect`. Ahora es `authenticate`: se llegó hasta
  el servidor, que es lo que quien administra necesita saber.
- **El certificado y la dirección escrita.** Si la persona escribió una dirección numérica, el
  certificado se comprobaba contra la dirección a la que se conectó. Hoy son la misma; con un
  transporte de por medio (ADR 0022) no lo serían. Ahora se comprueba siempre contra lo escrito.

**Lo que no tenía prueba.** El cifrado no se probaba nunca con un servidor que cifrara: el de
las pruebas no cifra, y el valor por defecto del formulario es cifrar y verificar.
`postgres.tls.test.ts` (8 pruebas) le pone delante un servidor de mentira que negocia el
cifrado: verifica contra el nombre escrito, rechaza otro nombre y una autoridad desconocida,
acepta sin verificar cuando se pide, y corta una consulta por una conexión también cifrada.

**Propuestas de la revisión** (no estaban pedidas, van por defecto):

- El permiso por columnas cuenta como poder leer, y el catálogo lista solo esas columnas.
- Un rechazo del servidor al entrar se informa en el paso `authenticate`.
- Una copia se rechaza soltando la conexión, en vez de dejarla terminar y botar lo recibido.
- La regla 5 de `check-deps` no vale para los archivos de prueba (`*.test.*`) de un conector:
  una prueba necesita levantar servidores de mentira en la propia máquina. Las ayudas de
  prueba (`testing/`) siguen bajo la regla.

**Lo que se revisó y quedó igual**: el destino va en campos legibles y solo la contraseña es
secreta (ADR 0024); la sesión pide su destino una vez a la puerta y corta por esa misma
dirección, así que el corte no puede caer en otro servidor (ADR 0025); la librería no resuelve
nombres ni descubre servidores por su cuenta, porque recibe una dirección numérica; las tres
capas de solo lectura (ninguna sentencia suelta logra escribir ni cambiar el modo); los valores
viajan como parámetros; los mensajes fijos no repiten nada de lo enviado.

**Abierto, además de lo anotado arriba**

- **Un intermediario de conexiones delante del servidor.** Si no acepta las opciones de
  arranque, la conexión falla. Y el corte por otra conexión no llega al proceso de la consulta:
  el llamado termina, pero la sesión se pierde y el servidor sigue hasta el plazo. Cortar con
  el pedido propio del protocolo lo resolvería; ese pedido viaja sin cifrar.
- **Un parámetro sin lugar que le dé tipo se toma como texto**: `$1 < $2` con 10 y 9 compara
  textos. Darle tipo a cada parámetro rompe comparaciones legítimas (un texto contra una
  columna `uuid`), así que queda para el motor (tarea 9): escribir la conversión en la consulta
  cuando el parámetro no se compara con una columna.
- Lo que no cabe en el tipo común llega como nulo, sin aviso: fechas antes de Cristo o
  después del año 9999, `24:00:00`, infinitos y `NaN` también en `numeric`.

## Cambios de otro pendiente (2026-11-19)

Una consulta podía quitarse el plazo con `set_config('statement_timeout', '0', true)` y seguir
leyendo por lotes sin él, también después de cancelada si el corte no entraba. Además, `estimate`
aceptaba varias sentencias y con eso se salía del solo lectura. Todo está en el
[ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md). En corto:

- el resultado se lee con un cursor de la base (`declare … cursor for`, `fetch`), con los plazos
  fijados antes de cada lote y el de la transacción ociosa también al final de cada lote;
- desde la versión 17, `transaction_timeout` queda en 0 antes de cada lote y al terminarlo; el
  que puso quien administra la fuente se lee al abrir y la sesión lo cuenta en su plazo;
- cada pedido de lote lleva una copia de la consulta como comentario de línea, limpia de saltos,
  para que quien administra la fuente la siga viendo en `pg_stat_activity`. Desde la revisión va
  al final del `fetch`, dentro de una sentencia preparada: el texto de quien escribe la consulta
  nunca viaja en un pedido que acepte varias sentencias;
- lo que no cabe en un cursor corre una vez, para que el servidor diga su error, y nunca entrega
  filas: `show`, `explain` o `set` ya no corren como consulta;
- `estimate` y el catálogo mandan siempre una sola sentencia, y `estimate` tiene plazo;
- sin tiempo, el plazo queda en el mínimo: un llamado nunca corre sin plazo.
