# 0037. Catálogo de la conexión y explorador

Fecha: 2026-11-18. Estado: propuesta del constructor. Tarea 7 de F1. Lo marcado como propuesta
no estaba pedido.

Lo pedido: lectura del catálogo por el conector, foto del catálogo guardada y explorador con
búsqueda en la pantalla de la conexión. Queda terminada cuando una fuente con mil tablas se
explora con fluidez, con las mismas rutas de API que usará el agente y funcionando en teléfono
en lectura.

## Decisión

**Dos tiempos: leer la fuente y explorar la foto.** Solo `POST connections/[id]/catalog/refresh`
va a la fuente: abre una sesión con la bóveda (`openConnectionSession`, el conector va
envuelto), llama a `introspect` con un tope de recursos y un plazo de 60 segundos, y reemplaza
la foto de la conexión. Todo lo demás lee solo la foto: explorar no cuesta una consulta, no
depende de que la fuente esté disponible y no abre sesiones. Pedir la foto de una conexión que
nunca se leyó responde `catalog: null`; no la lee por su cuenta (un GET no debe tener ese
efecto ni esa demora).

**Rutas** (`/api/w/[slug]/connections/[id]/catalog...`, todas piden `connection.manage` y
vuelven a leer a la persona, como las demás de conexiones):

| Ruta                   | Qué hace                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `GET catalog`          | Una página de la lista, sin columnas: `q`, `group`, `offset`, `limit`. `null` sin foto. |
| `GET catalog/resource` | Un recurso con todas sus columnas. La ruta va en `path`, como lista JSON.               |
| `POST catalog/refresh` | Lee la fuente y reemplaza la foto. Responde cuándo y cuántos, sin la lista.             |

La lista va por páginas (50 por defecto, 200 como máximo) y no trae columnas: cada recurso
trae solo cuántas tiene. Las columnas se piden de a un recurso al abrirlo. Así una fuente con
mil tablas no manda en cada búsqueda decenas de miles de columnas.

**La foto es un documento guardado** (`catalog-snapshot`, versión 1, en `core`): recursos con
ruta, clase, comentario, filas aproximadas, cuántas columnas tiene de verdad y las columnas
(nombre, tipo común, tipo de la fuente, si admite nulos); y si la fuente tenía más recursos que
los guardados. Va en la tabla `catalog_snapshot` (migración 0017): una por conexión, que se va
con ella, con su `read_at` y la persona que la leyó. Se guarda en una sola columna jsonb con
`schemaVersion` y se abre con `catalogSnapshotDocument.parse`, así que una versión futura se
convierte al leer, o se rechaza con `newer_version` sin guardar encima (ADR 0005).

**La búsqueda es del servidor** (`catalog-search.ts`, lógica pura). Una búsqueda son palabras
separadas por espacios; un recurso calza si cada una aparece en su nombre, su ruta, su
comentario o el nombre de alguna columna, sin distinguir mayúsculas ni tildes. Salen primero el
nombre exacto, luego el que empieza por la palabra, luego el que la contiene, y al final los que
calzan por columna o comentario; dentro de cada grupo, por ruta. Si calzó por una columna, la
lista dice cuál (hasta tres). El "grupo" es el primer nivel de la ruta (el esquema, en una base
SQL): se puede filtrar por él, y la respuesta trae los grupos con su cuenta para lo que calza
con la búsqueda.

**Para que sea fluido**, la foto leída se deja armada en la memoria del proceso (una por
conexión, hasta ocho), con la hora de lectura con todos sus dígitos como versión. Cada petición
revisa esa versión con una consulta pequeña, que no toca el documento, y solo si cambió vuelve a
leer y validar el contenido. Con dos instancias, cada una arma la suya; una lectura nueva en una
invalida la de la otra en su siguiente petición. Con mil tablas de ocho columnas, buscar cuesta
una pasada por mil recursos (milisegundos).

**La pantalla** (`connections/[id]`, sección "Catálogo de la fuente", solo si el conector
declara `catalog`): botón de leer, búsqueda con espera de 250 ms tras la última tecla, selector
de grupo, lista de 50 con "Mostrar más", cada recurso con sus columnas al abrirlo, la fecha de
la lectura, un aviso si la foto está cortada y todos los estados (sin leer, leyendo, sin
resultados, error por clase). Pide todo con `callApi` a las rutas de arriba, y a nada más. En un
teléfono la lista es una sola columna con nombres que se parten; no hay desbordes.

## Propuestas (no estaban pedidas)

- **Búsqueda por columna y comentario**, no solo por nombre, y el filtro por grupo.
- **Páginas de 50 con "Mostrar más"** en lugar de una lista virtualizada: con la búsqueda y el
  grupo, nadie recorre mil filas a mano, y evita la medición de altura de la virtualización.
- **La foto en memoria del proceso** validada por la hora de lectura.
- **Un solo documento** por conexión (la foto anterior no se conserva): ver si hace falta el
  historial cuando haya aviso de cambio de esquema (tarea 14).
- **No hay fila de auditoría** al leer el catálogo: es una lectura, no un cambio de
  configuración, y la lista cerrada de acciones de auditoría es de la tarea 19. Queda en el
  registro (`catalog.refreshed`, con cuántos y cuánto tardó).

## Lo que cuesta

- El contrato del conector no deja pedir una parte (ADR 0022): `introspect` devuelve todo hasta
  un tope. El tope de la app es de 20 000 recursos y de 2 000 columnas por recurso; lo que pase
  no se puede explorar, y la pantalla lo avisa. Una fuente así de grande pide agregar al pedido
  del conector un filtro por esquema (cambia el contrato; lo decide el equipo).
- El primer pedido tras una lectura nueva
  valida el documento entero (para mil tablas, decenas de milisegundos).
- Leer el catálogo no tiene cola ni límite de concurrencia: dos personas que lo piden a la vez
  hacen dos lecturas, y gana la última en guardarse.
- Un editor sin `connection.manage` no puede explorar el catálogo. Cuando el editor de datasets
  lo necesite para autocompletar, habrá que abrir una ruta de lectura con `query.edit` (tarea
  13 o la que la siga); la foto ya está lista para eso.
- Un nombre de la fuente de más de 300 caracteres se corta al guardar.

## Para las tareas que siguen

- **Tarea 13 (editor).** El autocompletado puede salir de `GET catalog/resource` y de la lista;
  pide `connection.manage` hoy. Si el editor lo usa con `query.edit`, se agrega una ruta o se
  abre el permiso de las de lectura (no las de `refresh`). Una vía es `getCatalog` y
  `getCatalogResource`, que ya son el servicio sin ruta.
- **Tarea 14 (aviso de cambio de esquema).** La foto guarda los tipos comunes y el tipo de la
  fuente de cada columna; compararla con el resultado de una consulta es lo que necesita. Hoy no
  se conserva la foto anterior: si hace falta ver qué cambió entre dos lecturas, hay que guardar
  la anterior o un resumen.
- **Tarea 19 (invalidación, retención, auditoría).** Sumar `connection.catalog_refreshed` a la
  lista de acciones de auditoría si se decide que leer el catálogo se audita, y programar la
  lectura periódica por la cola (hoy solo a mano).
- **Conectores nuevos (15, 17, 18).** Cada uno que declare `catalog` se explora solo, sin
  pantalla propia. Los de archivos y API, que no tienen "esquema", dan rutas de un nivel: caen
  fuera de los grupos y se listan igual.
- **El agente.** Las tres rutas son las suyas, con los mismos permisos.
- **Otro cambio a la foto.** Una versión 2 del documento exige su conversión desde la 1 con su
  ejemplo (ADR 0005) y subir `CATALOG_*` si cambian los topes.

## Cómo se prueba

- `catalog-search.test.ts` (17): tildes y mayúsculas, el orden por cercanía, todas las palabras,
  columnas y comentarios, caracteres de expresión regular, grupos, páginas sin repetir ni perder,
  topes y la velocidad de buscar entre mil recursos.
- `catalog.test.ts` (23, con la base de verdad y la fuente en memoria): leer y guardar, que
  explorar no abre sesiones (sin conectores instalados igual se explora), reemplazar la foto sin
  dejar una vieja en memoria, el tope, cancelar, el error de la fuente que deja intacta la foto
  anterior, `no_catalog`, borrar la conexión, otro espacio, los permisos, la conversión de lo
  que entrega el conector (nombres largos, rutas vacías, filas que no sirven) y la **prueba de
  las mil tablas**: se lee una vez y, sin fuente, se busca por nombre, por columna y por varias
  palabras y se recorre un grupo por páginas. Y la prueba del secreto filtrado para la lectura.
- `core`: el documento (versiones, claves de más, rutas y tipos), sus esquemas congelados y los
  dos ejemplos, que corren con la regla del ADR 0005.
- `catalog-client.test.ts` (8) y la lista de `connection-boundary.test.ts`.
- `e2e/catalogo.spec.ts` (3 recorridos con el conector de Postgres y mil tablas en diez
  esquemas): leer, buscar por nombre, por varias palabras y por columna, abrir una tabla, grupo
  y páginas hasta el final, que toda petición de la pantalla sea una ruta del catálogo y que la
  lectura de la fuente sea una sola; la misma lista por la API; sin sesión, 401; actualizar trae
  lo nuevo; y en un teléfono (375 px) sin desbordes.

## Cambios de la revisión

Revisión del 2026-11-18, en otra sesión. La tarea se construyó dos veces por separado y la
revisión comparó las dos sin saber quién hizo cada una. Entró esta. La otra guardaba la foto
igual, pero mandaba el catálogo entero en cada visita (unos 2,5 MB sin comprimir para mil tablas
de 30 columnas) y rechazaba la foto completa ante cualquier recurso que no calzara con sus topes
(una ruta de más de 8 niveles, un recuento de filas con decimales, un nombre vacío o muy largo),
con un mensaje que mandaba a revisar los datos de la conexión.

Medido en esta, con mil tablas de 30 columnas: la lista pesa unos 7 KB por página y la pantalla
muestra las primeras 50 en menos de un segundo, también en un teléfono con el procesador cuatro
veces más lento y una red móvil lenta (1,6 Mb/s y 150 ms). Buscar tarda lo que la espera de
tecleo más una ida y vuelta. La primera petición después de leer, con la foto todavía fuera de
la memoria, tarda unos 50 ms en el servidor.

Lo que se arregló, cada uno con su prueba:

- **Una fuente que no contesta dejaba la sesión abierta.** Al vencer el plazo, la lectura
  respondía `timeout`, pero la sesión solo se cerraba cuando el conector devolvía algo; con uno
  que no mira la señal, nunca. Ahora se cierra apenas vence el plazo o se cancela, una sola vez.
- **El plazo se informaba como de una consulta** ("The query did not finish"). Ahora dice que es
  la lectura del catálogo; la clase sigue siendo `timeout`.
- **Un conector sin catálogo abría una sesión en la fuente** antes de responder `no_catalog`.
  Ahora se mira el manifiesto primero y no se toca la fuente.
- **Un nombre con el carácter nulo, o cortado en el tope justo en medio de un emoji, tumbaba la
  lectura entera** con un error interno: la base no acepta esos textos en un JSON. Ahora se
  reemplazan por el carácter de reemplazo y el corte no parte un carácter en dos.
- **Dos recursos con la misma ruta** (la fuente la repite, o dos nombres largos quedan iguales
  al cortarlos) se guardaban los dos: no se podían distinguir al abrirlos y la lista repetía la
  clave. Ahora se guarda el primero y la foto queda marcada como cortada.
- **El tipo de una columna sin tipo de la fuente se mostraba con su código en inglés**
  (`integer`). Ahora sale de las claves de idioma (las mismas de la grilla del editor) y la
  respuesta solo acepta los diez tipos comunes.
- **La fluidez quedó vigilada por el recorrido**: cada lista que recibe la pantalla pesa menos
  de 16 KB, y en el teléfono lento la pantalla muestra la lista en menos de 6 segundos y una
  búsqueda en menos de 4 (hoy, menos de uno en los dos casos).

Una precisión a lo dicho arriba: una foto de una versión más nueva que la app no se puede
explorar (la ruta responde el error `newer_version`), pero leer el catálogo de nuevo sí la
reemplaza. Se acepta porque la foto es una copia de la fuente que se rehace entera al leer, no
un dato de nadie.

Queda abierto:

- La memoria del proceso guarda hasta ocho fotos armadas sin mirar su tamaño. Con el tope de
  20 000 recursos y 2 000 columnas por recurso, una foto enorme ocupa mucho. Si aparecen fuentes
  así, conviene un tope por peso.
- Si la persona se va de la pantalla mientras se lee el catálogo, la lectura sigue hasta el
  final: el botón no cancela la petición.
- Lo que la fuente dice en sus nombres y comentarios se guarda tal cual, igual que las filas de
  una consulta: si alguien escribe una clave en el comentario de una tabla, sale en el catálogo.
  No es un secreto de la conexión, pero conviene decirlo en la guía de conectores (tarea 20).
