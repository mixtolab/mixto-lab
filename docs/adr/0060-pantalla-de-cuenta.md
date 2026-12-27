# 0060. Pantalla de cuenta: contraseña, sesiones abiertas y cierre por un administrador

Fecha: 2026-11-20. Estado: aceptada, revisada. Arreglo (SA-03 y SA-15 de la
[lista de control](../seguridad/lista-de-control.md)). Toca rutas sensibles:
`apps/web/src/server/auth/` (`account.ts`, nuevo; `users.ts`, `password-reset.ts`, `paths.ts`,
`reset-mail.ts` y la prueba `reset-mail.test.ts`) y `apps/web/src/server/members.ts`. Lo marcado
como propuesta no estaba pedido. Lo que cambió la revisión está al final, en "Cambios de la
revisión". Desde el [ADR 0112](0112-vida-maxima-tope-y-la-sesion-anterior.md), cambiar la
contraseña le da un token nuevo a la sesión que la cambia (el token sale de `account.ts` solo hacia
quien pone la cookie), y la lista de sesiones no muestra las que pasaron la vida máxima. Desde su
revisión, si una entrada es reciente (SA-15) lo dice la base con su hora, que es la que pone la
hora de apertura de la sesión, y no el reloj de la app. Desde el
[ADR 0117](0117-volver-a-identificarse-antes-de-ver-y-cerrar-sesiones.md), ver y cerrar las sesiones
propias piden volver a identificarse (con la contraseña o con el proveedor), entrar no cuenta, ya
no hay "entrada reciente", y la contraseña actual se prueba contra un límite de intentos de la
sesión, no el de la entrada.

## Qué cambia de ADR anteriores

- [ADR 0007](0007-autenticacion.md), "Queda abierto": las pantallas de cuenta (cambiar la
  contraseña y cerrar las otras sesiones) quedan hechas aquí.
- `revokeUserSessions` (ADR 0007) sigue cerrando todas las sesiones de una persona, y ahora dice
  cuántas cerró y las toma con candado en un orden fijo (ver "El orden de los candados").
- Usar un enlace de contraseña ([ADR 0020](0020-recuperacion-de-contrasena.md)) cierra las
  sesiones con esa misma pieza. Lo demás del enlace no cambia.

## Qué faltaba

El plan de F0 ponía una pantalla `/account` con nombre, contraseña, sesiones abiertas e idioma
personal (el registro interno), y no se construyó. Una persona con sesión no podía cambiar su
contraseña ni ver o cerrar sus sesiones. Un administrador solo podía cortarle el acceso a alguien
quitándolo del espacio. Escenario del issue: a una persona le roban el portátil y no puede cerrar
esa sesión desde otro equipo.

## Decisión

### La pantalla

- **`/account`** (`ACCOUNT_PATH` en `server/auth/paths.ts`), fuera de los espacios: la cuenta es
  una sola para toda la instalación. Usa el tema de la instalación, como las otras pantallas que no
  son de un espacio (ADR 0008). Sin sesión, lleva a entrar y vuelve aquí.
- **Se llega desde el menú de la cuenta**, con la opción "Cuenta" (la clave `shell.account`
  existía sin uso). El enlace lleva `?from=` con el espacio del que se viene, y "Volver" lleva
  ahí. Ese valor pasa por `safeReturnPath`: solo puede ser una ruta de esta misma app.
- **Cuatro partes:** los datos (nombre y correo, solo para leer), el idioma, la contraseña y las
  sesiones abiertas. También tiene el botón de salir: fuera de un espacio no está el menú de la
  cuenta.
- **Las fechas van en tiempo relativo** ("hace 3 horas"). Fuera de un espacio no hay zona horaria
  de dónde sacarla, y el tiempo relativo no la necesita.

### Cambiar la contraseña (SA-03)

- **Se escribe la actual y la nueva dos veces.** La persona y su sesión salen de la cookie
  (`getSession`), nunca del formulario.
- **El mismo límite de intentos que la entrada.** Comprobar la contraseña actual cuenta en
  `auth_throttle` con las mismas claves y las mismas reglas que la pantalla de entrada:
  - la huella del correo, con 10 fallos y 15 minutos de bloqueo;
  - la dirección de origen, si la instalación la conoce, con 30 y 15.

  Los fallos se suman entre las dos pantallas: diez entre las dos bloquean las dos. Si no fuera
  así, la cuenta tendría diez intentos más por aquí cada 15 minutos.

  Como en la entrada:
  - el intento se cuenta antes de comprobar, así una ráfaga de intentos a la vez no pasa de diez;
  - acertar borra la cuenta del correo y le descuenta el intento a la dirección;
  - si el correo ya está bloqueado, a la dirección no se le carga nada.

  El conteo va fuera de la transacción del cambio: dentro, un error que la deshiciera borraría
  también el intento. Los ganchos de la entrada (`throttle.ts`) no cambiaron. Una contraseña nueva
  que no cumple el largo no gasta un intento, porque no se llegó a probar la actual.
- **El cambio es una transacción, en este orden**, que es el mismo de quien usa un enlace de
  contraseña (el ADR 0020 lo exige para que valga el cuidado de la entrada, y la revisión sumó el
  primer paso):
  1. Toma con candado el enlace de contraseña pendiente de la persona, si tiene uno.
  2. Toma la fila de la cuenta con candado y comprueba que la contraseña guardada es la misma que
     se comprobó. Si cambió entremedio, por otro cambio o un enlace, no pisa la otra y dice
     "cambió mientras tanto".
  3. Toma las sesiones de la persona con candado y comprueba que la que pide sigue abierta. Si
     otra sesión la cerró entremedio, no cambia nada y lleva a entrar.
  4. Cambia la contraseña, cierra todas las demás sesiones, deja la que pidió y borra el enlace
     que tomó en el paso 1.

  Una entrada con la contraseña de antes que corre a la vez no queda dentro: la anula la
  comprobación de `signIn` (ADR 0020).
- **Quien entra solo con el proveedor de identidad ve por qué no aplica**, en lugar del
  formulario: su cuenta no tiene contraseña aquí, y se cambia en el proveedor. Se eligió explicarlo
  y no esconder la sección: sin explicación, la persona buscaría el formulario. La acción del
  servidor también se niega (`no_password`); no se le crea una contraseña desde aquí, porque no
  hay una actual que comprobar. La recuperación por correo sí puede crearle una (ADR 0020), y eso
  no cambia.
- La acción del servidor está en `app/account/actions.ts` y la regla en `changeOwnPassword`
  (`server/auth/account.ts`).

### Ver y cerrar las sesiones propias (SA-15)

- **La lista muestra solo las sesiones vigentes de la persona.** De cada una:
  - cuándo empezó;
  - la última renovación;
  - la dirección y el navegador, si la sesión los guardó al abrirse.

  La de esta petición va primero y marcada. El navegador es texto que manda el propio navegador:
  se acorta a 200 caracteres y se parte donde haga falta, para que no ensanche la página.
- **"Último uso registrado", no "último uso".** La tabla `session` no guarda cada uso: su
  `updated_at` se mueve solo cuando la sesión se renueva, a lo más una vez al día (ADR 0007). La
  pantalla lo dice tal cual: el último uso cae entre esa hora y un día después. Anotar cada uso
  sería una escritura en la base por petición, y una migración. No se hizo.
- **El número que nombra cada sesión no sirve para entrar.** Es el identificador de la fila. La
  cookie lleva el token, firmado con `AUTH_SECRET`, y la sesión se busca por el token. Una prueba
  pone el identificador como cookie, solo y firmado con la llave, y no abre nada. Ni el token ni
  la contraseña guardada salen nunca de `server/auth/account.ts`.
- **Cerrar pide probar otra vez quién se es** (SA-15, "previa reautenticación"; lo sumó la
  revisión). Tener la sesión no basta: quien la hubiera robado cerraría las de su dueño cada vez
  que este volviera a entrar.
  - **Con contraseña en la instalación, se escribe.** Un solo campo sirve a todos los botones de
    cierre de la lista. Se comprueba con la misma pieza que el cambio de contraseña
    (`checkCurrentPassword`, en `account.ts`): cuenta en `auth_throttle` con las claves y las
    reglas de la entrada. Los fallos de cerrar sesiones, de cambiar la contraseña y de la entrada
    se suman: diez entre las tres bloquean las tres.
  - **Sin contraseña aquí (quien entra solo con el proveedor), vale una entrada reciente.** La
    sesión que pide tiene que haberse abierto hace a lo más 10 minutos (`RECENT_SIGN_IN_MS`, en
    `policy.ts`). Si no, no se cierra nada, y la pantalla dice que hay que volver a entrar y deja
    el botón para hacerlo con el proveedor, que vuelve a la cuenta. Quien copió una sesión vieja
    no puede abrir una nueva; la dueña sí. Qué cubre y qué no, en "Lo que se supone".
  - Ver la lista no pide nada más que la sesión.
- **Se cierra una, o todas las demás.** La propia no se cierra desde la lista: para eso está
  salir. Si piden cerrar una sesión que no existe, o que es de otra persona, no se cierra nada y la
  respuesta es la misma que si ya estuviera cerrada. Todo pasa con las sesiones de la persona
  tomadas con candado, y solo si la sesión que pide sigue abierta.
- **Cerrar una sesión la deja inválida en su petición siguiente**: la sesión se lee de la base en
  cada petición (ADR 0007).

### Un administrador cierra las sesiones de un miembro (SA-15)

- **Quién puede: quien podría quitarlo.** Se decide con el contrato de permisos tal como está
  aprobado (ADR 0006): `decideMemberChange` con el cambio `remove`, en `decideCloseMemberSessions`
  (`server/members.ts`). La pantalla y la acción preguntan ahí, y solo ahí. No se tocó
  `packages/core/src/permissions.ts`. Por qué esta regla:
  - Quitar a alguien ya le cierra todas sus sesiones, así que cerrarlas sin quitarlo no le da a
    nadie un poder que no tuviera.
  - Hace falta `member.manage`, y nadie actúa sobre quien tiene más permisos que él: un
    administrador no cierra las sesiones de un propietario, y otro propietario sí.
  - No se usó `resetAccess`. Ese cambio sirve para entregar otra contraseña, entró después como
    propuesta del ADR 0020 y lleva además una regla de todos los espacios que aquí no se aplica.
- **Sobre sí mismo no** (`self_target`). Las propias se cierran desde la cuenta, que deja viva la
  sesión de quien pide. Esa negativa va antes de la regla de quitar. Por eso la negativa del último
  propietario no llega a esta decisión: el único que podría actuar sobre el último propietario es
  él mismo.
- **Cierra todas las sesiones de la persona, no solo "las de este espacio".** Las sesiones son de
  la cuenta: la persona queda fuera de todos sus espacios hasta que vuelva a entrar, igual que
  cuando hoy se la quita de uno. A diferencia del enlace de contraseña (ADR 0020), no se exige
  poder sobre ella en todos sus espacios: cerrar sesiones no le da acceso a nadie, solo lo quita.
- **El miembro sigue en el espacio, con su rol.** Corre con las filas de miembros del espacio
  tomadas con candado y el actor leído de nuevo, como cambiar un rol o quitar.
- **Queda en la auditoría del espacio** desde el que se pidió (`member.sessions_closed`):
  - quién lo hizo (autor) y a quién (correo y rol, antes y después);
  - cuántas sesiones se cerraron;
  - la dirección, si se conoce.

  Queda fila aunque no hubiera ninguna sesión abierta: igual se sabe quién lo intentó.
- **En Miembros**, el botón "Cerrar sesiones" pide una segunda confirmación, como quitar. Al
  terminar dice cuántas se cerraron y que la persona sigue siendo miembro.

### El idioma personal

Ya existía: el menú de la cuenta, que guarda el idioma en la cookie de este navegador
(`setLocaleAction`). La cuenta lo muestra con un selector que usa esa misma acción y esa misma
cookie: no hay un segundo lugar donde se guarde. La columna `user.locale` no se escribe. Gana sobre
la cookie (`pickLocale`), así que escribirla dejaría sin efecto el selector del menú.

### El orden de los candados

Todo el que cierra varias sesiones de una persona usa `closeSessions` (`server/auth/users.ts`).
Esa función las toma primero con `lockSessionsOf`, en el orden de su identificador. Así lo hacen:

- quitar un miembro (por `revokeUserSessions`);
- usar un enlace de contraseña;
- cambiar la contraseña;
- cerrar las sesiones propias;
- el cierre de un administrador.

Dos cierres sobre la misma persona van en fila y no se traban tomando filas en órdenes distintos.
El segundo ve lo que dejó el primero. Dos sesiones que se cierran una a la otra en el mismo
instante terminan con una sola abierta, y la otra petición responde que ya no tiene sesión. Hay una
prueba que lo repite cinco veces.

## Lo que se supone

- **La entrada reciente de quien no tiene contraseña es una entrada, no una identificación nueva
  frente al proveedor.** La app no le pide al proveedor que vuelva a identificar a la persona
  (`max_age` o `prompt=login`, y comprobar `auth_time`): si el navegador todavía tiene abierta la
  sesión del proveedor, volver a entrar no pide nada. Entonces:
  - contra una cookie de sesión copiada, sirve: quien la copió no tiene la sesión del proveedor,
    no puede abrir una sesión nueva, y la suya deja de ser reciente a los 10 minutos;
  - contra un equipo robado con la sesión del proveedor abierta, no sirve: quien lo tiene entra
    como la dueña. Eso se corta en el proveedor, o lo corta un administrador cerrando las
    sesiones del miembro. Ninguna comprobación de la app lo distingue sin pedirle al proveedor una
    identificación nueva; queda abierto.
  - una sesión copiada en sus primeros 10 minutos todavía puede cerrar las demás. La dueña vuelve
    a entrar y la cierra.

  Si falla, lo que pasa es que se cierran sesiones que su dueña puede volver a abrir. No se
  pierde ni se corrompe nada. Hoy ninguna pantalla crea una cuenta sin contraseña (las cuentas
  nacen en la puesta en marcha o con una invitación, con contraseña): este camino es para las
  que lleguen sin ella.
- **El límite de intentos compartido también frena a la dueña.** Diez fallos con su correo
  bloquean por 15 minutos la entrada, el cambio de contraseña y el cierre de sesiones, también
  con la contraseña buena. Los puede provocar cualquiera desde la pantalla de entrada, sin
  sesión, y repetirlos. Mientras dure, la dueña no puede echar una sesión robada desde la cuenta.
  Tampoco pierde las suyas: quien robó la sesión ya no puede cerrárselas. Es el costo del bloqueo
  por correo que la entrada ya tenía (ADR 0007), y el encargo pide que este límite sea el mismo y
  compartido. Las salidas no pasan por ese límite:
  - el enlace por correo, que cierra todas las sesiones y borra la cuenta de fallos (ADR 0020);
  - un administrador, que cierra las sesiones del miembro o le genera el enlace;
  - la consola de quien opera la instalación.
- **La limpieza de cada hora borra las sesiones vencidas en el orden en que las encuentra**, no
  por identificador. Para que choque con un cierre tienen que darse tres cosas a la vez:
  - la misma persona tiene dos o más sesiones vencidas que la limpieza todavía no borró;
  - las dos corren en el mismo instante;
  - las filas quedaron en órdenes distintos.

  Si pasa, Postgres detecta el interbloqueo y aborta una de las dos. Esa petición responde un
  error y no cambia nada; repetirla basta, y la limpieza vuelve a correr a la hora siguiente. No
  se pierde ni se corrompe nada. Entrar, salir y renovar tocan una sola fila de sesión por vez, y
  no pueden formar ese ciclo.

  No es nuevo. Antes de este cambio, quitar un miembro y usar un enlace de contraseña también
  borraban varias sesiones con un `delete` suelto, sin orden, y podían chocar así con la limpieza
  o entre ellos. Ahora solo queda la limpieza: `packages/platform/src/jobs/builtin.ts` está fuera
  de esta tarea, y que borre en el mismo orden queda abierto.

## Propuestas (no estaban pedidas)

- **Cambiar la contraseña y cerrar las sesiones propias quedan en la auditoría** de cada espacio
  de la persona (`account.password_changed`, `account.sessions_closed`). Quien actúa es la persona
  misma. Llevan su correo, cuántas sesiones se cerraron y la dirección; nunca un token, un
  identificador de sesión ni una contraseña. Sirve para saber, después de un robo, quién cerró qué
  y desde dónde.
- **Cambiar la contraseña borra el enlace de contraseña que estuviera pendiente.** Con él alguien
  podría cambiarla otra vez después de este cambio.
- **Con correo configurado, se avisa a la casilla de la cuenta** que la contraseña cambió desde la
  cuenta y que se cerraron las otras sesiones, igual que con un enlace (ADR 0020). El texto es
  otro: el del enlace dice que se cerraron todas.
- **Volver al espacio del que se llegó** (`?from=`).
- **Las tres acciones nuevas de auditoría** se suman a la lista cerrada (`packages/core/src/audit.ts`)
  con su texto en los dos idiomas. Sus nombres no cambian después.

## Lo que cuesta

- Cerrar las sesiones de un miembro toma con candado las filas de miembros de su espacio por un
  instante, como cambiar un rol o quitar.
- Cada cambio de contraseña y cada cierre propio deja una fila en cada espacio de la persona.
- Sin migración y sin dependencias nuevas.

## Queda abierto

- **Pedirle al proveedor una identificación nueva antes de cerrar sesiones.** Quien entra solo
  con el proveedor prueba quién es con una entrada reciente, y la app no exige que el proveedor
  la haya vuelto a identificar (`max_age` y `auth_time`). Hace falta tocar la entrada con el
  proveedor (ADR 0015) y marcar la sesión que nació de una identificación nueva, que es una
  columna y una migración. Hasta entonces SA-15 queda cumplido para las cuentas con contraseña, y
  para las demás con el límite que dice "Lo que se supone".
- **Que la sesión que cambia la contraseña estrene token.** Ya está hecho
  ([ADR 0112](0112-vida-maxima-tope-y-la-sesion-anterior.md), punto 3): quien copió la cookie
  anterior deja de entrar al cambiar la contraseña.
- **Cambiar el nombre desde la cuenta.** El plan lo ponía en `/account`; la pantalla lo muestra
  sin cambiarlo.
- **Que un administrador cierre las sesiones de todos los miembros de una vez.** El recorrido de
  seguridad lo nombra ("o de todos").
- **El último uso exacto de cada sesión.** Hoy se sabe con un día de margen.
- **Que la limpieza de cada hora borre las sesiones vencidas en el orden de su identificador**,
  como todo lo demás (ver "Lo que se supone").

## Para las tareas que siguen

- Quien cierre varias sesiones de una persona usa `closeSessions` (con `keep` para dejar una), o
  toma antes sus filas con `lockSessionsOf`. Nunca un `delete` suelto sobre varias filas.
- **Vida máxima de la sesión y tope por cuenta:** se arma sobre `closeSessions` y
  `listOwnSessions`. Si la sesión suma una vida máxima, la lista puede mostrarla.
- **Registro de seguridad:** entradas, salidas, intentos fallidos y 403 van ahí. Los cierres
  de sesión y el cambio de contraseña ya quedan en la auditoría.
- **El idioma de la cuenta:** si una tarea empieza a escribir `user.locale`, el selector del menú
  y el de la cuenta tienen que escribirlo también. Si no, la cookie deja de mandar.
- **Roles a medida (F4):** `decideCloseMemberSessions` tiene que pasarle a `decideMemberChange`
  los roles del espacio, como el resto de los cambios de miembros.
- **Segundo factor y correo (F6):** lo que pida probar otra vez quién se es pasa por
  `checkCurrentPassword` o por la entrada reciente, como cerrar sesiones. Un cambio de cuenta nuevo
  (el correo, el segundo factor) no se salta esa prueba.
- **Cerrar la sesión anterior al volver a entrar:** quien vuelve a entrar con el proveedor
  para cerrar sesiones queda con una sesión nueva; la que traía la cookie la cerrará otro cambio.

## Cambios de la revisión

Revisión propia antes de entrar a main (Fable 5.2, esfuerzo alto). Dos hallazgos graves,
arreglados aquí, cada uno con una prueba que falla sin el arreglo. Los menores quedan para un
issue.

### Grave: un enlace de contraseña usado a la vez que el cambio trababa a los dos

- **Qué pasaba.** Usar un enlace toma la fila del enlace y después la de la cuenta
  (`completePasswordReset`). El cambio desde la cuenta tomaba la cuenta y borraba el enlace
  pendiente al final: el orden inverso. Con los dos a la vez, cada uno esperaba la fila que tenía
  el otro y Postgres abortaba a uno (40P01). A esa persona le salía un error.
- **Por qué es grave.** Funcionaba solo si las dos cosas no pasaban a la vez, y el PR no lo decía
  en "Lo que se supone": ahí estaba solo la limpieza de cada hora. Cabía lo robusto, y el resto
  del cambio ya cuidaba el orden de los candados de las sesiones.
- **Cómo se reproduce.** `account.test.ts`, "un enlace de contraseña usado a la vez que el cambio:
  van en fila, sin trabarse". Otra transacción retiene una sesión, el cambio queda a medias con
  la cuenta tomada, y entonces se usa el enlace. Contra el código anterior, el enlace termina con
  `deadlock detected`.
- **El arreglo.** El cambio toma primero el enlace pendiente, en el mismo orden que quien lo usa,
  y al final borra el que tomó, por su identificador. Un enlace usado a la vez espera al cambio y
  después ya no vale. Uno que naciera durante el cambio no se toca: es igual a uno pedido un
  instante después.

### Grave: una sesión robada cerraba las de su dueño, sin probar nada (SA-15)

- **Qué pasaba.** Cerrar sesiones pedía solo tener una. Quien copiara una sesión podía cerrar las
  demás cada vez que la dueña volviera a entrar. A la dueña, que sí sabe la contraseña, el cambio
  de contraseña y el cierre le respondían "tu sesión ya no existe". La pantalla que se hizo para
  echar a quien robó una sesión le daba a ese mismo la herramienta para echar a la dueña. El PR
  lo dejaba dicho en "Queda abierto".
- **Por qué es grave.** SA-15 pide la reautenticación y el issue nombra SA-15. Y cabía, sin
  migración: para las cuentas con contraseña la comprobación ya existía, con su límite de
  intentos. A la dueña le quedaban salidas sin sesión (el enlace por correo, un administrador, la
  consola), pero ninguna en la pantalla de la cuenta.
- **Cómo se reproduce.** Contra el código anterior: la dueña entra, la sesión copiada llama a
  `closeOwnSessions` sin más, y el `changeOwnPassword` de la dueña responde `session_closed`.
  Repetido tres veces, las tres igual; con una cuenta sin contraseña, lo mismo. Ahora es la
  prueba "una sesión robada, sin la contraseña, no cierra nada; la dueña sí la cierra a ella".
- **Qué no cubre.** Lo que dice "Lo que se supone": un equipo robado con la sesión del proveedor
  abierta, y el bloqueo de 15 minutos que cualquiera puede provocar con diez fallos. En los dos
  casos la dueña conserva sus sesiones y le quedan el enlace por correo, un administrador y la
  consola.
- **El arreglo.** La sección "Ver y cerrar las sesiones propias": la contraseña actual o, sin
  contraseña aquí, una entrada reciente. La comprobación de la contraseña salió de
  `changeOwnPassword` a `checkCurrentPassword`, y la usan los dos. Las dos acciones de cierre
  quedaron en una (`closeSessionsAction`), con un solo formulario. El recorrido con el proveedor
  de mentira (`e2e/entrar-con-proveedor.spec.ts`) prueba el camino de quien no tiene contraseña:
  entrada vieja, botón de volver a entrar, vuelta a la cuenta y cierre.
- **Se descartó:**
  - una ventana de "entrada reciente" también para quien tiene contraseña: pedirla en el momento
    es más fuerte, y una sesión copiada recién no pasa;
  - quitarle el cierre a quien entra solo con el proveedor: incumple la condición del issue;
  - pedirle al proveedor una identificación nueva: no cabe aquí (ver "Queda abierto").

### Menores, para un issue

- Cambiar la contraseña deja abierta la misma sesión, con el mismo token (va con otro cambio).
- El cierre por un administrador no deja fila en los otros espacios de la persona ni le avisa, y
  quien administra un espacio puede repetirlo sobre alguien que es propietario en otro. Es lo
  mismo que ya permite quitar, una vez; cerrar se puede repetir.
- El número de sesiones cerradas cuenta también las vencidas que la limpieza no borró, que la
  lista no muestra.
- La auditoría de la cuenta lee los espacios de la persona sin candado: si uno se borra en ese
  instante, el cambio falla con un error y hay que repetirlo.
- `closeSessions` borra por persona después de tomar las filas: una sesión que nace entre las dos
  cosas se borra sin haber sido tomada en orden.
