# 0125. Límite de peticiones en la vuelta de OIDC y en las pruebas de conexión

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo (ES-07 de la
[lista de control](../security/checklist.md)). Toca rutas sensibles:
`apps/web/src/server/auth/` (`rate-limit.ts` nuevo; `oidc.ts`, `oidc-http.ts`, `policy.ts`,
`security-log.ts`, `instance.ts`) y `apps/web/src/server/connections.ts`. Lo marcado como
propuesta no estaba pedido.

## Qué cambia de ADR anteriores

- [ADR 0015](0015-sign-in-with-an-oidc-provider.md): su "Queda abierto" de la ruta de vuelta se
  cierra aquí. El inicio del flujo quedó para después y ya está cerrado.
- [ADR 0043](0043-invalidation-prewarming-retention-and-audit.md) y la decisión 2 de otro cambio
  (el equipo, 22-nov): la auditoría de cada prueba de conexión se queda como está, y lo que evita que se
  llene es este límite. Las pruebas que corren siguen dejando su fila `connection.tested`; las
  rechazadas no dejan ninguna.
- [ADR 0121](0121-installation-services.md): su frase "otro cambio limitará los intentos"
  decía más de lo que este arreglo hace. Lo que faltaba lo cerró el
  [ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md).
- [ADR 0122](0122-security-log.md): el registro de seguridad gana dos eventos,
  `request.rate_limited` y `request.rate_limited_shared`.
- [ADR 0007](0007-authentication.md): `auth_throttle` guarda ahora dos clases de llave. Las de
  siempre (serie de fallos seguidos) no cambian.

## El problema

Dos cosas abren la red hacia afuera sin tope:

1. **La vuelta del proveedor de identidad** (`/api/auth/oidc/callback`). Con un flujo empezado, cada
   vuelta hace una consulta al proveedor. La cookie del flujo está sellada pero **no se gasta en el
   servidor**: se puede repetir durante diez minutos, y quien empieza flujos (`/start` es público)
   tiene cuantas cookies quiera.
2. **Probar una conexión** (`testConnection` y `testConnectionDraft`). El borrador abre la red hacia
   lo que escriba un administrador: con una conexión comprometida sirve para sondear puertos, y con
   `connectionId` más otro secreto, para adivinar la clave de una base ya guardada (otro cambio deja
   abierto que una base en una IP pública se alcanza escribiendo su IP, pero hace falta su clave: este
   límite es lo que acota adivinarla). Además cada prueba que corre deja una fila en `audit_log`.

## Decisión

### Dónde se cuenta: una ventana fija en `auth_throttle`

Se cuenta en la tabla `auth_throttle` de Postgres, la misma de la entrada con contraseña. Vale
igual con varias instancias y en serverless: nada vive en la memoria del proceso. **No hay
migración ni cambio de `schema.ts`.**

`countAttempt` no sirve para esto. Cuenta "fallos seguidos": mueve `last_attempt_at` en cada intento,
y la serie solo se reinicia si pasó más de `windowMs` desde el intento anterior. Quien prueba una vez
cada 14 minutos con una ventana de 15 llega al tope y se bloquea; quien va más lento que la ventana
nunca llega. Para "a lo más N por hora" no es un tope. Se agrega `countInWindow` /
`releaseInWindow` en `packages/db/src/auth-throttle.ts`:

- **Ventana fija anclada en la primera petición.** `last_attempt_at` guarda el **inicio** de la
  ventana y no se mueve mientras dure; `failures` cuenta las peticiones. Una sola instrucción
  (`insert … on conflict do update … returning`) crea la fila o toma la que existe con su candado,
  así que peticiones a la vez, de cualquier instancia, no pasan del máximo.
- **Rechazar no cuenta ni alarga.** Pasado el tope, `failures` queda en `max + 1` (la marca de que
  hubo rechazos) y no sube más. El bloqueo termina cuando cierra la ventana que abrió la primera
  petición, por muchos rechazos que lleguen: quien se pasa de largo no se encierra más tiempo, y el
  dueño legítimo siempre recupera su cupo.
- **Hora de la base, para todo.** Todas las instancias miden con `now()` de Postgres (al milisegundo,
  para que la fecha de inicio viaje a JavaScript sin perder nada): al contar, al decir cuánto falta
  (`retryAfterMs`, que resta la base) y al borrar las ventanas viejas. El reloj del proceso no entra
  en ninguna de las tres ("Cambios de la revisión", punto 1). `now` se inyecta solo en las pruebas.
- **Descontar** (`releaseInWindow`) solo toca la fila si sigue en la misma ventana (compara el inicio
  que devolvió `countInWindow`): si la ventana cerró entre medio, esa petición ya no cuenta en la
  nueva. Con rechazos hechos, descontar deja `max - 1` contadas, que es lo que corresponde.
- **Dos clases de llave en una tabla, una función que dice qué guarda cada una.** Las llaves de ventana
  se guardan con el prefijo `w:`, que ninguna llave de serie lleva: no se pueden mezclar por error.
  Solo `auth-throttle.ts` lee `last_attempt_at`, y su cabecera dice qué significa en cada clase.
- **Cada clase se limpia con su reloj.** Las ventanas se borran con `pruneWindows`, que corta con la
  hora de la base: una ventana que empezó hace más que la ventana más larga ya no cuenta para nadie.
  `pruneThrottle` (la limpieza de siempre, que llaman la entrada con contraseña y las tareas de
  fondo) sigue borrando las series de fallos con la hora de quien la llama, **ya no toca una fila de
  ventana con esa hora** y, de paso, borra las ventanas con la misma distancia (`now - before`) medida
  en la base. Hay pruebas de que no borra una vigente con la hora del proceso corrida una hora o un
  día.
- **La limpieza corre al dejar pasar una petición** (`admit`), no solo cuando alguien entra con
  contraseña: una instalación que entra solo con el proveedor nunca llegaría a la limpieza de la
  entrada. Ahí se borran solo ventanas, cortando a la ventana más larga. Las ventanas son
  **constantes** (quince minutos las vueltas, una hora las pruebas, diez minutos el flujo); solo los
  topes se configuran. Una ventana configurable más larga que el corte perdería su cuenta antes de
  cerrar.

Una ventana fija permite hasta **dos veces el tope en un instante** cruzando su borde (el final de una
y el comienzo de la siguiente). El máximo por día es el tope por las ventanas del día, sin importar el
borde.

### El orden y el descuento (`apps/web/src/server/auth/rate-limit.ts`)

Una petición pasa por una lista de reglas, de la más personal a la más compartida, y se cuentan **todas
antes de hacer lo que cuesta** (abrir la red). Si una rechaza, **lo contado antes se descuenta**: la
petición no llegó a hacerse. Así una persona ya bloqueada no le gasta cupo a lo compartido, y una llave
compartida agotada no le gasta cupo a la persona. Si la base falla en medio, se descuenta lo contado y
el error sale: la petición no corre.

**Regla de diseño: ningún cupo compartido cabe en el de una sola persona** (el compartido es mayor que
lo que una persona puede gastar de él). Una persona que agota lo suyo no deja sin salida a las demás.
La configuración lo exige: si no se cumple, la app no arranca y el error nombra la variable.

### La vuelta del proveedor

Se cuenta **después** de abrir la cookie del flujo y comparar `state` (lo que falla ahí no llega al
proveedor y no cuesta nada, así que no gasta cupo) y **antes** de `identityFrom`, que descubre y canjea.
Tres llaves, de la más compartida a la más acotada:

| Llave                                 | Cuenta                                                       | Tope de fábrica | Ventana | Descuenta lo bueno |
| ------------------------------------- | ------------------------------------------------------------ | --------------- | ------- | ------------------ |
| `o:g`                                 | las vueltas de todos que no terminaron en entrada            | 200             | 15 min  | sí                 |
| `o:a:{dirección}`                     | las de una dirección de origen (solo con `CLIENT_IP_HEADER`) | 20              | 15 min  | sí                 |
| `o:f:{sha256 de la cookie del flujo}` | cada vuelta con esa cookie                                   | 3               | 10 min  | no                 |

- **Por qué por flujo:** la cookie no se gasta en el servidor; sin esta llave se repite diez minutos y
  cada repetición llega al proveedor. Tres vueltas dejan la normal, un refresco y un reintento. La
  llave es la huella de la cookie: la cookie no queda en la tabla ni en el registro.
- **Por qué por dirección y en total, y por qué solo lo que no terminó en entrada:** una oficina entera
  detrás de una misma dirección entrando a las nueve no debe bloquearse a sí misma. Una entrada buena
  (o la que pide la contraseña, o la que vuelve a identificarse bien) **descuenta su intento** de
  estas dos llaves, igual que la dirección de la entrada con contraseña. Se cuenta antes para que
  vueltas lanzadas a la vez no pasen del tope, y se descuenta al ver el resultado.
- **Orden: global → dirección → flujo.** Las filas nuevas las acota lo que está antes: quien inventa
  flujos para llenar la tabla agota la global y no crea más.
- **Cuánto deja:** una dirección, 20 vueltas fallidas cada 15 minutos (1 920 al día). Todas juntas,
  200 cada 15 minutos (19 200 al día).
- **Qué ve la persona:** la vuelta es una navegación, no una API. Un rechazo redirige (303) a
  `/login?error=oidc_rate_limited` con su texto en es y en en ("demasiados intentos de entrada con el
  proveedor desde tu red; espera unos minutos o entra con tu correo y contraseña"), o a la cuenta con
  el aviso de siempre si el flujo era para volver a identificarse. Se borran las cookies del flujo. El
  rechazo es un `rate_limited` interno de `oidc.complete` y **no pasa por su `reject()`**, que escribe
  una línea suelta sin tope.
- **Sin `CLIENT_IP_HEADER`** no hay dirección en la que confiar y la llave de dirección no corre
  (se dice en `docs/installation.md`, junto a esa variable): detrás de un proxy, sin esa variable, el
  límite por dirección no existe. Quedan el de la cookie y el de todas. **El costo, aceptado por el equipo
  (23-nov-2026):** una sola fuente puede agotar la global y frenar la entrada con proveedor hasta
  quince minutos para todos; la entrada con contraseña sigue funcionando. El evento
  `request.rate_limited_shared` con `by: "global"` lo dice, para que quien opera sepa por qué falla la
  entrada.
  **Corregido el 24-nov-2026** (revisión de la frontera F1-5, grave 2). Lo aceptado se quedó
  corto. El freno se repite en cada ventana de quince minutos mientras dure el ataque, no una sola
  vez. Y la entrada con contraseña también se frena: la fila del hash tiene dos turnos por proceso y
  no tiene largo máximo. El equipo decidió que otro cambio es lo primero de la pasada de mantenimiento antes
  de F2, y que va siempre antes de exponer una instalación a internet.
  **Arreglado en el [ADR 0133](0133-nobody-without-an-account-blocks-both-sign-ins.md)**.

### Las pruebas de conexión

Se cuenta **después** de comprobar que quien pide administra el espacio (`assertManager`) y, para una
conexión guardada, **después** de comprobar que la conexión es de ese espacio (`findRow`): quien no
administra recibe 403 y no gasta cupo de nadie, y el número de una conexión de otro espacio no gasta
su cupo (las llaves llevan ese número). **Antes** de abrir sus secretos, resolver nada o llamar a la
fuente.

Nunca se limpia al acertar: se cuenta todo, salga bien o mal. Si un acierto limpiara la cuenta, bastaría
intercalar una prueba buena para reiniciarla.

| Llave                        | Cuenta                                                                    | Tope de fábrica | Compartida |
| ---------------------------- | ------------------------------------------------------------------------- | --------------- | ---------- |
| `ct:u:{persona}`             | **toda** prueba de la persona, guardada o borrador, en todos sus espacios | 60 por hora     | no         |
| `ct:pc:{persona}:{conexión}` | sus pruebas a una conexión guardada                                       | 20 por hora     | no         |
| `ct:c:{conexión}`            | las de todos a esa conexión                                               | 60 por hora     | sí (> 20)  |
| `cd:p:{persona}`             | sus borradores, **sin el espacio**                                        | 30 por hora     | no         |
| `cd:w:{espacio}`             | los borradores de todo el espacio                                         | 90 por hora     | sí (> 30)  |

- **Orden en una guardada:** persona → persona y conexión → conexión. **En un borrador:** persona →
  borradores de la persona → espacio.
- **Por qué hay un tope por persona que lo cubre todo (`ct:u`) (propuesta del equipo):** sin él, quien
  quiere sondear o adivinar crea una conexión guardada por destino y prueba cada una 20 veces por hora:
  `ct:pc` no acota a la persona y `cd:p` solo cuenta borradores. Con `ct:u` una persona no pasa de
  **60 pruebas por hora (1 440 al día)** entre todas sus conexiones y borradores, sea cual sea el
  número de conexiones. Se elige 60 porque cubre el uso humano con holgura (dar de alta cinco conexiones
  con cuatro intentos cada una son 20) y deja a esa persona con un sondeo máximo de 60 destinos por
  hora. Una persona con 10 conexiones guardadas no pasa de 60 llamadas por hora a las fuentes, no de 200
  (lo prueba `connection-test-limit.test.ts`, contando llamadas a una fuente de prueba).
- **Por qué `cd:p` va sin el espacio y más bajo (30 por hora, 720 al día):** el borrador es el camino
  de sondeo y de adivinar la clave de una base ya guardada (`connectionId` más otro secreto). Cambiar de
  espacio no lo evade. Una prueba guardada con su configuración fija es menos peligrosa y tiene el
  resto de los 60.
- **Quién le gasta el cupo a quién:** `ct:c` y `cd:w` los gastan todas las personas, pero cada
  persona gasta de ellos a lo más lo suyo (20 y 30), así que hace falta más de una persona para agotar
  lo compartido (tres para un espacio con los valores de fábrica). Si un espacio agota el cupo de
  borradores entre tres administradores, esperan hasta una hora; **guardar o editar una conexión no
  pide probarla**, y las pruebas de las conexiones guardadas y las de otro espacio tienen llaves
  aparte. Una persona ya bloqueada no gasta el cupo compartido (se descuenta).
- **Un rechazo no llega a la fuente, no deja fila `connection.tested` y no cambia `lastTestedAt` ni
  `lastTestOk`:** nada se probó, así que el último "ok" sigue siendo cierto. La prueba lo cuenta en
  llamadas a una fuente de prueba, no en tiempo.
- **Respuesta:** `rate_limited` (429) con `details: { reason: "connection_test_limit",
  retryAfterSeconds }` y la cabecera `Retry-After` (`errorResponse` la pone cuando un `rate_limited`
  trae `retryAfterSeconds`). **No dice qué llave se agotó**: si fue la de todos, no se entera de quién
  más prueba. La pantalla (`connection-form.tsx` y `test-saved.tsx`) muestra un texto propio con los
  minutos, no el de la clave `rate_limited` que ya existe, que habla de consultas.
- **Lo que queda sin acotar:** ver "Queda abierto".

### El registro de seguridad

Cada rechazo pasa por `SecurityLog.rateLimited` (ADR 0122), con `scope` (`oidc_callback`,
`connection_test`, `connection_draft`), `by` (la llave que se agotó), `until`, y `userId`, `workspaceId`
y `connectionId` si los hay. Nunca el correo, la cookie del flujo ni su huella, ni la clave de nadie
(el sujeto que reparte el cupo del registro no se escribe).

Dos eventos, cada uno con su tope (`SECURITY_LOG_LIMITS`, 1 línea por sujeto y 100 globales por
ventana): **`request.rate_limited`** para las llaves de una persona, una dirección o un flujo, y
**`request.rate_limited_shared`** para las compartidas (`global`, `connection`, `workspace`). Van
aparte para que una rociada de llaves personales no tape la línea que dice que se agotó lo de todos,
que es la que explica por qué falla la entrada a quien opera.

### La configuración

Solo los topes (las ventanas son constantes, ver arriba). Ninguna variable apaga el límite: el mínimo
es 1. Con varios topes sobre lo mismo manda el menor.

| Variable                                        | De fábrica | Rango                            |
| ----------------------------------------------- | ---------- | -------------------------------- |
| `OIDC_CALLBACK_MAX_PER_FLOW`                    | 3          | 1–20                             |
| `OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`        | 20         | 1–10 000                         |
| `OIDC_CALLBACK_MAX_FAILURES`                    | 200        | 1–100 000, mayor que el anterior |
| `CONNECTION_TEST_MAX_PER_PERSON`                | 60         | 1–10 000                         |
| `CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION` | 20         | 1–10 000                         |
| `CONNECTION_TEST_MAX_PER_CONNECTION`            | 60         | 1–10 000, mayor que el anterior  |
| `CONNECTION_DRAFT_MAX_PER_PERSON`               | 30         | 1–10 000                         |
| `CONNECTION_DRAFT_MAX_PER_WORKSPACE`            | 90         | 1–10 000, mayor que el anterior  |

Están en `apps/web/.env.example` y en `docs/installation.md` ([Rate limits](../installation.md#rate-limits)). Los topes son
un campo **obligatorio** de `OidcDeps` (`createOidc`) y de `ConnectionTestDeps` (`testGuard`):
olvidarlos sería quedar sin límite, y el compilador lo impide.

## Lo que se supone, y qué pasa si falla

- **Sobre el reloj del proceso, nada.** El límite se mide entero con la hora de la base: un proceso
  con la hora corrida, lo que sea, cuenta, rechaza, dice cuánto falta y limpia igual que los demás
  ("Cambios de la revisión", punto 1). Lo que sí se supone es que la hora de la base avanza: si la
  base retrocede su reloj, las ventanas abiertas duran ese tanto de más (el lado seguro).
- **Que la dirección solo es de fiar con `CLIENT_IP_HEADER` y un intermediario propio** (ya lo exige
  su documentación). Sin intermediario propio, quien escribe la cabecera inventa direcciones y evade
  la llave de dirección: quedan la del flujo (que lleva la huella de una cookie sellada, no se
  inventa) y la global.
- **Que la base responde.** Si falla al contar, la petición **no corre** (se rechaza con el error) y lo
  contado antes se descuenta. Si falla al descontar, queda la cuenta de más: el lado seguro (se
  rechaza antes de tiempo, nunca de más) y se avisa en el registro (`auth.rate_limit_release_failed`).
- **Que una cookie de flujo identifica un flujo:** lleva un `state` al azar sellado con la llave de la
  app; una cookie alterada no abre y no gasta cupo.
- **Dos instancias con topes distintos** comparten la cuenta y cada una compara con el suyo: de hecho
  manda el menor. No se pierde nada.
- **Una ventana fija permite el doble del tope cruzando su borde.** Dicho arriba; el máximo diario no
  cambia.

## Lo que no cubre (queda abierto)

- **Cambiar el secreto de una conexión guardada y abrir su catálogo o consultar con ella.**
  Cerrado el 27-dic-2026 por el [ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md):
  crear una conexión y cambiar su destino o su clave cuentan en este mismo límite.
- **El inicio del flujo** (cerrado en el [ADR 0133](0133-nobody-without-an-account-blocks-both-sign-ins.md)) (`/api/auth/oidc/start`) mintea cookies de flujo sin tope y, cuando el
  descubrimiento del proveedor falla, va al proveedor en cada petición (el fallo no se guarda).
  Cada cookie vale tres vueltas, y todas pasan por la dirección y la global.
- **Las subidas**: el tope de subidas anunciadas por persona o conexión sigue siendo de esa tarea.
- **La auditoría de las pruebas que sí corren** sigue creciendo hasta el máximo (60 por hora por
  conexión, 1 440 al día), como decidió el equipo en otro cambio.

## Pruebas de main que cambian por diseño

- `oidc.test.ts`: la prueba de "quien tiene contraseña y la olvidó…" comprobaba que `auth_throttle`
  quedaba vacía ("no se probó ninguna contraseña"). Ahora la tabla guarda también las ventanas de este
  límite, y la aserción mira solo las filas que no son de ventana (`w:`): sigue comprobando que no hay
  intentos de contraseña contados.
- Mecánicos, sin cambio de lo que comprueban: las entradas de `complete` y `finishOidcCallback` suman
  su `request` y su `address`; `createOidc` suma `limits` y `securityLog`; los armadores de
  `ConnectionDeps` de cuatro archivos suman `testGuard` (con topes que ninguna de esas pruebas toca);
  las listas de topes de `security-log.test.ts` suman los dos eventos nuevos.

## Para las tareas que siguen

- **Una llave nueva de este límite** se agrega con su regla en `rate-limit.ts` (prefijo propio, su
  ventana en `policy.ts` y sumada a `LONGEST_THROTTLE_WINDOW_MS`, que es a lo que cortan las tres
  limpiezas) y su tope en la configuración. Un
  compartido se agrega a la lista de `RATE_LIMIT_PAIRS` de `config.ts` con el personal que tiene que
  superar. La ventana no se hace configurable: la limpieza corta a la más larga.
- **Una prueba de conexión, una consulta o una carga nueva** que abra la red hacia lo que escribe quien
  administra pasa por una guarda como `ConnectionTestGuard`, después del permiso y antes de la red. Otro
  cambio se cerró de otra forma: cobrando al escribir el destino o la clave (ADR 0244).
- **Otro cambio** limita el inicio del flujo con las mismas llaves de dirección y global, o con las suyas.
- **Otro cambio** (tope de subidas y consultas por persona) puede usar `countInWindow` en vez de armar
  otro contador.
- **Las llaves de ventana no se leen fuera de `auth-throttle.ts`.** Quien necesite saber si una llave
  está agotada llama a `countInWindow`, que cuenta; no a `throttleState`, que mira otra clase de llave.
- **Nada de este límite compara una hora de la base con la del proceso.** Quien necesite cuánto
  falta usa `retryAfterMs`; quien necesite limpiar, `pruneWindows`. Restar `until` de `new Date()`
  vuelve a meter el reloj del proceso.

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto, el 23-nov-2026 (PR de revisión sobre `claude/arreglo-161`). No
pasaba sin graves: tres, los tres de mantenimiento. Dos se arreglaron, cada uno con una prueba que
falla sin el arreglo; el tercero es de diseño y queda abierto con su propuesta. La vara fue la
promesa del encargo (cinco frases y los cuatro cambios de la propuesta); otro pendiente no tiene
comentarios con otra. Codex no revisó la punta (falló por el límite de uso de la cuenta).

1. **Un proceso con el reloj adelantado dejaba el límite sin efecto, para toda la instalación (de
   mantenimiento: un parche donde cabía lo robusto).** Las ventanas se contaban con la hora de la
   base, pero las tres limpiezas las borraban comparando con la hora del proceso: la de `admit`
   (con cinco minutos de margen), la de la entrada con contraseña (`throttle.ts`, sin margen) y la
   de las tareas de fondo. El PR lo decía como supuesto ("no se desvía más de cinco minutos") y
   decía que, si fallaba, "el límite se afloja para esa llave". Medido, era más que eso: con el
   reloj de una instancia adelantado 70 minutos (una hora mal puesta en el servidor alcanza),
   **cada petición que esa instancia dejaba pasar borraba todas las ventanas de la tabla**, la suya
   recién contada y las de las demás instancias. Ninguna llave llegaba nunca a su tope: la tercera
   prueba con tope 2 pasaba, y la cuarta, y todas. Con diez minutos de adelanto, por la misma
   resta, una ventana de una hora se borraba a los 55 (esto sale de la cuenta, no se midió). Además,
   `retryAfterSeconds` restaba `until` (hora de la base) de la hora del proceso: medido, con el
   reloj adelantado 70 minutos mandaba a esperar un segundo, y atrasado 70, más de dos horas. El
   supuesto no hacía falta. Ahora:
   - `pruneWindows(db, olderThanMs)` borra las ventanas con la hora de la base, y es lo único que
     las borra. `admit` la llama al dejar pasar una petición; el margen de cinco minutos
     (`THROTTLE_PRUNE_MARGIN_MS`) se fue, porque ya no hay dos relojes que conciliar.
   - `pruneThrottle` no toca una fila `w:` con la hora de quien la llama. Sigue borrando las series
     como en main y, de paso, llama a `pruneWindows` con la distancia `now - before`. Así
     `throttle.ts` y las tareas de fondo quedan como en main y siguen limpiando la tabla entera.
   - `countInWindow` devuelve `retryAfterMs`, restado en la base en la misma instrucción que
     cuenta; `admit` lo usa para `retryAfterSeconds` y para `Retry-After`.
   - Pruebas: `apps/web/src/server/auth/rate-limit-clock.test.ts` corre `admit` como en la app (sin
     inyectar la hora) con el reloj del proceso adelantado diez minutos, setenta y un día, y atrasado
     setenta: el tope se cumple, la espera es la que falta, y ni `admit` ni `pruneThrottle` borran
     una ventana vigente. Con el código del PR fallan 10 de sus 17. En
     `packages/db/src/auth-throttle.test.ts`, lo mismo sobre `pruneThrottle` y `pruneWindows`.
   - Una prueba del PR cambió por diseño: "una ventana que cerró hace un momento no se borra por un
     reloj corrido unos minutos" (`rate-limit.test.ts`) probaba el margen. Ahora comprueba lo
     contrario, que es lo correcto sin margen: la que cerró hace dos minutos se borra y la que sigue
     abierta no. Dos aserciones de `auth-throttle.test.ts` suman `retryAfterMs`, y la prueba de la
     limpieza de ventanas llama a `pruneWindows`.

2. **Un texto libre de quien pide llegaba al registro de seguridad (de mantenimiento: rompe la
   lista cerrada de campos del ADR 0122).** El `connectionId` de un borrador es cualquier texto
   (`apps/web/src/lib/connection-api.ts:82`, `z.string()` sin forma ni tope), y la guarda lo pasaba
   tal cual al evento del rechazo (`connection-test-limit.ts`). Reproducido: con el tope agotado,
   un borrador con 5 000 letras en ese campo dejaba una línea `request.rate_limited` de 5 330
   caracteres con el texto entero. El ADR 0122 dice que `action` y `reason` pasan solo con forma
   de código, para que un texto libre no llegue al registro; este campo entraba sin esa regla.
   Ahora `SecurityLog.rateLimited` (el único punto que escribe el evento) anota `connectionId` solo
   si tiene forma de identificador, y la guarda toma del borrador campo por campo en vez de copiarlo
   entero (traía la configuración con sus secretos, aunque no se escribía). Prueba:
   `connection-test-limit.test.ts`, "el número de conexión que escribe quien pide un borrador no
   llega al registro si es texto libre" (falla sin el arreglo); el número de una conexión de verdad
   sigue quedando anotado.

3. **Quien gasta el cupo de borradores de un espacio no deja rastro (de mantenimiento; de diseño,
   no se arregla aquí).** La promesa dice que nadie le gasta el cupo a otra persona sin dejar
   rastro. Se cumple en las pruebas guardadas (cada una deja su fila `connection.tested`) y en la
   vuelta (cada fallo deja `auth.oidc.rejected`). En los borradores no: `testConnectionDraft` no
   anota nada (`connections.ts:936`) y el registro de seguridad anota solo a quien fue rechazado.
   Reproducido con los topes de la prueba (4 por persona, 7 por espacio): Ana gasta 4, Beto 3 y
   Carla sale rechazada; en todo el registro y en la auditoría del espacio queda una sola línea,
   `request.rate_limited_shared` con el `userId` de Carla. Nada nombra a Ana ni a Beto. Con los
   topes de fábrica son tres personas con 30 borradores cada una, y la cuarta espera hasta una
   hora (puede guardar y probar la guardada, que tiene otra llave). **Propuesta:** una fila de
   auditoría `connection.draft_tested` por cada borrador que corre, con quién y con qué conector, y
   con la conexión si es una guardada con otros datos; sin la configuración. El límite ya la acota
   (90 por hora por espacio). Es una acción de auditoría nueva, con su texto en los dos idiomas
   (las claves de idioma son hoy de otra tarea), y cambia lo que otro cambio dejó decidido sobre qué se
   audita: lo decide el equipo.

**De mantenimiento, de la clase de otro cambio, que su texto no cubre** (cerrado el 27-dic-2026 por el
[ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md), que cuenta crear cada conexión). Crear una conexión por destino y
abrir su catálogo (`refreshCatalog`, `apps/web/src/server/catalog.ts:451`), su vista previa o una
consulta abre la red hacia lo que escribió quien administra sin pasar por este límite. Reproducido:
con tope de 6 pruebas por persona, 25 conexiones nuevas con 25 destinos distintos y un
`refreshCatalog` a cada una dan 25 llamadas a `open` de la fuente de prueba, sin un rechazo. Otro
cambio habla solo de "cambiar el secreto de una conexión guardada"; y este ADR dice (línea 165) que
una persona queda "con un sondeo máximo de 60 destinos por hora", que por ese camino no es cierto.
No se arregla aquí: pide una guarda en el catálogo, la carga de recursos y las consultas (estas
últimas son hoy de otra tarea). Que otro cambio lo cubra con el mismo tope por persona.

**Nota del 27-dic-2026:** ya está cerrado, cobrando al escribir el destino o la clave
([ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md)).

**Lo que se comprobó y se sostiene.** Con dos pools a la vez sobre el último cupo pasa una sola,
también cruzando contar con descontar y con limpiar (dos conexiones de verdad a la base; no dos
procesos de Node, porque el candado es de la fila en Postgres). El orden de la guarda: rota a
propósito antes del permiso, antes de comprobar que la conexión es del espacio y sin guarda en el
borrador, da rojo en `connection-test-limit.test.ts`; la vuelta de OIDC con el límite sin efecto, en
`oidc.test.ts`. No hay otro camino a `connector.test` que las dos rutas. Las llaves de serie empiezan
con `e:`, `a:`, `r:` y `pr:`: ninguna con `w:`, así que la aserción de `oidc.test.ts`
que mira solo lo que no es `w:` no puede esconder un intento de contraseña. Una variable vacía o con
espacios cae al valor de fábrica antes de la regla "compartido mayor que personal", que entonces sí
compara. La cookie del flujo no admite otra forma de escribirse (la caja exige una sola), así que
su huella no se esquiva reescribiéndola. `throttle.ts` no cambia, y `LONGEST_THROTTLE_WINDOW_MS`
ya valía una hora en main.

**La entrada con proveedor se puede frenar desde afuera mientras dure el ataque, no "hasta quince
minutos".** No es un grave de la fase porque nadie queda sin entrada: toda cuenta nace con contraseña
(`createUserWithPassword` es lo único que crea cuentas, desde el primer arranque y la invitación),
así que la entrada con contraseña y la recuperación siguen. Pero el costo que el equipo aceptó está
escrito más chico de lo que es, y lo decide él: la llave de todos se vuelve a llenar apenas abre
cada ventana, con 200 vueltas falsas cada 15 minutos (una cada 4,5 segundos), desde una sola fuente
sin `CLIENT_IP_HEADER` y desde diez direcciones con ella. Sale de la cuenta de la ventana fija y de
la prueba del PR "el tope de todos se agota entre varias direcciones" (`oidc.test.ts`), donde una
dirección nueva sale rechazada sin haber gastado nada. Es el menor 1.

**Menores, para un issue** (no se arreglan en esta revisión). Donde dice "leído" no se corrió una
reproducción: sale de leer el código.

1. **"Hasta quince minutos".** Este ADR ("La vuelta del proveedor", último punto) y
   `docs/installation.md:281` dicen que agotar la llave de todos frena la entrada con proveedor
   "hasta quince minutos". Es por ventana y se repite mientras dure el ataque (arriba). Y con
   `CLIENT_IP_HEADER` no alcanza con "cada dirección gasta solo lo suyo" (`installation.md:283`):
   diez direcciones la agotan. Lo que lo resolvería de fondo es que un navegador que ya entró con
   el proveedor no dependa de la llave de todos (una cookie de dispositivo firmada), o lo que
   decida otro cambio.
2. **La línea de cada vuelta fallida no dice de dónde vino.** `auth.oidc.rejected`
   (`apps/web/src/server/auth/oidc.ts:594`) no lleva la dirección ni el número de la petición,
   aunque `complete` ya los recibe: se sabe que hubo fallos que gastaron la llave de todos, no de
   quién. Leído.
3. **Los eventos de las pruebas de conexión no llevan la ruta ni la dirección.** `getConnectionDeps`
   (`apps/web/src/server/connectors.ts:96`) arma el registro solo con el número de la petición.
   Leído; se ve en las líneas de `connection-test-limit.test.ts`.
4. **Con `CLIENT_IP_HEADER` puesto, una vuelta que llega sin dirección se salta esa llave sin
   avisar** (`apps/web/src/server/auth/rate-limit.ts:199`). La entrada con contraseña avisa con
   `auth.address_unresolved` (`throttle.ts:111`). Leído.
5. **Una ráfaga desde lo ya bloqueado ocupa por un momento cupos de todos.** La vuelta cuenta
   primero la llave de todos (`rate-limit.ts:185-218`) y la descuenta si después rechaza la
   dirección o el flujo. Con 200 peticiones a la vez desde una dirección o una cookie ya
   bloqueadas, una vuelta legítima puede salir rechazada "por la global" sin que haya 200 fallos
   contados. Hace falta una ráfaga sostenida; el orden se eligió para acotar las filas nuevas.
   Leído.
6. **Dos instancias con topes distintos pierden cuenta al descontar.** "Manda el menor, no se
   pierde nada" no vale en `releaseInWindow` (`packages/db/src/auth-throttle.ts:249`): la del tope
   menor ve la cuenta de la otra como "pasada del tope" y la deja en `max - 1`. Solo durante un
   despliegue con topes cambiados. Leído.
7. **El aviso dice "desde tu red" también cuando se agotó la llave de todos**
   (`apps/web/messages/es.json:506` y su par en `en.json`). Leído.
8. **El borrador gasta cupo antes de validar el conector y sus campos**
   (`apps/web/src/server/connections.ts:946`): un formulario mal llenado cuenta igual que una prueba
   que salió a la red. Leído.
9. **`OIDC_CALLBACK_MAX_PER_FLOW` puede quedar por encima de `OIDC_CALLBACK_MAX_FAILURES`**
   (`packages/core/src/config.ts:232` y `:419`): la regla "ningún compartido cabe en lo de uno" no
   mira ese par. Leído.
10. **La fila SR-07 del recorrido de seguridad** (el registro interno) la cambió este PR. Está dicho en el PR, pero no es de su issue.
