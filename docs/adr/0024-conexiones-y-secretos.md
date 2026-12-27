# 0024. Conexiones y sus secretos

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en otra sesión el mismo día
(ver "Cambios de la revisión", al final). Tarea 3 de F1. Lo marcado como propuesta no estaba
pedido.

Lo pedido: las tablas de conexión y de secreto, con cifrado y redacción de secretos. Queda
terminada cuando pasa la prueba del secreto filtrado y ninguna ruta devuelve un secreto. Además,
por el ADR 0022: quitar de errores y registros los secretos de la conexión por su valor, antes
de que salgan a cualquier parte, y que eso cubra también una contraseña escrita como
`clave=valor` en el mensaje de la fuente.

## Decisión

**Dos tablas** (migración 0009):

| Tabla               | Qué guarda                                                                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection`        | Nombre (único en el espacio sin importar mayúsculas), conector, versión de lo guardado (`settings_version`), los datos legibles (`config`), la última prueba y quién la creó.                      |
| `connection_secret` | Un secreto por campo, sellado con la caja de los secretos guardados (ADR 0014). La base solo acepta la forma `mxs1.<llave>.<número>.<datos>`, y `key_id` tiene que ser la llave que dice el sello. |

- El secreto apunta a su conexión junto con su espacio: no puede quedar colgando de una conexión
  de otro espacio. Se va con la conexión y con el espacio.
- Cada secreto se sella con el contexto `workspace/<espacio>/connection/<conexión>/<campo>`
  (`connectionSecretContext`): copiado a otro campo, otra conexión u otro espacio, no abre.
- Los datos legibles y los secretos se separan con `splitSecrets`, según lo que el manifiesto
  marca como secreto. Lo guardado se lee con `readStoredConfig`, que lo convierte a la versión
  de hoy del conector.

**Quitar los secretos por su valor** (`@mixto/connectors`, `redaction.ts`). `secretRedactor`
busca el valor de cada secreto de la conexión y sus formas de siempre: tal cual, escrito para
una dirección (`%40`) o para un formulario (`+`), dentro de un texto JSON (`\"`), con las
comillas simples dobladas como en SQL y, si tiene varias líneas (una llave), cada línea de 16
caracteres o más. Lo cambia por `[redacted]` en textos, objetos, listas y errores, a cualquier
profundidad, causas incluidas. Una contraseña escrita como `password=...` o `pwd=...` queda
cubierta porque se busca el valor, no el nombre. La revisión sumó más formas; la lista completa
está en "Cambios de la revisión".

**El conector se llama siempre envuelto** (`guardConnector`). Cada llamado toma los secretos de
los datos que recibe y los quita de:

- el diagnóstico de la prueba (mensaje fijo y mensaje de la fuente de cada paso, versión);
- todo lo que el conector escribe en el registro;
- todo error que lanza `test`, `open`, un método de la sesión o un resultado (también lo que
  informa con `stats`), rearmado con su misma clase: un `SourceError` sigue siendo de su clase
  y un error de la app conserva su código;
- y rechaza un comprobante de trabajo (`start`) que traiga un secreto, porque se guarda legible.

Las filas, las columnas y el catálogo no se tocan: son datos de la fuente.

**Lo único que abre los secretos es `apps/web/src/server/connection-vault.ts`.** El servicio
de conexiones (`connections.ts`) lo usa y no devuelve nada que los traiga: de un secreto dice
solo que está guardado (`storedSecrets`). Una prueba que lee el código
(`connection-boundary.test.ts`) exige que solo ese módulo toque la tabla de secretos, que lo
importen solo los módulos del servidor de una lista (hoy, el servicio) y que el servicio no
vuelva a exportar lo que abre. Así **ninguna ruta devuelve un secreto, porque ninguna llega a
tenerlo**: las rutas de la tarea 6 usan el servicio, y lo que el servicio devuelve lo cubre la
prueba del secreto filtrado.

**El servicio** (`connections.ts`): listar, ver, crear, cambiar, borrar, probar una guardada y
probar sin guardar. Todo pide `connection.manage`. Cada cambio deja su fila de auditoría en la
misma transacción (`connection.created`, `connection.updated`, `connection.deleted`), con los
datos legibles y los nombres de los campos cifrados, nunca sus valores.

## Propuestas (no estaban pedidas)

- **Al cambiar una conexión, un secreto que no se escribe se conserva.** Así la pantalla no
  necesita tenerlo ni para mostrarlo ni para guardarlo de nuevo. Un secreto optativo se borra
  pidiéndolo (`clearSecrets`); uno obligatorio no se puede borrar. La revisión le puso un
  límite: solo mientras los datos legibles no cambien (ver "Cambios de la revisión").
- **Probar sin guardar** (`testConnectionDraft`), también sobre una conexión guardada: sus
  secretos completan lo que no se escribió, con el mismo límite. No anota nada. La prueba de
  una conexión guardada anota cuándo y si pasó.
- **Ver una conexión la convierte a la versión de hoy.** Para eso abre sus secretos (la
  conversión los recibe) y devuelve solo los datos legibles, pasados además por el ocultador
  por si una conversión dejó un secreto en un campo legible. Si no se puede leer entera, la
  muestra igual con el motivo (`problem`): conector no instalado, un secreto que no abre (se
  arregla escribiéndolo de nuevo), versión más nueva, campos que no calzan, conversión rota.
- **Cambiar una conexión la vuelve a sellar entera** con la versión de hoy: si una conversión
  renombró un campo secreto, el sello nuevo lleva el nombre nuevo.
- **Borrar es borrar**, con los secretos en cascada, sin papelera. Cuando haya datasets que
  usen una conexión (tarea 12), esa tabla impedirá borrar una conexión en uso.
- **Listar y ver piden `connection.manage`**, igual que cambiar. Quien edita consultas
  necesitará elegir una conexión (tareas 12 y 13): esa tarea suma una lista corta, sin datos.
- **Nuevo sellado al rotar la llave** (`resealConnectionSecrets`, `@mixto/platform`). Cada
  llamada al punto de entrada de tareas, si la llave de la instalación es la correcta, vuelve a
  sellar con la de hoy hasta 200 secretos sellados con una llave anterior que la caja todavía
  sabe abrir. Para eso la caja dice qué llaves conoce (`SecretBox.keyIds`, nuevo en `core`). No
  pisa un secreto que alguien cambió mientras tanto. Lo sellado con una llave que ya no está no
  se toca y se cuenta (`remaining`); lo que no abre se cuenta como fallido y se avisa en el
  registro.
- **La prueba de conexión se corta a los 30 segundos** (`CONNECTION_TEST_TIMEOUT_MS`), mire o
  no el conector la señal.
- **Un conector de mentira que filtra a propósito** (`createLeakyConnector` en
  `@mixto/connectors/testing`) y `leaksIn`, que busca un secreto en todo el texto de un valor.
  Los usa la prueba del secreto filtrado, y le sirven a cualquier tarea que abra una conexión.
- **Los nombres de los campos cifrados se anotan como `encrypted` y `encryptedChanged`**: el
  registro oculta toda clave cuyo nombre sugiere un secreto (`secrets` saldría como
  `[redacted]`).

## Lo que cuesta

- Rearmar cada error del conector pierde las propiedades que no son del contrato (por ejemplo,
  los campos propios de un error del controlador). Se conservan nombre, mensaje, traza, causa y
  código.
- Un secreto muy corto (una o dos letras) tapa ese texto en todo mensaje de esa conexión. Se
  prefiere eso a dejarlo pasar.
- Una parte suelta de un secreto de una línea no se busca: solo el valor entero y sus formas
  (y lo que la revisión sumó: su resto tras el registro y su principio cortado por el tope).
- Ver una conexión abre sus secretos en el servidor, aunque no los devuelva.
- Un secreto alterado con una llave que la caja conoce se vuelve a intentar en cada llamada.
  Con más de 200 así, el lote se llenaría de ellos; hoy no hay cómo alterar uno sin acceso a la
  base.

## Para las tareas que siguen

- **Tarea 6 (rutas y pantallas).** Usa solo `connections.ts`. Un error de validación trae
  `details.problems` con el campo y el problema, nunca el valor. El campo secreto se muestra
  vacío con la marca de guardado (`storedSecrets`); dejarlo vacío conserva el guardado
  mientras no cambie ningún dato legible. Si cambia alguno, guardar o probar falla con
  `secrets_required` y en `problems` vienen los secretos guardados que hay que escribir de
  nuevo (o borrar con `clearSecrets`): la pantalla los pide ahí. Con `problem` distinto de
  nulo pasa lo mismo con todos, y con `newer_version` solo se puede cambiar el nombre. El
  diagnóstico de la prueba trae el mensaje de la fuente: es para quien administra la
  conexión, que es quien puede probarla. Una prueba que pasa su plazo falla con un error de la
  fuente de clase `timeout`.
- **Tareas 7 y 9 (catálogo y motor).** Abren una sesión con `openConnectionSession` del
  módulo de los secretos, que entrega el conector y la sesión envueltos. Cada una se suma a la
  lista de `connection-boundary.test.ts` y repite la prueba del secreto filtrado con
  `createLeakyConnector` para lo suyo. Quien envuelva un conector por su cuenta le pasa a
  `guardConnector` los secretos guardados que abrió (`OpenedConfig.secrets`).
- **Conectores (5, 15, 17, 18).** El destino de la conexión (servidor, puerto, dirección) va
  en campos legibles, no en uno secreto: la regla que pide escribir de nuevo los secretos mira
  los legibles. Un conector que consigue otro secreto con la credencial (una ficha de acceso)
  no debe escribirlo en errores ni en el registro: la envoltura no lo conoce.
- **Tarea 4 (destinos de red).** El servicio recibe la red (`ConnectorNetwork`) como
  dependencia; la tarea 4 entrega la de verdad.
- **Tarea 12 (datasets).** Su tabla apunta a `connection` con borrado restringido.

## Cómo se prueba

- `connections.test.ts` (26 pruebas tras la revisión): guardar, validar, nombre único,
  permisos, otro espacio, lista, cambiar con y sin contraseña, borrar un secreto, probar con y
  sin guardar, borrar, lo guardado con la versión 1, un secreto que no abre y un conector no
  instalado.
- **La prueba del secreto filtrado**: el conector que filtra pasa por cada función del servicio
  y por una sesión abierta como lo hará el motor, con la credencial buena, rechazada y con el
  conector roto, con datos mal escritos y con un cambio de contraseña. Ningún secreto aparece
  en lo que devuelve, en lo que lanza, en la forma pública de esos errores, en el registro ni
  en la base (conexión, secretos y auditoría); los secretos guardados abren a lo esperado. Sin
  la envoltura, la misma prueba falla.
- `connection-boundary.test.ts`: la regla de que ninguna ruta llega a los secretos.
- `redaction.test.ts` (33 pruebas tras la revisión) en `packages/connectors`,
  `reseal.test.ts` (5) en `packages/platform`, y cinco pruebas de la base para las tablas
  nuevas.

## Cambios de la revisión

Revisión en frío del 2026-11-18, en otra sesión, con el modelo revisor del plan. La tarea
cumplía su condición con las formas que su propia prueba conocía. La revisión armó conectores
rotos nuevos y buscó el secreto de otra manera, y encontró caminos por donde salía. Todos
quedaron cerrados y con prueba.

**Secretos que salían**

- **Un secreto largo salía entero en un error.** El ocultador armaba una sola expresión regular
  con todas las formas. Con un secreto de unas decenas de miles de caracteres (un campo puede
  declarar hasta 100.000) la expresión no cabía, y el error de armarla trae escrita la
  expresión, o sea el secreto. Ahora se busca texto por texto, sin expresión regular.
- **Lo que el registro deja a medias.** Al crear un error de la fuente, `scrub` de `core` tapa
  la contraseña de una dirección antes de que el ocultador la vea. Con una contraseña con
  arroba y barra o espacio escrita tal cual (`fuente://usuario:P@ss/w0rd@servidor`), tapaba
  hasta la arroba y dejaba el resto, que ya no calzaba con el secreto entero. Lo mismo con un
  `&` en un parámetro (`?api_key=ab&cd`). Ahora se busca también ese resto, preguntándole a
  `scrub` qué deja.
- **Un mensaje cortado en medio del secreto.** El mensaje de la fuente se corta a los 4.000
  caracteres; si el corte caía dentro de un secreto, quedaba su principio. Ahora se tapa.
- **Signos escritos con `%` a medias.** Solo se buscaba la forma de `encodeURIComponent`. Una
  dirección armada de otro modo escribe con `%` unos signos y deja otros, o usa minúsculas.
  Ahora lo escrito con `%` se lee y se busca, en cualquier mezcla. (La revisión del ADR 0039
  sumó: una llave de varias líneas escrita así se tapa entera, también su línea corta.)
- **Sin los espacios de los extremos**, como queda un secreto pegado con un espacio de más
  cuando el conector lo recorta.
- **Campos fuera del contrato.** Lo que un conector sumaba al informe de la prueba o a un paso
  pasaba sin revisar. Ahora el informe se copia entero por el ocultador.
- **`stats` de un resultado** lanzaba su error sin limpiar (lo marcó también el revisor
  automático).
- **Un secreto guardado que una conversión pasó a un campo legible** (lo marcó el revisor
  automático): el manifiesto de hoy ya no lo marca y la envoltura no lo buscaba. Ahora quien
  abre lo guardado le pasa a `guardConnector` los secretos que abrió.
- Además: citado con barras invertidas, y la llave ya leída de un secreto que es un documento
  JSON (el archivo de una cuenta de servicio).

**La prueba miraba con el mismo ocultador que probaba.** `leaksIn` usaba `secretRedactor` para
decidir si algo se había filtrado: lo que al ocultador se le escapaba, a la prueba también.
Ahora busca además, por su cuenta, cualquier trozo corrido de 8 caracteres del secreto. El
conector que filtra a propósito suma las formas nuevas. Con el ocultador de antes, la prueba
del secreto filtrado ahora falla.

**El servicio**

- **Propuesta de la revisión: un secreto guardado se vuelve a usar solo si los datos legibles
  no cambian.** Antes, quien administra conexiones podía cambiar el servidor de una conexión
  ajena, sin escribir la contraseña, y probarla: la contraseña guardada iba al servidor que
  eligiera. Con "probar sin guardar" ni siquiera quedaba anotado. La app nunca muestra un
  secreto guardado; esto lo entregaba por otro camino. Ahora, si cambia algún dato legible,
  cada secreto guardado se escribe de nuevo o se borra pidiéndolo; si no, falla con
  `secrets_required`. Cambiar el nombre, cambiar un secreto dejando los demás, o guardar los
  mismos datos sigue sin pedir nada. Cuesta comodidad: cambiar el puerto pide la contraseña.
- **Un dato legible igual a un secreto se mostraba como `[redacted]`** (un usuario igual a su
  contraseña), y borrar un secreto optativo guardaba esa marca como dato. Ahora lo que ya
  estaba guardado legible se muestra tal cual, y solo lo que arma una conversión pasa por el
  ocultador.
- **Lo guardado con una versión más nueva del conector se guardaba encima** al cambiar la
  conexión, contra el ADR 0022. Ahora se rechaza (`newer_version`); el nombre sí se cambia.
- **Si lo guardado no se lee entero, nada guardado se usa ni se pierde solo.** Antes, un
  secreto optativo que no abría se borraba al guardar cualquier cambio. Ahora cada secreto
  guardado se escribe de nuevo o se pide borrarlo.
- **El plazo de la prueba se cumple** aunque el conector no mire la señal, y **probar no cambia
  la hora del último cambio** de la conexión.

**Queda abierto**

- Formas que no se buscan: el secreto en base64 (la cabecera de una entrada básica), con
  entidades de HTML, con `\u00f1` en un JSON, escrito dos veces para una dirección, o como
  bytes.
- Un secreto que el conector consigue con la credencial (una ficha de acceso) no lo conoce la
  envoltura. Para dárselo haría falta un cambio al contrato.
- La red de la tarea 4 recibe direcciones que pueden traer un secreto: no debe escribirlas
  enteras en el registro por su cuenta. (Lo cumple la tarea 4: ver el ADR 0025.)
- Un conector cuyo destino sea un campo secreto queda fuera de la regla de los datos legibles.
- La suite de conformidad no comprueba que una conversión no deje un secreto en un campo
  legible.
- Sigue en pie lo anotado en "Lo que cuesta" sobre el nuevo sellado: un lote lleno de secretos
  alterados.
