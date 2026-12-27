# 0032. Contrato de acceso a datos: atributos de usuario, políticas de fila y clases de columna

Fecha: 2026-11-18. Estado: aprobado por el equipo el 18-nov-2026, después de la revisión en frío
(ver "Cambios de la revisión", al final). Propuesto por el constructor (contrato de una
sola vez). Tarea 25 de F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: atributos de usuario, política de fila y clase de columna mínima (normal, sensible,
oculta), aplicados en el motor de consultas. Queda terminada cuando una consulta de alguien sin
permiso sobre una fila o una columna no la devuelve por ningún camino (consulta por modelo, SQL
libre, caché, exportación), con una batería de dos personas y tres políticas, y cuando sin
política todo se comporta como hoy.

## Decisión

### Las tres piezas

- **Atributo de usuario.** Un dato con nombre del espacio (`region`, `sucursales`), de tipo
  `text` o `number`. Se le da valor a una persona o a un grupo: una lista de valores, o el
  comodín "todos". Lo que vale para una persona es lo suyo más lo de sus grupos.
- **Política de fila.** Sobre un dataset: "esta columna del resultado tiene que estar entre los
  valores de este atributo". Un dataset puede tener varias; la fila tiene que cumplirlas todas.
- **Clase de columna.** Cada columna del resultado de un dataset es normal, sensible u oculta.
  - Normal: la recibe quien puede leer el dataset.
  - Sensible: llega con su valor solo a quien tiene el permiso `sensitive_data.view`. A los
    demás les llega la columna vacía, marcada con `masked` para que nadie tome ese vacío por un
    dato.
  - Oculta: no llega a nadie que lea el dataset. Sirve para una columna que la consulta
    necesita (por ejemplo, la que mira una política de fila) y que nadie debe ver.

### Reglas que no cambian

1. **Cerrado por defecto.** Quien no tiene valor en un atributo que una política usa no recibe
   ninguna fila. Ver todo pide el comodín, dado a propósito. Una fila con la columna vacía no
   pasa ningún filtro.
2. **Sin política, como hoy.** Un dataset sin política y una conexión sin datasets con política
   se comportan exactamente como antes de este contrato, también en su huella.
3. **Una sola puerta.** La política la aplica el motor (`executeQuery` de `@mixto/query`), no
   cada superficie. Lo que el motor devuelve ya está filtrado: no existe un resultado
   intermedio con filas o valores de más.
4. **Sin excepciones por rol.** Quien administra el espacio también necesita el comodín para
   ver todas las filas.
5. **La política es del dataset, no de sus versiones.** Publicar otra versión o volver a una
   anterior no la quita.
6. **Si la política no calza con el resultado, no se entrega nada, a nadie.** Si falta una
   columna que la política nombra, o la columna de una política de fila tiene un tipo que no se
   compara con su atributo, la ejecución falla (`access_policy_not_applicable`). Una columna
   renombrada en una versión nueva no queda sin proteger en silencio.

### Cómo lo aplica el motor

`decideAccess(política, persona)` de `@mixto/core` devuelve la decisión: qué filas (todas,
ninguna, o las que cumplen unos filtros), qué columnas llegan vacías y cuáles no llegan. Sin
política devuelve `null`. `executeQuery` recibe esa decisión y pasa cada fila por la puerta
(`access.ts`) apenas la lee, antes de contar filas y tamaño. Por eso:

- Los límites cuentan lo que la persona recibe. Un resultado no sale "cortado" por filas que no
  ve, y el historial anota las filas que recibió.
- Quien no recibe ninguna fila no lee ninguna: se queda con las columnas.
- Con un filtro de filas, al conector no se le pone tope de filas (ese tope cuenta antes de
  filtrar). Siguen mandando el tiempo y los bytes leídos.

La comparación es del motor, no de la fuente: un texto se compara exacto (mayúsculas y espacios
cuentan); un número, por su valor (`12`, `12.0` y `012` son el mismo), contra columnas de tipo
entero o decimal. Los demás tipos no se comparan. Las columnas se buscan por su nombre exacto;
si el resultado trae dos con el mismo nombre, la regla vale para las dos.

No se toca el texto de la consulta ni se depende del dialecto, así que vale igual para
cualquier fuente, de hoy o futura.

### Los caminos

| Camino                                          | Qué pasa                                                                |
| ----------------------------------------------- | ----------------------------------------------------------------------- |
| Versión publicada de un dataset                 | Corre con la decisión de quien pide                                     |
| SQL libre: consulta suelta o borrador           | Solo corre para quien tiene acceso completo a la conexión               |
| Publicar, mover de conexión o borrar un dataset | Pide acceso completo a la conexión (a las dos, si se mueve)             |
| Elegir si un dataset se guarda, y refrescarlo   | Pide acceso completo a la conexión (F4 tarea 3, ADR 0269)               |
| Caché (tarea 10)                                | La decisión entra en la llave; se guarda solo lo ya filtrado. Ver abajo |
| Modelo, exportación, páginas, envíos, agente    | No existen todavía. Entran por `runQuery`; sus reglas están al final    |

**Acceso completo a una conexión.** El motor no puede filtrar un texto que no conoce: escribir
SQL contra una conexión es leer lo que su credencial deja leer. Por eso el SQL libre se niega
(`forbidden`, motivo `data_access_restricted`) a quien no ve todo: hace falta el comodín en cada
atributo que usan las políticas de los datasets de esa conexión y, si alguno tiene columnas
sensibles u ocultas, el permiso `sensitive_data.view`. Publicar pide lo mismo, porque si no una
persona con alcance limitado publicaría otra consulta sobre la misma conexión, sin política, y
leería por ahí. Borrar y mover también, porque se llevan la política. Guardar un borrador o una
versión sin publicar no expone nada y no lo pide. Cada intento rechazado de correr SQL libre
queda en el historial. A quien sí tiene acceso completo, el SQL libre le corre entero, sin
filtrar: también el borrador de un dataset con política.

**El mensaje de la fuente.** Puede repetir un valor de una fila ajena (por ejemplo, al fallar
una conversión). En un dataset con política llega en la respuesta solo a quien tiene acceso
completo; a los demás, la clase del error. Lo mismo con los nombres de las columnas de una
política que no calza. Y cuando hay una política de por medio (la del dataset que corre o, en el
SQL libre, alguna de su conexión) ese mensaje no se guarda: en el historial y en el registro
quedan la clase del error y el mensaje fijo del conector, y una falla interna queda con su
nombre y su traza, sin su texto. El error que el motor le entrega a quien lo llamó tampoco lo
lleva adentro, ni como causa: la ruta anota entero lo que no es un error de la app, y por ahí
habría quedado escrito. Quien ve toda la conexión lo lee en la respuesta al volver a ejecutar.
Sin política se guarda y se anota entero, como antes.

**Una decisión que no se dice no corre.** `executeQuery` pide la decisión siempre: sin política
se le pasa `null`. Olvidarla no compila y, si igual llega sin ella, el motor no le pide nada a
la fuente. La puerta tampoco se fía de la decisión que recibe: toda columna que usa (en un
filtro, para vaciar o para quitar) tiene que venir en el resultado, la liste o no como exigida.

### La llave de caché

`accessKey(decisión)` de `@mixto/core` da la parte de la llave que depende de quién mira: la
decisión entera en una forma estable. Lleva los filtros con sus valores, las columnas vacías,
las que no llegan y lo que la política le exige al resultado (sus columnas y los tipos con que
se comparan). Es por alcance, no por persona: dos personas que recibirían lo mismo comparten;
una con el comodín y otra con la lista completa, no. `queryFingerprint` (en
`server/query-run.ts`) ya la incluye en la huella que va al historial. Sin política no agrega
nada.

Para la tarea 10, tres reglas:

1. La llave lleva siempre esa huella, entera, más el dataset y su versión. La caché puede
   sumarle lo que necesite (los límites que pidió quien consulta, la conexión), pero no le
   quita nada ni vuelve a armar por su cuenta la parte del acceso.
2. Se guarda solo lo que devuelve `executeQuery` con esa misma decisión. Nunca filas crudas
   para filtrar después.
3. La decisión se toma en cada pedido, antes de buscar en la caché; y el SQL libre pasa por
   `assertFullConnectionAccess` también antes de buscar. Un cambio de política o de valores
   cambia la llave en el pedido siguiente; no hace falta invalidar para estar correcto.

### Lo que se guarda (migración 0012)

`user_attribute` (clave y tipo), `user_attribute_value` (un valor o el comodín, para una
persona o un grupo), `dataset_row_policy` (dataset, columna, atributo, operador `in`) y
`dataset_column_class` (dataset, columna, `sensitive` u `hidden`). La base exige que la persona
sea miembro y que todo sea del mismo espacio; los valores se van con la persona, el grupo o el
atributo; un atributo que una política usa no se borra. Son tablas, no documentos: no llevan
versión de esquema. Son cuatro tablas más que las que el plan contaba para F1.

Los hechos de cada decisión se leen con una sola consulta, para que la política y los valores
salgan de la misma foto de la base.

### Permisos y auditoría

Dos permisos nuevos en el catálogo, para propietario y administrador (propuesta):
`data_access.manage` (definir atributos, valores y políticas) y `sensitive_data.view`. La matriz
pasa de 44 a 52 celdas.

El ADR 0006 dice que filas y columnas "no pasan por `can`". Sigue siendo así: qué filas y qué
columnas recibe alguien lo decide y lo aplica el motor. Lo que sí es un permiso suelto, como
cualquier otro, es quién puede ver una columna sensible y quién administra el acceso.

Cada cambio queda en la auditoría con su antes y su después: `data_access.attribute_created`,
`attribute_deleted`, `grant_set` y `policy_set`.

## Propuestas (no estaban pedidas)

- **Quién ve una columna sensible:** un permiso suelto del rol. El plan no lo decía para F1; F4
  lo afina con máscaras por rol o grupo.
- **Qué recibe quien no la ve:** la columna vacía y marcada, no una columna que desaparece, para
  que el resultado tenga la misma forma para todos.
- **Oculta es para todos los lectores**, también para quien administra. Se ve solo con SQL
  libre, que pide acceso completo.
- **El acceso completo se deduce**, no se configura: sale de las políticas y de los valores.
- **Publicar, mover y borrar piden acceso completo.**
- **El comodín lo da quien administra el acceso, también a sí mismo.** `data_access.manage` es
  el permiso de decidir quién ve qué, así que no choca con "nadie da un permiso que no tiene".
  La primera política de una conexión le quita el SQL libre a todos, también a quien la puso,
  hasta que alguien tenga el comodín.
- **La política fuera de la versión**, y las clases con ella. El porqué de F4 dice que la clase
  va "junto al esquema de resultado"; si viajara dentro de la versión, volver a una versión
  vieja la perdería.
- **El rechazo cerrado** cuando la política no calza con el resultado.
- **Dos tipos de atributo** (`text`, `number`) y un solo operador (`in`).
- **Filtrar en el motor y no en la consulta.** Envolver el SQL depende del dialecto (un `;` al
  final, un comentario sin cerrar, un `order by` dentro de una subconsulta) y el contrato del
  conector no lo declara. Queda como mejora de velocidad, nunca como la garantía.

## Lo que este contrato no cubre

- **Protege a quien lee, no de quien escribe.** Quien tiene acceso completo decide qué entrega
  una consulta: puede renombrar una columna o publicar un dataset sin política.
- **Un dataset sin política sobre una conexión protegida sigue abierto** para quien pueda
  leerlo. F4 lo muestra en su revisión de accesos.
- **Dos conexiones a la misma base** se protegen por separado. Quien puede crear conexiones y
  conoce la clave de la base lee por una conexión nueva; hoy esas personas son las mismas que
  administran el acceso. Con los roles a medida de F4 dejan de serlo: ver "F4, tarea 16".
- **Un parámetro que filtra por una columna sensible u oculta deja adivinar su valor**, y una
  consulta que ordena por ella deja ver su orden. Evitarlo pide leer el SQL: va con las máscaras
  de F4 (tarea 18).
- **El texto de la consulta y los nombres de sus columnas** los ve quien edita consultas,
  también los de una columna oculta. Los valores, no.
- **Una política que cambia mientras una consulta corre** vale desde la consulta siguiente: la
  que ya partió termina con la decisión con que partió, a lo más el tiempo límite.
- **Publicar justo mientras alguien pone la primera política de una conexión** deja ese dataset
  publicado y sin política, igual que si se hubiera publicado un momento antes. Es el mismo caso
  del dataset sin política de arriba.

## Lo que cuesta

- Las filas que la persona no recibe igual se leen de la fuente. Un dataset grande del que
  alguien ve poco tarda más, y puede cortar por tiempo. Quien escribe la consulta puede acotarla
  con las variables de contexto; la política sigue siendo la garantía.
- Para saber que un resultado no está cortado hay que leer hasta el final.
- Cada ejecución hace una consulta más a la base de configuración.
- Un texto se compara exacto: `Norte` y `norte` son valores distintos.

## Para las tareas que siguen

- **10 (caché).** Las tres reglas de "La llave de caché". El precalentado es por llave de
  acceso, con el actor de una persona. La huella de hoy no lleva los límites que pidió quien
  consulta: un resultado cortado a menos filas no le sirve a quien pide más, así que la caché
  los suma a su llave o no guarda resultados cortados.
- **11 (cola y cancelación).** Un trabajo en cola corre `runQuery` con el actor de la persona,
  vuelto a leer al ejecutar. Su resultado es de esa llave de acceso: quien lo recoge pasa por
  la misma decisión.
- **7 (catálogo).** Los nombres de tablas y columnas no son datos. Una muestra de filas es SQL
  libre: pide `assertFullConnectionAccess`. Al abrir una sesión para leer el catálogo, la
  prueba `connection-boundary.test.ts` va a fallar a propósito: el módulo del catálogo se suma
  a su lista de quienes abren sesiones.
- **14 (esquema de resultado).** El esquema lo mide quien escribe, con acceso completo, y trae
  las ocultas: lo que se ofrece para armar una página no las lleva. El aviso de cambio de
  esquema nombra la columna de una política que desapareció.
- **15 a 18, 22 y 23 (otras fuentes).** La puerta no depende de la fuente. Cargar o refrescar
  datos es escribir: pide acceso completo a su conexión. Con un filtro de filas el motor le pide
  al conector el tope de filas más alto que hay (`Number.MAX_SAFE_INTEGER`): un conector cuya
  fuente no acepta un tope así lo recorta por su cuenta y sigue entregando por lotes.
- **19 (historial).** De una consulta con política de por medio el historial no tiene el mensaje
  de la fuente: tiene la clase del error y el mensaje fijo del conector, que se pueden mostrar a
  quien vea el historial. De una consulta sin política lo tiene entero, y mostrarlo sigue siendo
  de quien edita consultas. `bytes_read` habla de todo lo que se leyó, no de lo que se entregó.
- **24 (carga).** Medir también con políticas: filtrar cuesta en el motor.
- **F2 (páginas).** Cada lector ejecuta con su actor, nunca con el de quien armó la página. El
  widget muestra `masked` como "protegido", no como vacío, igual que ya lo hace la grilla del
  editor.
- **F3 y F5 (exploración, modelo).** Una consulta por modelo solo calcula sobre filas ya
  filtradas: o agrega dentro del motor, o empuja el filtro a la fuente con una forma de envolver
  que el dialecto declare segura (cambia el ADR 0022, lo decide el equipo). No filtra, ordena ni
  agrupa por una columna vacía u oculta para esa persona. Mientras eso no se decida, una consulta
  que agrupa sobre un dataset con política y no trae la columna de la política no entrega nada:
  falla cerrada, no abierta. Este contrato no cambia con esa decisión: la decisión de acceso y
  su llave son las mismas, se agrega otra forma de aplicarlas.
- **F4, tarea 17.** Rutas y pantallas sobre `server/data-access.ts`, "ver como", y avisar antes
  de guardar la primera política de una conexión, con la lista de los datasets de esa conexión
  que ya están publicados sin política, porque siguen abiertos. Queda reservado
  `{{user.attr.<clave>}}` para usar un atributo dentro de una consulta; falta decidir qué escribe
  el comodín.
- **F4, tarea 16 (personas, grupos y roles a medida).** Sumar a alguien a un grupo que tiene
  valores de un atributo es darle acceso a datos. Cambiar los miembros de un grupo así pide
  `data_access.manage`, o lo que F4 decida en su lugar. Hoy nada en la app cambia los miembros
  de un grupo. Y un rol a medida que pueda crear conexiones sin poder administrar el acceso se
  salta las políticas con una conexión nueva a la misma base: o esos dos permisos van juntos, o
  crear una conexión hacia un destino que ya tiene políticas pide `data_access.manage`.
- **F4, tarea 18.** Las máscaras parciales suman formas a la decisión por columna. El permiso de
  exportar es aparte y se pregunta antes de `runQuery`.
- **F4 (envíos y alertas).** Una ejecución por destinatario, con su actor.
- **F5a (agente).** El agente escribe SQL libre solo para quien tiene acceso completo. Para los
  demás consulta datasets publicados.
- **F6b (enlaces y llaves).** Son otras formas de actor: sin atributos, no reciben filas.

## Cómo se prueba

- `packages/core/src/data-access.test.ts` (25): atributos, la decisión, la comparación, la llave
  (mismo alcance, misma llave; otro alcance, otra; el comodín no es la lista; otra política,
  otra) y el acceso completo. La matriz de permisos, con sus 52 celdas.
- `packages/query/src/access.test.ts` (22): la puerta dentro de `executeQuery`, con sesiones
  hechas a mano: qué se lee, qué se le pide al conector, los límites y cada rechazo, también el
  de una decisión mal armada o que no se dijo.
- `apps/web/src/server/data-access.test.ts` (45), con la base de verdad: dos personas por tres
  políticas con la matriz escrita a mano, las clases, el SQL libre, los rodeos (publicar otro
  dataset, borrar, mover, volver a una versión, parámetros, bloques opcionales, variables de
  contexto, el mensaje de la fuente, el historial y el registro, borrar un grupo, perder el
  rol), la huella, "sin política, como antes", y el servicio con su auditoría.
- `packages/db/src/schema.test.ts`: las reglas de las cuatro tablas.
- `connection-boundary.test.ts`: leyendo el código, un solo módulo ejecuta consultas y lo hace
  con la decisión de acceso; toda superficie nueva se suma a su lista.
- `apps/web/src/components/datasets/datasets-ui.test.tsx`: la grilla muestra una columna
  protegida como protegida, en los dos idiomas.
- `apps/web/e2e/acceso-a-datos.spec.ts` (2 recorridos): por la API, contra Postgres y con el
  conector de verdad. El segundo prueba los tipos que no se comparan bien, los nombres con
  mayúsculas y acentos, una columna repetida, los parámetros y un error de la fuente que repite
  un valor de una fila ajena.
- Una comprobación hecha a mano al construir, que no queda en el repo: se quitó cada defensa de
  a una (18 cambios al código) y con cada uno falló alguna prueba. La revisión la repitió con
  otros 13 cambios, los de las defensas que revisó o sumó, con el mismo resultado.

## Cambios de la revisión

Revisión en otra sesión, con el modelo revisor del plan, el 2026-11-18. El lado de lectura
resistió: no se encontró un camino por el que una fila o el valor de una columna llegue en una
respuesta a quien no debe. Lo que cambió, cada cosa con su prueba escrita antes del arreglo:

1. **El mensaje de la fuente ya no se guarda cuando hay una política de por medio.** El
   historial (`query_run.error`) y el registro lo guardaban entero también para un dataset con
   política y para el SQL libre sobre una conexión con políticas. Contra Postgres se comprobó
   que ese mensaje repite valores de filas ("invalid input syntax for type integer:
   "DOC-9001""). Nadie lo lee hoy por la app, pero F4 pide que un valor protegido no quede
   escrito en el historial ni en los registros, y eso no se podía cumplir después sin cambiar lo
   que F1 guarda. Ahora quedan la clase del error y el mensaje fijo del conector; una falla
   interna, con su nombre y su traza. Lo mismo con el error que sale del motor: una falla
   interna salía tal cual y la ruta la anotaba entera, con su texto, en la salida del servidor;
   ahora sale sin texto propio, con el número de la ejecución. Comprobado por la ruta y, en el
   recorrido contra Postgres, en la salida del servidor. Sin política nada cambia. Es una
   propuesta de la revisión: cuesta que, para diagnosticar una falla de un dataset con política,
   alguien con acceso completo tiene que volver a ejecutarlo.
2. **La llave de caché lleva la decisión entera.** Antes no llevaba lo que la política le exige
   al resultado. Quien tiene el comodín daba la misma llave antes y después de que la política
   pasara a nombrar una columna que el resultado no trae: con caché, un resultado guardado
   habría seguido sirviendo cuando la consulta de verdad ya no entrega nada, y la regla 3 ("no
   hace falta invalidar") no era cierta. No cambia quién comparte con quién.
3. **La regla 1 de la caché decía que la llave "es" la huella y que la caché "no arma otra".**
   La huella no lleva los límites que pide quien consulta, así que la tarea 10 no podía cumplir
   esa regla sin compartir resultados cortados. Ahora dice que la llave lleva la huella entera y
   puede sumar, nunca quitar. Y la regla 3 nombra también el SQL libre.
4. **El motor no ejecuta sin que le digan la decisión.** Era un argumento opcional: una
   superficie nueva que lo olvidara entregaba el resultado entero, y solo lo vigilaba una prueba
   que lee el código. Ahora olvidarla no compila ni corre.
5. **La puerta no se fía de la decisión.** Un filtro sobre una columna que el resultado no trae
   quedaba sin aplicar si la decisión no la listaba como exigida, y pasaban todas las filas. Hoy
   la decisión sale siempre de `decideAccess`, que la lista; F4 le va a sumar formas.
6. **La grilla del editor mostraba una columna protegida como una columna de nulos.** El motor
   la marcaba con `masked` y la pantalla no lo leía. Ahora dice "protegido", por las claves de
   idioma.
7. **Pruebas que faltaban**, sin cambio en el código: un parámetro, un bloque opcional o una
   variable de contexto no ensanchan el alcance; un error provocado con un parámetro no muestra
   el mensaje de la fuente; borrar un grupo o perder el rol vale desde la consulta siguiente; y,
   contra Postgres, texto de largo fijo, enteros que no caben en un número, decimales con ceros,
   reales, nombres con mayúsculas y acentos y columnas repetidas. En cada caso la comparación
   acierta o el dataset no entrega nada.

Lo que la revisión deja anotado y no cambió:

- Los límites de "Lo que este contrato no cubre" son reales y están bien dichos. Se sumaron
  tres: la conexión nueva a la misma base, el orden por una columna sensible y la política que
  cambia mientras una consulta corre.
- La exploración y el modelo (F3 y F5) van a necesitar filtrar en la fuente, o agregar dentro
  del motor. No es opcional para ellos, y filtrar en la fuente cambia el contrato del conector
  (ADR 0022). Este contrato no cambia, y hasta entonces esas consultas fallan cerradas.
- Que el comodín se lo pueda dar a sí mismo quien administra el acceso choca con "nadie da un
  permiso que no tiene" de F4 si se lee al pie de la letra. Queda como propuesta, con su fila de
  auditoría, para que el equipo la decida.

## Ampliación aprobada: archivos (tarea 17)

> **Nota (ADR 0064).** Esta ampliación ya no rige. Cada conexión de archivos tiene su
> propio esquema y su propio rol en el almacén, y su acceso se mide sola, como el de una conexión
> de SQL: el contrato vuelve a ser el de arriba, sin ampliación.

El equipo aprobó el 18-nov-2026 una ampliación de este contrato que trae la tarea 17: todas las
conexiones de archivos de un espacio cuentan como una sola para el acceso, porque sus tablas viven
juntas en el almacén de materialización. Basta que un dataset de archivos tenga una política para
que nadie sin "ver todo" pueda escribir SQL libre, publicar, mirar la vista previa ni cargar un
archivo en ninguna conexión de archivos de ese espacio. Una conexión de la familia `sql` se sigue
midiendo por sí sola. El detalle, lo que cuesta y la alternativa que se descartó están en el
ADR 0040.
