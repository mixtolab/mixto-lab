# 0112. Sesiones: vida máxima, tope por cuenta y la anterior se cierra al volver a entrar

Fecha: 2026-11-22. Estado: aceptada, revisada. Arreglo (N4, SA-12 y SA-13 de la
[lista de control](../seguridad/lista-de-control.md)), con la nota: al cambiar la
contraseña, la sesión que la cambia estrena token. Toca rutas sensibles:
`apps/web/src/server/auth/` (`session-lifecycle.ts` y `request-cookies.ts`, nuevos; `auth.ts`,
`start-session.ts`, `service.ts`, `account.ts`, `index.ts` y las pruebas `account.test.ts`,
`oidc.test.ts` y `password-storage.test.ts`; la revisión sumó `password-reset.ts`). Toca también, fuera de ahí, la limpieza de cada hora
(`packages/platform/src/jobs/builtin.ts`), la configuración (`packages/core/src/config.ts`) y la
pantalla de cuenta (`apps/web/src/app/account/`). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

1. **Sesiones sin fin.** Una sesión vencía tras 7 días sin uso y se renovaba a lo más una vez al
   día. No había vida máxima: una cookie robada que se usara una vez por semana duraba para siempre.
2. **Sin tope.** Una cuenta podía tener abiertas todas las sesiones que quisiera.
3. **La sesión anterior quedaba viva.** Al entrar se creaba una sesión nueva y se cambiaba la
   cookie, pero la sesión que traía esa cookie seguía en la tabla y valía hasta vencer.
4. Desde otro cambio, cambiar la contraseña cerraba las demás sesiones, pero la que la cambiaba seguía
   con el mismo token.

## Decisión

### 1. Toda sesión nace pendiente y la app la deja vigente

La librería escribe la fila de la sesión nueva por su cuenta, fuera de cualquier transacción de la
app. Si naciera vigente, entre escribirla y cuidar el tope la cuenta tendría una de más, y una
entrada que se cortara en ese instante la dejaría así. Por eso:

- **Nace pendiente:** con vencimiento en 1970 (`SESSION_PENDING_EXPIRES_AT_MS`, en
  `packages/core/src/config.ts`). La librería no acepta una sesión vencida, así que una pendiente no
  abre nada.
- **La activación** (`activateSession`, en `session-lifecycle.ts`) la deja vigente en una
  transacción, después de que la librería la escribió y antes de que responda: le pone el
  vencimiento que le habría puesto la librería y cuida el tope (punto 4). Si la sesión ya no está
  (otra cosa la cerró en ese instante, como un cambio de contraseña), la entrada no vale: la con
  contraseña responde "credenciales incorrectas", y la que no la pide no devuelve cookie (punto 2).
- Todo esto es un complemento de la librería (`sessionLifecycle`, enganchado en `auth.ts`): así lo
  cumple todo camino que abre o lee una sesión, sin que cada pantalla tenga que acordarse.

### 2. Al volver a entrar, la sesión de la cookie deja de valer (SA-12)

Justo antes de escribir la sesión nueva, se borra la que nombra la cookie de la petición, sea de la
misma cuenta o de otra. Solo si la cookie tiene buena firma: una cookie inventada no cierra nada.
Pasa cuando la librería ya comprobó quién entra: una entrada que falla (contraseña equivocada,
límite de intentos) no toca la sesión de antes.

Vale para todos los caminos que abren una sesión: entrar con la contraseña, entrar sin ella
(`startSession`: la cuenta recién creada al aceptar una invitación o en el primer arranque, y la
vuelta del proveedor de identidad) y confirmar el enlace con el proveedor, que entra con la
contraseña.

**Propuesta:** si mientras nace una sesión sin contraseña otra cosa cierra las de la persona,
`startSession` no devuelve cookie y no lanza: es como si se hubiera abierto y cerrado en el acto. La
invitación, el primer arranque y la vuelta del proveedor siguen como siempre y la persona llega a
la pantalla de entrada. Sin esto, esos tres caminos responderían un error 500 en ese caso. La
revisión comprobó que, en la app, el complemento de la librería para el marco igual deja en el
navegador la cookie de esa sesión: la sesión ya no existe, así que no abre nada, y la carga de
página siguiente la quita (menor 1).

### 3. Cambiar la contraseña le da un token nuevo a la sesión que la cambia

En la misma transacción del cambio (`replacePassword`, ADR 0060), después de cerrar las demás, la
sesión que pidió el cambio recibe otro token, con la misma forma que los de la librería. Su hora de
apertura no cambia: la vida máxima sigue contando desde que se entró. Ya confirmado el cambio, la
cookie con el token nuevo la pone la librería, firmada, por una ruta que solo el servidor puede
llamar (`sessionCookie`, en `start-session.ts`; propuesta).

- Si poner la cookie falla, el cambio queda hecho y se anota (sin el token); la sesión sigue en la
  base con su token nuevo, pero nadie tiene su cookie: hay que volver a entrar, ya con la
  contraseña nueva. El token de antes no vuelve a valer en ningún caso.
- **Cambia una promesa del ADR 0060:** "nada de esto devuelve el token de una sesión". El token
  nuevo sale de `account.ts`, pero solo hacia quien pone la cookie (`issueSessionCookie`); nunca va
  en el resultado, en la auditoría ni en el registro.
- **La pantalla que se dibuja después del cambio lee la cookie nueva.** Tras una acción, Next
  (16.4.6, `synchronizeMutableCookies`) pone al día `cookies()` con lo que la acción escribió, pero
  no la cabecera de la petición, que seguía trayendo la cookie de antes. `getSession` (`index.ts`)
  arma la cabecera `cookie` con `cookies()` (`request-cookies.ts`, que vuelve a codificar cada
  valor como al ponerlo). Sin esto, tras cambiar la contraseña la persona caía en la pantalla de
  entrada.

### 4. Vida máxima: 720 horas desde que se entró, aunque se use a diario

- **Valor de fábrica: 720 horas (30 días)**, configurable con `SESSION_MAX_AGE_HOURS` (de 1 a
  8760). Por qué 30 días: hasta la F6, Mixto Lab entra con un solo factor (correo y contraseña, o el
  proveedor). Para ese nivel (AAL1), NIST SP 800-63B pide volver a autenticar al menos una vez cada
  30 días, se use o no. La ASVS (V7.3.2) pide una vida máxima decidida y escrita; esta es la de
  Mixto Lab. Los 7 días sin uso y la renovación diaria siguen como estaban.
- **Se mira en cada lectura de la sesión.** Toda lectura pasa por la misma ruta de la librería
  (`/get-session`): la del proxy, que renueva en cada página (`refreshSession`), y la del servidor
  (`getSession`, que usan las páginas, las acciones y las rutas). Antes de esa lectura se borra la
  sesión de la cookie si se abrió hace la vida máxima o más; la librería responde que no hay sesión
  y quita la cookie. La lista de sesiones de la cuenta tampoco muestra las que pasaron la vida
  máxima.
- **Quién decide y con qué hora: la base, con la suya, en las dos puntas** (cambió en la
  revisión). La hora de apertura (`created_at`) la pone la base cuando la sesión queda vigente
  (`activateSession`), y la base la compara con su propia hora (`tooOld`): al leer, al listar y al
  contar para el tope. La entrada reciente de la SA-15 mira la misma columna, así que también la
  decide la base (`signedInRecently`, en `account.ts`). El reloj de una instancia de la app no le
  alarga ni le acorta la vida máxima a nadie. El vencimiento por falta de uso (los 7 días) lo
  sigue escribiendo y mirando la librería con la hora de la app, como desde el ADR 0007.

### 5. Tope de sesiones por cuenta: 10, y al pasar se cierra la usada hace más tiempo

- **Valor de fábrica: 10**, configurable con `SESSION_MAX_PER_ACCOUNT` (de 1 a 1000). Por qué un
  tope: la SA-13 pide una política escrita de sesiones a la vez, y sin tope cada entrada suma una
  fila que vive hasta vencer. Por qué 10: una persona usa dos a cuatro equipos o navegadores; diez
  deja lugar para varios perfiles sin que la lista de la cuenta se vuelva ilegible.
- **Al pasar del tope no se rechaza la entrada: se cierra la usada hace más tiempo** (la de
  renovación más vieja; a igual renovación, la más vieja en abrirse). Rechazar dejaría fuera a la
  persona por sesiones que ya no usa, y quien tuviera su contraseña podría llenar el tope para
  dejarla fuera. Cerrar la más vieja le da a esa persona lo mismo que ya tiene con la contraseña:
  entrar y, desde su cuenta, cerrar las demás.
- **Las entradas de una misma cuenta van de a una, por turno, y no pasan del tope** (cambió en la
  revisión). La activación toma primero el turno de la cuenta: su fila de persona, con candado
  (`for no key update`). Después toma todas las sesiones de la cuenta, en el orden de su
  identificador, igual que todo el que cierra sesiones (ADR 0060), y las vuelve a leer. Una sesión
  solo queda vigente con el turno de su cuenta en la mano, así que quien tiene el turno ve todas
  las vigentes; las que nacen mientras tanto están pendientes y su activación espera el turno. No
  hay nada que volver a intentar.
- **El orden de los candados es siempre la persona y después sus sesiones.** Los demás que toman
  sesiones no tocan la fila de la persona (cerrar las propias, cambiar la contraseña, cerrar las
  de un miembro) o la tocan antes: `completePasswordReset` marcaba el correo como comprobado
  después de cerrar las sesiones, y la revisión lo pasó para antes. Escribir una sesión nueva o
  una fila de auditoría mira la fila de la persona (por la llave foránea) sin chocar con el turno.
- **Por qué así y no de otra forma.** Un candado suelto de la base (`pg_advisory_*`) no se puede
  usar en el producto (ADR 0067). Un turno sobre una tabla propia, como el del primer arranque,
  pondría en fila todas las entradas de todas las cuentas y pediría una migración. Tomar solo las
  sesiones y volver a empezar si aparecía una vigente sin tomar, que es lo que había antes de la
  revisión, fallaba con muchas entradas a la vez (ver "Cambios de la revisión").
- **Los cierres por tope van al registro y no a la auditoría** (`auth.sessions_evicted`, con la
  persona, cuántas se cerraron y el tope; sin tokens). La auditoría guarda lo que alguien hace en un
  espacio; cerrar una sesión por tope es consecuencia de la propia entrada de la persona, que no es
  de ningún espacio, y la persona lo ve en su lista de sesiones. Una acción nueva de auditoría,
  además, toca `packages/core/src/audit.ts`. Se decidió con el orquestador el 22-nov-2026.

### 6. La limpieza de cada hora no borra una pendiente que pueda servir

La limpieza borraba toda sesión vencida, y una pendiente lo está desde que nace: una entrada que
coincidiera con la limpieza terminaba rechazada. Ahora la limpieza deja las pendientes un año
(`RETENTION.pendingSessionsMs`, la vida máxima más larga que se puede configurar). Una pendiente
que queda (una entrada cortada entre escribir la fila y activarla) no abre nada mientras espera.

Se supone que ninguna entrada tarda un año entre escribir su fila y activarla: las dos cosas pasan
dentro de la misma petición. Si pasara, la activación no encuentra su fila y la entrada se rechaza,
sin perder nada. (Antes de la revisión el ADR decía que una pendiente de más de un año no abriría
nada aunque se activara, porque la lectura la borraría por vieja. Ya no vale: la hora de apertura
la pone la base al activar, punto 4.)

### 7. Lo que se configura

`SESSION_MAX_AGE_HOURS` y `SESSION_MAX_PER_ACCOUNT`, en `apps/web/.env.example` y en la tabla de
`docs/instalacion.md`. Bajar la vida máxima vale desde la lectura siguiente de cada sesión; bajar el
tope, desde la entrada siguiente de cada cuenta (no cierra de inmediato las que ya pasan del nuevo).

## Lo que se supone y qué pasa si falla

- **La hora de la base es una sola.** La vida máxima y la entrada reciente la comparan solo con
  ella misma, así que no dependen del reloj de las instancias de la app. Si el reloj del servidor
  de la base saltara hacia atrás, las sesiones abiertas antes del salto vivirían ese tanto de más.
- **El vencimiento por falta de uso sí depende del reloj de la app** (lo decide la librería, ADR
  0007): una instancia con el reloj atrasado acepta una sesión sin uso tanto de más como esté
  atrasada, y nunca más allá de la vida máxima. No se pierde ni se corrompe nada.
- **Next pone al día `cookies()` después de una acción.** Verificado en 16.4.6. Si una versión
  futura dejara de hacerlo, el recorrido de la cuenta da rojo (la persona caería en la pantalla de
  entrada tras cambiar la contraseña; el cambio igual queda hecho).
- **Una petición en vuelo con la cookie de antes, mientras se cambia la contraseña** (otra pestaña
  que carga una página), recibe de la librería un "quita la cookie" que puede llegar después de la
  cookie nueva y pisarla. La persona vuelve a entrar.
- **"Usada hace más tiempo" se mide por día:** la renovación, que es lo que se mira, ocurre a lo
  más una vez al día.

## Cómo se prueba

- `session-lifecycle.test.ts`: la vida máxima al leer y al renovar (aunque se haya usado ayer), un
  día antes sigue, se configura, la lista de la cuenta; la sesión de la cookie al entrar con la
  misma cuenta, con otra, sin contraseña, con una entrada fallida y con una firma mal; el tope
  (cierra la usada hace más tiempo, no cuenta vencidas ni viejas, el de fábrica, es por cuenta);
  una pendiente no abre nada; la sesión cerrada antes de quedar vigente, con y sin contraseña; la
  entrada que llega mientras otra se activa (la toma de candados se hace en dos pasos con la otra
  entrada en medio: espera su turno); cuatro entradas a la vez; el enlace de contraseña usado
  mientras la cuenta entra; una vigente que la activación no tiene tomada; el reloj de la app
  atrasado y adelantado; la hora de apertura puesta por la base; y la limpieza con pendientes.
- `session-cap-processes.test.ts`: dos procesos de Node, cada uno una app con su pool, entran a la
  vez con la misma cuenta. La prueba tiene tomada una sesión de la cuenta y la suelta cuando la
  base muestra a los dos esperando: coinciden siempre, no por suerte del reloj.
- `oidc.test.ts`: la vuelta del proveedor y la confirmación del enlace cierran la sesión de la
  cookie. `account.test.ts`: el token nuevo al cambiar la contraseña, y qué pasa si no se puede
  poner la cookie. `request-cookies.test.ts`: la cabecera armada con `cookies()`. El recorrido de
  la cuenta (`e2e/cuenta.ts`): tras el cambio la persona sigue dentro, y la cookie copiada antes
  del cambio ya no entra. El de la vida máxima (`e2e/vida-maxima.spec.ts`): una sesión de 31 días
  usada ayer no abre una ruta de API ni una página.
- La edad de una sesión se cambia escribiendo sus horas en la fila, con márgenes de horas o días
  ([ADR 0092](0092-pruebas-que-no-dependen-de-cuanto-tarda-la-maquina.md), punto 1): la hora de
  apertura con la hora de la base y el vencimiento con la de la app. El reloj corrido de una
  instancia se prueba cambiando la hora del proceso de la prueba. Ninguna prueba depende de cuánto
  tarde la máquina. Cada regla se rompió a propósito; el PR dice qué prueba dio
  rojo con cada una.

## Qué cambia de ADR anteriores

- [ADR 0007](0007-autenticacion.md): las sesiones tienen vida máxima y tope por cuenta, nacen
  pendientes y la sesión de la cookie se cierra al volver a entrar.
- [ADR 0060](0060-pantalla-de-cuenta.md): cambiar la contraseña le da un token nuevo a la sesión
  que la cambia, y el token nuevo sale de `account.ts` hacia quien pone la cookie. La lista de
  sesiones no muestra las que pasaron la vida máxima.

## Para las tareas que siguen

- **Toda sesión nueva tiene que nacer por la librería** (`internalAdapter.createSession` o sus
  rutas): así nace pendiente, cierra la de la cookie y cuida el tope. Una fila escrita a mano no
  pasa por nada de eso.
- **Toda lectura de la sesión tiene que pasar por `/get-session`** (`auth.api.getSession`, o
  `getSession` y `refreshSession` del servicio): ahí se mira la vida máxima. Una ruta de la
  librería que pida sesión por su cuenta (`sessionMiddleware`) la lee llamando a esa ruta como
  función, sin los ganchos, y no miraría la vida máxima: hoy la app no usa ninguna.
- **El orden de los candados es la persona y después sus sesiones.** Quien tome sesiones con
  candado y además tenga que escribir en la fila de la persona, la escribe antes. Al revés se
  traba con una entrada de esa persona.
- **La hora de apertura de una sesión (`created_at`) es de la base.** Quien la compare con una
  hora, que lo haga en la base (`now()`), no con el reloj de la app.
- **Nadie abre una sesión (`startSession`, `signIn`) dentro de una transacción que tenga tomada la
  fila de la persona.** La activación va por otra conexión y esperaría esa fila hasta que la corte
  el plazo del pool; la base no lo ve como dos que se esperan. Hoy los cinco lugares que abren una
  sesión lo hacen fuera de toda transacción (el primer arranque, la invitación, la vuelta del
  proveedor, la entrada y la confirmación del enlace).
- **Quien cuente o liste sesiones tiene que dejar fuera las pendientes.** Mirar el vencimiento
  (como hace la lista de la cuenta) ya las deja fuera.
- **Toda reautenticación debería estrenar token**, como el cambio de contraseña (`newSessionToken`
  dentro de la transacción y `issueSessionCookie` después): cerrar sesiones con la contraseña
  (SA-15) todavía no lo hace, y el segundo factor de la F6 tampoco lo hará solo.
- **Con el segundo factor (F6), revisar las 720 horas:** con dos factores, NIST pide otro ritmo de
  reautenticación.

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto, el 22-nov-2026 (PR de revisión sobre `claude/arreglo-157`). Dos
graves, los dos arreglados con una prueba que falla sin el arreglo.

1. **Con muchas entradas a la vez de una cuenta, algunas fallaban (de mantenimiento).** La
   activación tomaba las sesiones y, si aparecía una vigente sin tomar, empezaba de nuevo; a la
   tercera vez lanzaba. El ADR decía que el segundo intento ya no podía encontrarse con eso: vale
   para dos entradas, no para más. Medido con procesos y la base de verdad, 16 procesos con 3
   entradas sin contraseña a la vez cada uno (48 a la vez), tope 2, 15 rondas: en dos corridas
   fallaron 2 y 17 de 720 entradas, cada una con un error 500 y su fila pendiente guardada un año.
   El tope sí se cumplió siempre (2 vigentes) y ninguna vigente quedó sin su cookie entregada.
   - Arreglo: el turno de la cuenta (punto 5). Ya no hay vuelta a empezar. Con el arreglo, la misma
     carga: 720 de 720 en cada una de tres corridas, 2 vigentes, ninguna pendiente.
   - Para que el turno no se trabe con quien usa un enlace de contraseña, `completePasswordReset`
     marca el correo como comprobado antes de cerrar las sesiones. Con el orden de antes y el
     turno, la base cortaba a uno de los dos (`deadlock detected`): hay prueba.
2. **Una instancia con el reloj atrasado seguía aceptando una sesión pasada de la vida máxima (de
   la fase).** El corte lo calculaba cada instancia con su reloj. Medido: con el reloj tres horas
   atrasado, una sesión abierta hace 721 horas (vida máxima de 720) seguía entrando, y habría
   seguido tres horas; la misma sesión, leída por una instancia en hora, no entraba. Con el reloj
   adelantado pasaba lo contrario: cerraba sesiones que todavía valían.
   - Arreglo: la hora de la base en las dos puntas (punto 4). La hora de apertura la pone la base
     al dejar vigente la sesión, y la comparan con la hora de la base la lectura, la lista de la
     cuenta, la cuenta para el tope y la entrada reciente de la SA-15 (`closeOwnSessions`), que
     mira la misma columna: dejarla con el reloj de la app habría mezclado dos relojes.
   - La prueba de la SA-15 de `account.test.ts` escribía la hora de apertura contra el reloj de la
     prueba, al milisegundo. Ahora la escribe contra la hora de la base, con un minuto de margen a
     cada lado, y comprueba que el reloj de la app no decide.

Lo que se rompió a propósito sobre los arreglos, todo con rojo: sin el turno; el enlace con el orden
de antes (`deadlock detected`); la activación sin poner la hora de apertura; la vida máxima con el
reloj de la app; la lista sin filtrar; la entrada reciente siempre verdadera; y una vigente sin
tomar contada a ciegas. Sobre las reglas del PR, ya con los arreglos puestos, se rompieron 14: 13
dieron rojo y sobrevivió una (menor 2).

No se ejercitó: un proceso detenido con el turno tomado (la espera de los demás la corta el plazo
del pool, otro cambio; que el corte llegue al servidor es otro cambio), un proceso que muere entre escribir la
fila y activarla (queda la pendiente, que no abre nada: lo cubren las pruebas del PR) y valores
raros de configuración más allá de los de `config.test.ts`.

Las pruebas de main sobre el código del PR: fallan 2 de `account.test.ts` (31), las dos por el
cambio buscado (la sesión que cambia la contraseña estrena token); `oidc.test.ts` (55),
`password-storage.test.ts` (14) y `config.test.ts` (46) pasan enteras.

## Menores

Van a un issue; no se arreglaron aquí.

1. **La cookie de una sesión cerrada antes de quedar vigente sí llega al navegador.** El ADR y el
   PR dicen que no deja cookie, y la prueba mira solo las cabeceras que devuelve el servicio. En la
   app las cookies las pone el complemento de la librería para el marco (`nextCookies`), que corre
   después del rechazo y lee las cabeceras que ya traían la cookie. Comprobado con ese complemento
   dentro de la prueba, para `startSession` y para la entrada con contraseña. La sesión que nombra
   no existe, así que no abre nada, y la carga de página siguiente la quita.
2. **`sessionCookie` no tiene prueba de que rechaza una sesión vencida o pendiente**
   (`start-session.ts`): quitar esa comprobación no pone nada en rojo. Tampoco mira la vida máxima;
   hoy solo se llama después de una lectura que sí la mira.
3. **Más de diez entradas a la vez con la contraseña correcta bloquean la cuenta 15 minutos.** El
   límite de intentos cuenta cada entrada antes de comprobarla y la descuenta al terminar bien
   (`throttle.ts`; ya estaba en main, no es de este issue). Medido: 32 a la vez, 132 de 192
   bloqueadas.
4. **Una entrada correcta puede responder "credenciales incorrectas"** si coincide con el cambio
   de costo de la contraseña guardada y, a la vez, el tope cierra su sesión antes de que `signIn`
   la vuelva a mirar (`service.ts`, `stillValid`). Visto en la misma carga (15 de 192, con tope 2);
   la causa es la más probable, no se aisló.
5. **La pantalla de cuenta calcula con el reloj de la app si la entrada es reciente** (`page.tsx`,
   solo lo que muestra). La acción lo decide con la hora de la base: con el reloj corrido, la
   pantalla puede ofrecer lo que la acción rechaza.
6. **La limpieza de cada hora borra varias sesiones de una persona sin orden de identificador.** Si
   coincide con una entrada o un cierre de esa persona, la base puede cortar a uno de los dos. Ya
   pasaba con los cierres (ADR 0060); ahora cada entrada toma esos candados. No se reprodujo.
7. **Cerrar sesiones con la contraseña (SA-15) no estrena token** (lo dejó abierto el PR). Va con
   otro cambio.
8. El registro interno todavía marca SA-12 y SA-13 como "No cumple".
