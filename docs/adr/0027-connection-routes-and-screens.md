# 0027. Rutas y pantallas de conexiones

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en otra sesión el mismo día
(ver "Cambios de la revisión", al final). Tarea 6 de F1. Lo marcado como propuesta no estaba
pedido.

Lo pedido: rutas y pantallas para crear, probar, editar y eliminar una conexión, con el
formulario generado desde el manifiesto del conector y la prueba por pasos. Queda terminada
cuando se crea, prueba, edita y elimina una conexión sin código de interfaz propio de ningún
conector. Debe manejar `secrets_required`, `newer_version` y `timeout` (ADR 0024).

## Decisión

**El único lugar de la app que nombra un conector** es `server/connectors.ts` (`INSTALLED`).
Sumar uno es una línea ahí y su paquete en `apps/web/package.json`. De ahí salen el registro, y
las dependencias del servicio de conexiones (`getConnectionDeps`: base, caja de secretos,
registro, puerta a la red y registro de eventos). Ni las rutas ni las pantallas dicen un nombre
de conector; una prueba arma el formulario de cada conector instalado sin conocerlo.

**Rutas** (`/api/w/[slug]/...`), delgadas sobre `server/connections.ts`; ninguna decide
permisos por su cuenta, el servicio vuelve a leer a la persona y pregunta con `can`:

| Ruta                                | Qué hace                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `GET connectors`                    | Los manifiestos instalados. Pide `connection.manage`.                    |
| `GET/POST connections`              | Lista (sin secretos: solo cuáles están guardados) y crea.                |
| `GET/PATCH/DELETE connections/[id]` | Detalle, cambio (nombre, datos, `clearSecrets`) y borrado.               |
| `POST connections/test`             | Prueba datos sin guardar; con `connectionId`, mezclados con lo guardado. |
| `POST connections/[id]/test`        | Prueba la guardada y anota cuándo y cómo salió.                          |

Las rutas usan lo común de `server/api.ts`, el mismo juego que las de datasets (`handleApi`,
`readBody`, `respond`): quién pide y a qué espacio (sin sesión, 401; quien no es miembro, 404
como en las pantallas), el cuerpo en JSON con el tope de 1 MB y validado, y el error con su
forma pública (`toPublicError`). Lo que no es un error de la app se anota y se responde sin
detalle. Toda respuesta pasa por un esquema de salida (`lib/connection-api.ts`): lo que el
servicio traiga de más no sale. Toda respuesta lleva `cache-control: no-store`. El cuidado de
peticiones que vienen de otro sitio ya lo hace `proxy.ts`.

**Eliminar una conexión que usan datasets** responde 409 `conflict` con el motivo `in_use` y
cuántos la usan (o `null` si no se alcanzó a contar). La pantalla lo dice en llano, con el
número, y la conexión queda como estaba.

**Pantallas** (`/w/[slug]/connections`, `.../new`, `.../[id]`): lista, nueva y detalle con
edición. La sección sale en la navegación solo para quien puede `connection.manage`; para
preguntarlo, `allowed` del contexto del espacio acepta también ese permiso (que es sobre
objetos, no sobre el espacio) y `NavSection.anyOf` lo admite. Quien no puede ve el mismo
estado "sin permiso" que las demás pantallas. Con un solo conector instalado, "nueva" muestra
su formulario directo; con varios, una galería.

**Del manifiesto al formulario** hay dos piezas sin pantalla, ambas con prueba:

- `server/connector-form.ts` pasa el manifiesto a una definición ya en el idioma de la persona
  (`localize`), con datos simples que viajan al navegador. El navegador no se lleva el contrato
  del conector: solo recibe esa definición.
- `lib/connector-form.ts` es la lógica del formulario: qué campos se ven (`visibleWhen`), cuáles
  van plegados (`advanced`), los valores de partida, lo que se envía (un texto vacío es
  ausente, un entero va como número, lo oculto no va) y cómo se entienden las respuestas de
  error de la API.

Cada clase de campo tiene su control: texto (una línea o varias), secreto (con la contraseña
tapada), entero, sí o no y lista cerrada. Los textos del conector salen de su declaración; los
de la pantalla, de las claves de idioma (es, en).

**Los secretos.** Ninguna ruta devuelve uno, así que un secreto guardado parte siempre vacío y
la pantalla dice que hay un valor guardado y que se deja vacío para conservarlo. Si la persona
cambia un dato legible, el servidor no reutiliza ningún secreto guardado (ADR 0024): la
pantalla lo calcula igual (`secretsToRewrite`), marca esos campos con una ayuda que lo explica
y no deja enviar si falta alguno. Un secreto optativo guardado se puede quitar con una casilla
(`clearSecrets`). Si el servidor responde `secrets_required`, la pantalla marca los campos que
nombra. Lo escrito se borra de la pantalla tras guardar.

**`newer_version`.** Si lo guardado lo escribió una versión más nueva del conector, la
pantalla lo avisa, muestra solo el nombre y manda solo el nombre (el servidor tampoco deja
más). Otros problemas de lo guardado (secretos que no abren, datos que ya no calzan) se avisan
y se corrigen escribiendo los datos de nuevo.

**`timeout` y las demás clases de error.** Una prueba tiene un plazo en el servidor. Si vence,
la ruta responde 424 con la clase `timeout`, y la pantalla dice que se cortó por tardar más de
lo permitido. Cada una de las siete clases tiene su texto. Si la persona se va de la pantalla,
la petición se cancela y llega al conector como cancelación.

**La prueba por pasos** muestra cada paso (encontrar el servidor, abrir la conexión, presentar
la credencial, comprobar que puede leer, averiguar si puede escribir) como listo, falló u
omitido; en el que falló, la clase en lenguaje llano y, plegado, el mensaje original de la
fuente (la pantalla es de quien administra la conexión). Muestra la versión de la fuente, y
advierte con claridad cuando la credencial puede escribir: es la única garantía de solo
lectura. Hay dos pruebas: la de los datos escritos (sin guardar nada) y la de la guardada (que
anota el resultado). Lo que llega por la red no se da por bueno: si no tiene la forma de un
diagnóstico, se muestra un error genérico.

**Las pantallas usan la API.** Crear, cambiar, probar y eliminar salen del navegador por las
mismas rutas que usaría el agente. La lista y el detalle se leen en el servidor llamando a las
mismas funciones del servicio que las rutas (una vuelta menos y misma regla de permisos).

## Propuestas (no estaban pedidas)

- **Una sección "Conexiones" en la navegación**, no una pestaña de Ajustes: es de uso
  frecuente y el plan la nombra como pantalla propia.
- **Probar datos sin guardar** (`POST connections/test`): quien crea una conexión ve si
  funciona antes de crearla. No anota nada.
- **La casilla para quitar un secreto optativo** y el cálculo en la pantalla de qué secretos
  hay que escribir de nuevo (el servidor ya lo exige; así no se gasta una vuelta).
- **El icono del conector**, si lo declara, se muestra como imagen de un `data:` URI y nunca
  dentro de la página.
- **Una rama aparte y apilada sobre la de la tarea 5**: la tarea 6 necesita el conector de
  Postgres para sus recorridos. El PR sale contra la rama de la tarea 5; cuando ésta entre a
  `main`, se cambia la base.
- **Recorridos con una cuenta que solo lee**, creada y borrada por el propio recorrido, para
  comprobar a la vez que "no puede escribir" y que la clave nunca aparece en una respuesta.

## Lo que cuesta

- Un secreto en varias líneas se escribe en un cuadro de texto que no lo tapa. (Reemplazado por
  el ADR 0039: ahora queda oculto.)
- La pantalla calcula qué secretos se vuelven a pedir con su propia regla, igual a la del
  servidor; si algún día difieren, el servidor manda y la pantalla marca lo que él nombre.
- La lista no pagina: hasta que haya espacios con cientos de conexiones no hace falta.
- No hay todavía una pantalla del catálogo de la conexión (tarea 7) ni una acción de duplicar.
- Un recorrido ya existente (cambiar el tema) falló una vez en la corrida completa y pasó
  solo; no toca estas pantallas y queda anotado como intermitente.

## Para las tareas que siguen

- **Tarea 7 (catálogo).** El detalle de la conexión es donde cuelga: sumar ahí la lista de
  tablas con su propia ruta `GET connections/[id]/catalog`.
- **Conectores nuevos (15, 17, 18).** Una línea en `INSTALLED` y su paquete en
  `apps/web/package.json`; nada más cambia. Si un conector pide un tipo de campo que no existe,
  se suma a `lib/connector-form.ts` y a `components/connections/connection-form.tsx` una vez para
  todos.
- **Agente.** Las rutas están listas para usarse desde él con los mismos permisos.

## Cómo se prueba

- `connector-form.test.ts` (lib, 19) y `connector-form.test.ts` (server, 5): campos visibles y
  avanzados, valores de partida, lo que se envía, qué secretos se reescriben, cada forma de
  error de la API (incluidos `secrets_required`, `newer_version` y el plazo), los pasos de un
  diagnóstico y que una respuesta mal formada no se da por buena; el manifiesto en cada idioma
  y que cada conector instalado arma su formulario.
- `nav.test.ts` (ampliado) y `ui-rules.test.ts`: la sección solo para quien administra
  conexiones; nada de texto ni colores escritos a mano en las pantallas nuevas; los dos idiomas
  con las mismas claves.
- `e2e/conexiones.spec.ts` (5 recorridos, contra el Postgres de los recorridos): crear, probar,
  editar (con el secreto que hay que reescribir) y eliminar sin que la clave vuelva en ninguna
  respuesta; una cuenta que puede escribir se advierte; una prueba que falla dice el paso y por
  qué; quien solo lee no ve la sección ni usa la API (403, y sin sesión 401); `secrets_required`
  y `newer_version` por la API y por la pantalla.

## Cambios de la revisión

Revisión en frío del 2026-11-18, en otra sesión, con el modelo revisor del plan. La tarea
cumplía su condición con el conector de Postgres, que es el único instalado y tiene un
formulario simple: sin condiciones, sin secretos optativos y sin campos de sí o no. La revisión
instaló por un rato un conector inventado con todas las clases de campo y condiciones en
cadena, y usó la app en el orden en que la usa una persona (primero la pantalla, después la
API). Lo que apareció quedó cerrado y con prueba. El revisor automático no dejó hallazgos: no
revisa un PR en borrador.

**Un error cruzaba de las pantallas a la API y salía como falla interna.** Next arma por
separado las pantallas y las rutas de la API, y cada parte trae su propia copia de `core` y de
`connectors`. El registro de conectores y la puerta a la red viven en el proceso y los usan las
dos. Si la primera en crearlos era una pantalla (lo normal: se abre la pantalla y después se
prueba), un error lanzado por ellos llegaba a la ruta como un objeto de "otra" clase:
`instanceof` decía que no era un error de la app. Dos efectos comprobados:

- Pedir un conector que no está instalado respondía 500 en vez de 404, y quedaba anotado como
  una falla nuestra.
- Un destino que la puerta a la red no permite, o un servidor cuyo nombre no existe, perdía el
  diagnóstico por pasos: la prueba respondía un error suelto en vez de "falló el paso de
  encontrar el servidor", según qué parte hubiera creado la puerta.

Decisión (propuesta de la revisión): **un error de la app se reconoce por una marca y no por la
identidad de su clase.** `AppError` y `SourceError` llevan una marca hecha con `Symbol.for`, que
es la misma para toda copia del módulo, y tanto `isAppError` como `instanceof` miran esa marca.
Nada cambia para quien escribe un conector: `instanceof SourceError` sigue funcionando, ahora
también entre copias. Vale para todo lo que venga (catálogo, motor, datasets), que también va a
compartir objetos entre pantallas y rutas. Los demás objetos que viven en el proceso (base,
caché, archivos, correo) no lanzan errores propios que alguien distinga por su clase.

**El formulario genérico**

- **Condiciones en cadena.** Un campo que depende de otro que a su vez quedó oculto seguía a la
  vista y, si era obligatorio, no dejaba probar ni crear. La pantalla miraba cada condición
  contra lo escrito; el servidor la mira contra los campos que sí aplican. Ahora la pantalla
  recorre los campos igual que el servidor (`visibleFields`).
- **Después de guardar, el formulario seguía comparando con lo que había al abrir la pantalla.**
  Tras cambiar un dato legible y guardar, cualquier guardado siguiente (cambiar solo el nombre)
  volvía a pedir los secretos y no dejaba enviar. Ahora lo recién guardado, tal como lo responde
  la API, pasa a ser el punto de partida.
- **Vaciar un campo con valor por defecto contaba como un cambio** y pedía los secretos, aunque
  el servidor guarda el valor por defecto y no pide nada. La pantalla ahora compara los datos
  como los guardaría el servidor (`legibleConfig`).
- **Quitar un secreto optativo y probar.** La prueba sin guardar ignoraba la casilla: usaba el
  secreto que la persona pidió quitar o, si además cambiaba un dato, lo exigía en un campo que
  la pantalla tiene apagado. `POST connections/test` acepta ahora `clearSecrets` (propuesta de
  la revisión), con la misma regla que al guardar: solo un secreto optativo. No borra nada.
- **Lo guardado que no se puede leer.** La pantalla pide de entrada cada secreto guardado (el
  servidor ya lo exigía), dice cuál es el problema y no ofrece probar la conexión guardada, que
  no puede funcionar.
- Menores: una lista con valor por defecto ya no ofrece "sin elegir"; el largo del nombre es el
  que exige el servidor; un diagnóstico con un estado desconocido no se da por bueno; se fueron
  tres textos que nadie usaba.

Una prueba compara pantalla y servidor en 384 combinaciones de valores de un conector inventado
con condiciones en cadena: en todas aplican los mismos campos y quedan los mismos datos
legibles. Con eso, "la pantalla calcula con su propia regla" deja de ser un riesgo sin vigilar.

**Las rutas**

- **El tope del cuerpo no se cumplía con un cuerpo enviado por partes**: se leía entero y recién
  después se medía, y se medía en letras, no en bytes. Ahora se cuenta mientras llega y se corta
  al pasar el tope. Al juntar con la tarea 13, el tope y esa lectura son los de `server/api.ts`
  de `main` (1 MB: 256 KB no alcanza para un borrador de dataset).
- **Irse de la pantalla a media prueba quedaba anotado como un error nuestro.** Ahora se anota
  como un aviso menor (`api.cancelled`, respuesta 499). Esto se sumó a `handleApi`, que ahora
  usan también las rutas de datasets.

**Queda abierto**

- Nada limita cuántas pruebas de conexión corren a la vez. Cada una dura hasta 30 segundos y la
  puede lanzar quien administra conexiones.
- En un despliegue serverless, el plazo de la plataforma puede cortar la prueba antes de los 30
  segundos; la persona vería un error genérico y no el de plazo.
- El icono de un conector se dibuja con sus propios colores: uno oscuro casi no se ve con el
  tema oscuro. Conviene pedirle a los conectores un icono que use `currentColor` o darle un
  fondo.
- El aviso de confirmación al eliminar no mueve el foco del teclado.
- Los recorridos solo ejercitan el conector de Postgres. Las clases de campo que no usa
  (condiciones, sí o no, secreto optativo, varias líneas) las cubre la lógica con sus pruebas,
  no un navegador. Cuando entre un conector que las use, conviene un recorrido con él.
