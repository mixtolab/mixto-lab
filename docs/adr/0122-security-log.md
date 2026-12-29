# 0122. Registro de seguridad: entradas, salidas, intentos fallidos y permisos negados

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo (SR-07 de la
[lista de control](../security/checklist.md)). Toca rutas sensibles:
`apps/web/src/server/auth/` (`service.ts`, `throttle.ts`, `auth.ts`, `instance.ts`, `policy.ts`, y
`security-log.ts` y `denied.ts` nuevos). Lo marcado como propuesta no estaba pedido.

## Qué cambia de ADR anteriores

- [ADR 0003](0003-configuration-errors-and-logging.md): el registro técnico gana cuatro eventos y un
  límite de volumen para los de seguridad. El formato (una línea JSON, secretos tapados por
  `redact`) no cambia.
- [ADR 0011](0011-audit-log.md): no cambia. Aquí se dice por qué ninguno de estos eventos va a
  `audit_log`.
- [ADR 0007](0007-authentication.md): el bloqueo (`auth.sign_in_blocked`) y el aviso de dirección
  sin resolver (`auth.address_unresolved`) ya no dejan una línea por petición: pasan por el límite
  de este ADR (el segundo, desde la revisión). Topes, llaves y respuestas del límite de intentos no
  cambian.

## Decisión

### Los eventos

Cuatro eventos nuevos en el registro técnico. Los de antes (`auth.sign_in_blocked`,
`auth.oidc.signed_in`, `auth.oidc.rejected`, `request.cross_site_rejected`,
`jobs.tick_unauthorized`, …) conservan su nombre.

| Evento                | Nivel | Cuándo                                                                                                                                                                                          |
| --------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.signed_in`      | info  | Entró una persona: con contraseña (`method: password`) o con una sesión abierta sin contraseña (`method: session_start`: primer arranque, invitación, vuelta del proveedor).                    |
| `auth.signed_out`     | info  | Salió una persona con sesión. Salir sin sesión no es una salida.                                                                                                                                |
| `auth.sign_in_failed` | warn  | Un intento con contraseña que no entró (`invalid_credentials`), o una entrada que la librería dio por buena pero que dejó de valer porque la contraseña cambió a la vez (`session_superseded`). |
| `authz.denied`        | warn  | Un permiso negado: un `403` de una ruta (`via: api`), de una acción del servidor (`via: action`) o la pantalla de "sin permiso" (`via: page`).                                                  |

Campos: `userId` (el id de la cuenta; nunca el correo), `workspaceId` y `slug` (solo en
`authz.denied`: una entrada o un fallo no son de un espacio), `action` y `reason` (el permiso y el
motivo de la decisión), `httpMethod` (el de la petición), `route`, `requestId` y `address`. La dirección sale solo si la
instalación dijo de qué cabecera sale (`CLIENT_IP_HEADER`), igual que en la auditoría y el límite
de intentos: sin eso cualquiera la inventa. En `auth.sign_in_failed`, `known` dice si el correo
escrito tenía cuenta; si la tiene, va su `userId`.

**Para contar todas las entradas se mira `auth.signed_in`.** `auth.oidc.signed_in` sigue existiendo
y lleva algo que aquel no (`linked`), pero cada entrada con el proveedor deja las dos: una por la
vuelta del proveedor, otra porque se abrió la sesión. No es un error contarlas aparte.

### Nunca un secreto (la regla y su prueba)

- **Lista cerrada de campos.** Cada evento se arma con los campos de arriba y nada más. No se vuelca
  la petición, ni el cuerpo, ni las cabeceras, ni `error.message`. `action` y `reason` pasan solo si
  tienen forma de código (letras, números y `._:-`, hasta 80): un texto libre en los detalles de un
  error no llega al registro.
- **El correo que escribe quien falla no se anota, ni su huella.** Una huella sin sal de un secreto
  pegado por error en ese campo se adivina fuera de línea. En su lugar se busca la cuenta por correo
  (siempre, exista o no) y solo se anota su `userId` si existe. Un fallo con un correo que no existe
  dice `known: false` y nada más.
- **La ruta**: sin parámetros de la dirección; las rutas de un solo uso (`/invite/…`,
  `/reset-password/…`) con su token tapado (`pathForLog`); y un segmento que no tiene forma de
  identificador o de nombre (largo o con signos) se reemplaza por `[x]`. El resto sigue pasando por
  `redact`. Lo que queda: un segmento corto de letras y números que alguien escriba en una dirección
  se anota. Solo se anota si la persona es miembro del espacio (si no, es un `404` y no hay evento).
- **Pruebas**: en `security-events.test.ts` una contraseña pegada en el campo del correo, la
  contraseña, el token de la sesión y el correo nunca aparecen en el registro, ni su `sha256`; en
  `security-denied.test.ts` el cuerpo, la cookie, la cabecera de autorización y los parámetros de la
  dirección tampoco; en `security-log.test.ts` un error con detalles de texto libre.

### Dónde nacen: un solo punto por evento

- `auth.signed_in`, `auth.sign_in_failed`, `auth.signed_out`: en `service.ts`, no en el gancho de la
  librería. La librería ve una entrada buena que `stillValid` puede invalidar después; el servicio
  ve el resultado final. La librería no se publica (no hay `/api/auth`), así que toda entrada y toda
  salida pasan por el servicio. Entrar con el proveedor pide la contraseña por el mismo
  `signIn` (`confirmLink`) o abre sesión por `startSession`: sin duplicar.
- `auth.sign_in_blocked`: sigue naciendo en el límite de intentos (`throttle.ts`), pero ahora pasa
  por el mismo registro y su tope.
- `authz.denied`: donde el `403` **se vuelve respuesta o aviso**, no donde se lanza (`core` lanza
  `forbidden` desde diez sitios, y algunos los captura el propio servicio y los trata: serían
  falsos `403`). Tres fronteras, una función: `SecurityLog.registerDenied` marca el error y, si el
  mismo error pasa por dos fronteras, queda una sola línea.
  - Las rutas de la API: `handleApi`, en `api.ts`.
  - Las acciones del servidor: `registerActionDenied` (`denied.ts`), llamada desde el mapeo de
    errores de las acciones de ajustes y desde la acción de aceptar una invitación.
  - Las pantallas: el componente `Forbidden` es el único lugar donde se dibuja "sin permiso" y
    anota antes de dibujar. Cada página le pasa `ctx` y el `permission` que faltó. No se anota en
    `ctx.allowed`, porque también lo usa el menú para ocultar entradas, y eso no es un permiso
    negado. Una página que se dibuja dos veces en la misma petición anota una.
> **Nota del 2026-11-26 (ADR 0162).** Hay una cuarta frontera: `runComparedQuery`
> (`query-compare.ts`) devuelve un `403` como aviso de una forma dentro de una respuesta que sí llega,
> y eso no pasa por `handleApi`. Lo anota ahí, con la razón del problema, una línea por razón y por
> pedido, y con `via: api`.

- **La prueba guarda** (`security-log.guard.test.ts`) falla si: un nombre de evento se escribe fuera
  de `security-log.ts` y `policy.ts`; un archivo trata un `"forbidden"` sin llamar a `registerDenied`;
  una ruta de la API de un espacio no usa `handleApi`; `errorResponse` se llama desde otro archivo;
  una ruta fuera de la API de un espacio devuelve un `403` por su cuenta; se escribe la clave de
  idioma de "sin permiso" fuera de `Forbidden`; o una página usa `<Forbidden />` sin `ctx` y
  `permission`.

### El volumen

Quien prueba miles de contraseñas o tantea miles de rutas generaría miles de líneas. El límite es
**por proceso y en memoria**, sin tabla ni escrituras a la base en el camino caliente de quien ataca
(`SECURITY_LOG_LIMITS` en `policy.ts`, constantes, no configuración):

- Por evento, en ventanas de 60 s: cada sujeto (el `userId`; si no hay, la dirección; si no, un
  sujeto común) tiene un cupo de líneas con detalle (10; para `auth.sign_in_blocked`, 1), y el
  evento tiene un tope global (200; 1000 para las entradas y salidas; 100 para los bloqueos).
- Cada evento tiene el suyo: una rociada de uno no gasta el cupo de los demás.
- Lo que pasa del tope no se escribe: se cuenta. La primera línea suprimida de la ventana deja una
  línea `security_log.limited` (qué evento, por qué cupo y cuánto vale); al cerrar la ventana sale
  **una** línea `security_log.summary` con cuántas se escribieron y cuántas se suprimieron, por
  sujeto y por tope global. El resumen sale con el siguiente evento de ese nombre o, si no llega
  ninguno, con un reloj que no mantiene vivo el proceso.
- La memoria no crece con quien tantea: se recuerdan hasta 10 000 sujetos por ventana; los demás
  comparten una cubeta común con su propio cupo.

**Lo que esto no da, dicho claro:**

- **Una rociada que llena el tope global de un evento tapa el detalle de los demás sujetos de ese
  evento en esa ventana.** Quedan contados (el resumen dice cuántos), no detallados. Para no perder
  el rastro de una cuenta concreta, el bloqueo por intentos (`auth.sign_in_blocked`) y las entradas
  tienen su propio tope, y el límite por correo y por dirección de la entrada (10 y 30 en 15 minutos)
  acota los fallos por cuenta: los cinco intentos por debajo del bloqueo de una cuenta caen dentro
  del cupo de su sujeto. Pero con una rociada de miles de correos desde direcciones distintas, el
  intento de otra persona en esa ventana queda contado y no detallado. Es la elección: acotar el
  disco por encima de detallar todo.
- **El tope es por proceso.** Con varios procesos, el máximo de líneas por ventana es el tope por el
  número de procesos. Es un acotado, no una exactitud.
- **El resumen de la última ventana puede no escribirse** si el proceso muere antes de que se cierre.
  La línea `security_log.limited` ya dejó dicho que se empezó a limitar.

### `audit_log`: ninguno

- `audit_log` es una fila por **cambio**, escrita en la misma transacción que el cambio, con lista
  cerrada de acciones, por espacio, y la ve quien tiene `audit.view` (ADR 0011). Una entrada, una
  salida o un `403` no cambian nada.
- Una entrada y un fallo con un correo desconocido no pertenecen a ningún espacio.
- La tabla es solo de agregar (los disparadores impiden borrar y podar). Miles de filas de quien
  prueba contraseñas llenarían una tabla que no se puede limpiar y que ve el administrador.
- Los avisos de seguridad de F4 (S8) leerán del registro técnico o decidirán su propia tabla, con su
  retención.

### Lo que no entra

- **Los `404`** de quien no es miembro de un espacio: no se confirma que exista, y tampoco se anota.
- **Las pruebas de quién se es** desde una sesión abierta (la contraseña al volver a identificarse o
  al cambiarla) y los intentos de recuperar la contraseña no son entradas: quedan como están.
- **`auth.address_unresolved`** (la instalación pidió limitar por dirección y la petición no la
  trae) quedaba una vez por petición, sin tope. La revisión lo pasó por el mismo límite (ver
  "Cambios de la revisión", punto 3).

## Pruebas de main que cambian por diseño

Ninguna. El bloqueo (`auth.sign_in_blocked`) ya no escribe una línea por cada petición bloqueada,
sino una por cuenta y ventana más el resumen; la prueba de main que busca esa línea sigue pasando
(la primera sale). Las pruebas de main que construyen `createAuthService(auth, db)` o
`createAuth({...})` sin el registro siguen igual: crean uno propio. Las 1838 pruebas del paquete
`web`, con las de main sin tocar, pasan.

## Para las tareas que siguen

- **Otro cambio** (límite de intentos en la vuelta del proveedor y al probar conexiones) toca
  `auth/` y probablemente `throttle.ts`: un bloqueo nuevo se anota con
  `securityLog.signInBlocked` (no con `logger.warn`), con su sujeto, y suma su tope a
  `SECURITY_LOG_LIMITS` si es un evento nuevo. Un fallo nuevo de entrada se anota con
  `signInFailed`.
- **Un 403 nuevo** no necesita nada si pasa por `handleApi`, por el mapeo de errores de una acción
  que llame a `registerActionDenied` o por `<Forbidden ctx permission>`. La prueba guarda avisa si
  se trata un `403` en un archivo sin pasar por ahí.
- **Los avisos de seguridad de F4 (S8)** parten de `auth.signed_in`, `auth.sign_in_failed`,
  `auth.sign_in_blocked` y `authz.denied`, y de `security_log.summary` para saber cuánto no se
  detalló.
- **Un evento de seguridad nuevo** se suma a `SECURITY_LOG_LIMITS` y a `SecurityLog`; nada se
  escribe con `logger.warn` suelto.

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto, el 23-nov-2026 (PR de revisión sobre `claude/arreglo-162`). No
pasaba sin graves: tres, los tres arreglados, cada uno con una prueba que falla sin el arreglo. La
vara fue la promesa del encargo (seis frases); otro pendiente no tiene comentarios con otra.

1. **Una salida que no cerró la sesión quedaba anotada como salida (de mantenimiento).** `signOut`
   leía la sesión, llamaba a la librería y anotaba `auth.signed_out` si la lectura había
   encontrado a alguien. La librería atrapa el error de su borrado y sigue como si hubiera salido
   bien, así que con una base que lee pero no borra quedaba la línea de salida y la sesión
   viva. Reproducido con un disparador que rechaza el borrado en `session`. Ahora, después de la
   librería, el servicio mira en la base si la fila de ese token sigue: se anota solo si ya no
   está, y si no se puede saber (la base no responde) no se anota. **Lo que no cambia aquí:** la
   respuesta a la persona (sigue recibiendo el 303 y la cookie borrada) y sus textos son de otro cambio.
   (Cerrado después por el [ADR 0245](0245-without-deleting-the-session-there-is-no-sign-out.md): si el borrado
   falla, no hay cookie borrada ni salida, y la persona lo ve.)
   Mientras tanto, de una salida que no cerró queda la línea `auth.library` con el error del
   borrado, no un evento propio. Dos salidas a la vez con la misma cookie pueden dejar dos líneas:
   las dos pidieron salir con una sesión válida y las dos terminaron con la sesión cerrada.
2. **Repetir el `x-request-id` servía para esconderse (de la fase: un 403 que no deja evento).**
   Para no anotar dos veces una pantalla dibujada dos veces en la misma petición, `denied`
   recordaba `requestId|ruta|permiso` y descartaba lo repetido **sin contarlo**. Pero `proxy.ts`
   conserva el `x-request-id` que mande quien pide. Con un identificador fijo, quien tantea una
   pantalla 25 veces dejaba una línea y ningún resumen; y la llave no llevaba a la persona: otra
   persona con el mismo identificador, ruta y permiso no dejaba ninguna línea. Ahora el descarte
   vive en `registerPageDenied` (`denied.ts`) y su llave es el objeto de cabeceras que el marco
   entrega, uno solo por petición y que nadie de afuera elige (se guarda en un `WeakMap`: se va
   con la petición, sin memoria que acotar). `SecurityLog.denied` ya no descarta nada: lo que no se
   escribe pasó del cupo y queda contado. **Suposición, en sus dos direcciones:** el marco
   entrega un objeto de cabeceras por petición, el mismo en toda ella y distinto entre peticiones
   (Next 16.4.6: `createRequestStore` lo arma una vez por petición y `headers()` resuelve siempre a
   ese; leído en su código). Si dejara de ser el mismo dentro de una petición, una pantalla
   dibujada dos veces se anotaría dos veces, que pasan por el cupo: no se pierde nada. Si dos
   peticiones llegaran a compartirlo, la segunda negación igual de la misma persona se descartaría
   sin contar, que es la falla de este punto: al subir de versión del marco hay que volver a
   mirarlo. En los recorridos, contra el servidor de verdad, la visita de quien no puede ver
   miembros dejó una sola línea.
3. **Quien prueba miles de contraseñas seguía dejando una línea por intento (de mantenimiento).**
   El tope de `auth.sign_in_failed` no acotaba el registro: por cada intento fallido la librería
   escribe su propia línea (`auth.library`, "User not found" o "Invalid password", nivel `warn`),
   sin tope, y con `CLIENT_IP_HEADER` puesta y sin la cabecera en la petición salía además
   `auth.address_unresolved`. Medido: 305 intentos, 626 líneas. Los dos pasan ahora por
   `SecurityLog`, con su fila en `SECURITY_LOG_LIMITS`: `auth.library` con un cupo por mensaje
   (10 por ventana; 100 en total; la llave es el comienzo del mensaje, hasta 120 caracteres) y
   `auth.address_unresolved` con un solo cupo común (10). Lo suprimido sale en
   `security_log.summary`, como lo demás. Los mismos 305 intentos dejan 43 líneas. `throttle.ts`
   ya no recibe el `logger`: todo lo que escribe va por `SecurityLog`. Topes, llaves y respuestas
   del límite de intentos no cambian. **Prueba de main:** ninguna cambia. La de `auth.test.ts` que
   cuenta diez avisos de dirección en diez peticiones sigue pasando porque el cupo es diez; si
   alguien baja ese cupo, esa prueba cambia por diseño y hay que declararlo.

Comprobado sin hallazgo: la búsqueda de la cuenta al fallar hace la misma consulta exista o no el
correo, y la respuesta es la misma; la cabecera de dirección pasa por la regla de la librería, que
solo deja direcciones bien formadas (un texto armado no llega al campo `address` ni a la llave del
cupo); `throttle.ts` conserva topes, llaves y respuestas; las páginas de conexiones y de datasets
vuelven a pedir el mismo permiso que ya miraron, así que solo alcanzan un `forbidden` si el permiso
cambia entre dos lecturas; y la cola revisa al aceptar lo mismo que al correr.

Queda abierto (menores y lo que no es de esta tarea; el orquestador los vuelve issue):

- Cerrado después: `request.cross_site_rejected` (el `403` de `proxy.ts`) pasa por `SecurityLog`,
  con un solo cupo de 20 líneas por ventana para todos los orígenes, y la cabecera `Origin` se corta
  en 200 caracteres.
- Con `LOG_LEVEL=warn` las entradas y las salidas (nivel `info`) no se escriben, y el límite las
  cuenta igual como escritas.
- El resumen lo cierra un reloj que mira la hora de la máquina: si esa hora retrocede dentro de la
  ventana, el reloj no la cierra y el resumen espera al siguiente evento de seguridad.
- Una entrada correcta cuya sesión se cerró antes de quedar vigente se anota como
  `invalid_credentials`, no como `session_superseded`.
- Si la relectura de la contraseña falla después de que la librería abrió la sesión, la entrada
  lanza y no queda `auth.signed_in` (no reproducido).
- `auth.previous_session_closed`, `auth.sessions_evicted` y `auth.password_rehashed` salen una por
  entrada, sin tope: los alcanza solo quien tiene una contraseña válida.
- La ruta de un `authz.denied` de una acción es la dirección a la que se mandó el envío, que elige
  quien llama (dentro de lo que deja `routeForLog`); lo que identifica lo negado es `action`.
- La prueba guarda se esquiva con un `"use server"` que no esté al comienzo del archivo (tras un
  comentario o dentro de una función), con un `status === 403` escrito a mano o desde
  `components/` y `lib/`. Hoy nada se escapa por ahí.
- De las pruebas nuevas, cuatro de la guarda pasan también con el código de main (lo dice la
  compuerta: 50 nuevas, 46 fallan con main): cuidan algo que ya se cumplía.
- Lo que el PR ya dejaba abierto sigue igual: el trabajo de la cola que falla con `forbidden` al
  correr (`query-jobs.ts`), un `403` que lance una página sin pasar por `<Forbidden>` y los `404`
  de quien no es miembro.
