# 0136. Cada ruta de API pide su permiso: una declaración y una prueba que llama a la ruta

Fecha: 2026-11-24. Estado: aceptada, revisada. N4, permisos, pasada de mantenimiento
antes de F2. No toca rutas sensibles: son archivos nuevos de `apps/web/src/app/api/`, que
`sensitive-routes.md` deja fuera a propósito; es justo lo que la revisión de frontera leía a mano.

## Qué se decidió

1. **Una sola declaración**, `apps/web/src/app/api/permisos.ts`. Por cada ruta (su carpeta desde
   `src/app`) y cada método, la lista de permisos que pide (`needs`) o los caminos que bastan
   (`either`, hoy solo el historial de ejecuciones: `audit.view` o `query.edit`). Las públicas van en
   otra lista, cada una con su razón y la prueba que cuida lo suyo. La app no importa este archivo.
2. **Las rutas se encuentran en el disco**: todo `route.*` bajo `src/app`, importado de verdad, con
   los métodos que exporta. Da rojo (`declarationProblems`):
   - una ruta o un método sin declarar;
   - uno declarado que ya no existe;
   - uno que está en las dos listas;
   - uno del espacio sin permiso o sin receta;
   - una pública sin razón;
   - una ruta con `[slug]` declarada pública;
   - una lectura (`GET`), o una receta que no nombra ningún id, que no dice si su respuesta trae
     lo de su espacio (`shows`) ni por qué no (`showsNothing`).
3. **La prueba llama a la ruta** (`permisos.test.ts`) con la app, una base de prueba y el pedido de
   su receta (`test-permisos-recetas.ts`: partes de la dirección, `?`, cuerpo y lo que responde
   bien). Una ruta que acepta varias formas de pedido (las consultas: un dataset o una consulta
   suelta) tiene una receta por forma, y cada una se prueba aparte. Arma dos espacios con los
   servicios de verdad. Siempre: dos conexiones, la foto del catálogo y un dataset con dos
   versiones y el borrador de la dueña. Solo si la receta los nombra: archivos a medio subir y
   subidos con su tabla cargada, una fuente de recursos con su tabla, y una consulta larga con su
   ejecución. Cada nombre y cada dato lleva una marca propia del espacio. Por cada ruta y método
   exige:
   - **sin sesión**: 401, sin marcas del espacio;
   - **una persona de otro espacio** (dueña del suyo): 404, sin marcas;
   - **esa persona en su espacio, con ids del otro**: los ids que la receta nombra, estén en la
     dirección o en el cuerpo, se cruzan en toda combinación: de a uno, de a varios y todos juntos.
     De a uno, el padre propio no tapa al hijo ajeno. De a varios, dos hijos ajenos que calzan
     entre sí no pasan por ir con el padre propio. Todos juntos, un hijo propio que no calza con
     el padre ajeno no tapa a un servicio que no filtra al padre. No responde bien y no trae marcas
     ni ids del otro. Un id que solo filtra una lista (`filters`) puede responder bien, vacío;
   - **la dueña del otro espacio, con todo lo suyo**: lo que dice la receta, sin nada del primero.
     Así se sabe que el rechazo con el id cruzado vino del cruce y no de una receta rota. Si la
     receta dice `shows` (las listas y las lecturas de un objeto que muestran nombres), la
     respuesta además trae la marca de su espacio: una lista vacía no pasa por una que filtra.
     Y ese pedido, hecho bien en el otro espacio, no cambia nada de lo guardado del primero, tampoco
     su auditoría ni su historial: así se ve una escritura que no filtra por el espacio aunque no
     nombre ningún id;
   - **una persona del espacio sin el permiso**, con todos los demás: 403. Con `either`, se quita un
     permiso de cada camino, en toda combinación;
   - **una persona con solo ese permiso**: lo que dice la receta (si responde por partes, termina
     en `done`; con `shows: "always"`, trae la marca de su espacio. Con `"owner"` se le exige
     solo a la dueña: en el historial, con solo `query.edit` se ven las propias y sin nombre);
   - **ningún pedido rechazado cambia lo guardado**: se comparan todas las tablas con `workspace_id`
     antes y después, salvo la auditoría y el historial de ejecuciones, que anotan también lo negado.
4. **La comprobación se prueba a sí misma** con rutas inventadas que nunca están en el disco: una que
   no llama a `can()`, una que no filtra por el espacio, una que declara otro permiso, una que
   responde bien pero sin nada de su espacio, una que escribe sin filtrar por el espacio, una que
   escribe antes de pedir el permiso y una que deja pasar dos ids ajenos que calzan entre sí. Cada una
   tiene que salir con su ruta y lo que falta. Si la comprobación dejara de ver eso, la prueba de
   las rutas de verdad no probaría nada.
5. **Dónde corre**: en `pnpm test` (es un `*.test.ts` de `@mixto/web`), así que el control local y
   el paso `test` de `ci.yml` (con su Postgres) ya la corren. No hace falta otro comando.
6. **Una ruta que hoy no cumple** va en `KNOWN_GAPS`, con su issue y el comienzo exacto de cada
   falla. La prueba exige justo esas fallas: si aparece otra, o si la ruta se arregla, da rojo y la
   entrada se borra. Es un parche con fecha (CLAUDE.md): el arreglo de la ruta va en su issue.

## Lo que se sustituye, y por qué

Todo lo demás es de verdad: `handleApi`, `findMembership`, los servicios, `can()`, la base, el
almacén de materialización, la caché en Postgres y los archivos en disco.

- **La lectura de la sesión** (`getSession`): devuelve la persona del caso. La cookie y la sesión
  tienen sus pruebas en `server/auth/`, y otro hilo trabaja ahí.
- **La configuración y la base**: las de la prueba.
- **La red de los conectores**: resuelve el nombre de la fuente de prueba de `@mixto/connectors/testing`.
- **El registro de conectores**: la fuente SQL de prueba, el de archivos y una fuente de recursos
  inventada. Va por el mismo lugar que usan los recorridos (`__mixtoConnectorRegistry`).
- **Los permisos de un rol de prueba** (`findActor`): los roles son fijos hasta F4, y "solo este
  permiso" o "todos menos este" no existen entre los de fábrica. La persona es un miembro de verdad
  con una clave de rol de prueba; `findActor` le pone la lista del caso. Los roles de fábrica no se
  tocan.

## Qué se supone, y qué pasa si falla

- **Que todo servicio lea al actor con `findActor` de `@mixto/db`** (hoy lo hacen todos los de
  `apps/web/src/server/`). Si uno leyera la fila de miembro por otro camino, la persona del caso
  quedaría sin permisos (su clave de rol no es de fábrica): el caso "solo ese permiso" da rojo, no
  un verde falso.
- **Que cada objeto que se pide por id tenga su propio filtro de espacio, o lo herede de uno que lo
  tiene.** La prueba mira lo que la ruta hace, no cómo está escrita: si un servicio deja de filtrar
  pero otra lectura del mismo pedido sí filtra, el pedido sigue sin salir del espacio y la prueba
  pasa. Quitar a propósito el filtro del dataset (`findRow` de `server/datasets.ts`) dio rojo en 8
  métodos de ruta; los demás de datasets tienen un segundo filtro propio.
- **Que la marca del espacio llegue a lo que la ruta devuelve.** Una ruta que filtrara un dato sin
  marca (un número suelto) solo se ve por el estado: con un id cruzado no puede responder bien.
- **Que la receta haga lo que hace la pantalla.** Si una receta se rompe, la dueña de su propio
  espacio no recibe lo que dice `ok` y la prueba lo dice: nunca pasa en silencio.

- **Que ninguna prueba tarde más de 30 segundos.** Es el tope de vitest para cada prueba que arma
  sus dos espacios (`WORLD_TIMEOUT`), puesto porque con la suite entera a la vez pasan del tope de
  cinco segundos por omisión. Nada en la prueba espera un plazo para seguir: lo que corre aparte se
  espera con `localRunsIdle`, no con el reloj. El tope solo corta una prueba que se colgara, y la
  corta en rojo: nunca da un verde falso.

Ninguno de estos supuestos pierde ni corrompe datos: es una prueba sobre una base que se borra al
terminar.

## Qué queda fuera, y por qué

- **Las acciones del servidor y las pantallas.** No son rutas `route.ts`. Pasan por
  `getWorkspaceContext` y tienen sus pruebas propias.
- **Las políticas de fila, las clases de columna y `sensitive_data.view`.** Deciden qué filas y
  columnas ve quien ya tiene el permiso, no si entra. Las cuidan `data-access` y el motor, que sí
  están en `sensitive-routes.md`.
- **El borrador como forma de consulta** (`source: "draft"` en `run`, `estimate` y `jobs`). Las dos
  formas que se prueban son el dataset publicado y la consulta suelta. El borrador es de cada
  persona; su lectura por id ya se cruza en las rutas de `draft`.
- **`shows` en las lecturas que no muestran nombres del espacio**: cada una dice por qué en su
  receta (`showsNothing`). Son la lista de recursos de una fuente (el nombre de la tabla es fijo),
  el borrador (solo el texto de la consulta), la caché, el catálogo, la comparación, la consulta
  larga y los usos de un dataset (hoy vacíos). El historial lo exige solo a la dueña: quien tiene
  solo `query.edit` ve las suyas, sin nombre. Todas siguen cruzadas por id y sin dejar ver nada del
  otro espacio.
- **Cancelar una consulta larga que sigue en cola o corriendo.** Antes de la foto de la base la
  prueba espera a que terminen las del proceso (`localRunsIdle`), así que cancelar ve una consulta
  ya terminada. La falla de permiso de esa ruta se ve igual (responde 200, no 403). Que con una viva
  también la cancelaría sale de leer `cancelQueryJob`, no de la prueba.
- **Lo que cuidan las rutas públicas** (el secreto de tareas, la cookie del flujo del proveedor).
  Lo prueban las pruebas que nombra cada razón.

## Cómo se agrega una ruta nueva

1. Se escribe la ruta. La prueba da rojo: "no está declarada en permisos.ts".
2. Se declara en `permisos.ts` el permiso que pide, o se la suma a las públicas con su razón.
3. Se escribe su receta en `test-permisos-recetas.ts`: un pedido que vale y lo que responde. Si
   nombra un objeto que el mundo no tiene, se suma a `ID_KEYS` y a `buildWorkspace`, con la marca
   del espacio en su nombre o en sus datos. Si es una lectura o no nombra ningún id, dice `shows`,
   y entonces el mundo tiene que armar lo que lista (con `world`, si la receta no lo nombra), o
   dice por qué no muestra nada del espacio (`showsNothing`).
4. Se corre `pnpm --filter @mixto/web exec vitest run src/app/api/permisos.test.ts`.

## Para las tareas que siguen

- **F2 (páginas, widgets, filtros):** cada ruta nueva de `app/api/` entra con su línea en
  `permisos.ts` y su receta. Si una página suma un dato que limita quién entra (ver solo ciertas
  páginas), la receta lleva una persona con el permiso pero sin ese acceso, y el caso se suma a
  `checkRoute`.
- **F4 (roles a medida):** la sustitución de `findActor` se reemplaza por roles a medida de verdad,
  guardados en el espacio. La prueba sigue igual.
- **Lo que podría sumarse:** las acciones del servidor con la misma forma (una declaración y una
  prueba que las llama). Hoy no hay una lista de ellas que leer del disco.

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto (2026-11-24, otro cambio sobre `claude/arreglo-490`). Las cuatro
roturas del PR se repitieron y dan el rojo que dice. No se encontró ninguna ruta de la app que se
salte un permiso o cruce espacios. Sí tres formas de ruta rota con las que la comprobación daba
verde; cada una quedó con su arreglo y una prueba que falla sin él:

1. **Una escritura que no filtra por el espacio y no nombra ningún id.** Los pedidos aceptados no
   se comparaban con nada: solo los rechazados. Una ruta que pide su permiso y pisa filas de todos
   los espacios pasaba. Con una línea de más en `datasetUpdate` (`update dataset` sin `where`), las
   68 pruebas seguían en verde. Ahora, después del pedido que la dueña del otro espacio hace bien
   en el suyo, se compara lo guardado del primero, con la auditoría y el historial incluidos: nada
   cambia.
2. **Una lista de algo que el mundo no arma.** Una ruta nueva que lista una tabla sin filtrar por
   el espacio, con una receta sin `shows`, respondía vacía en los dos espacios y pasaba. Es el caso
   de toda lista nueva de F2. Ahora una lectura (`GET`) o una receta sin ids dice `shows` o por qué
   no (`showsNothing`); sin eso la declaración da rojo. Las 13 recetas de hoy que no muestran
   nombres dicen por qué.
3. **Dos ids ajenos que calzan entre sí, con el padre propio.** Los ids se cruzaban de a uno y
   todos juntos. Una ruta que filtra al padre y lee dos hijos solo por su id pasaba: de a uno no
   calzan entre sí, y todos juntos el padre no se encuentra. Ahora se cruzan en toda combinación
   (`crossingsOf`): con tres ids son siete pedidos, no cuatro.

`snapshot` trae ahora todas las tablas con `workspace_id`, y `changedTables` recibe las que no se
miran: la auditoría y el historial se saltan solo en los pedidos rechazados.

Lo que la revisión deja anotado y no arregla (va al informe: los menores, a sus issues):

- Lo que ve cada camino de un `either` no se comprueba. Con solo `query.edit`, el historial
  responde 200 aunque muestre las ejecuciones de todos.
- La foto de lo guardado no mira la caché (`cache_entry`, sin `workspace_id`), los archivos en
  disco ni el almacén de materialización.
- Un id cruzado que responde 500 pasa: solo se exige que no responda bien.
- Las cabeceras de la respuesta no se miran, solo el cuerpo.
- Siguen fuera las acciones del servidor (`app/w/[slug]/settings/actions.ts`: ajustes, miembros,
  invitaciones) y las pantallas con ids en la dirección. La revisión de frontera no puede dejar de
  leer esas entradas ni los servicios que solo ellas llaman.
