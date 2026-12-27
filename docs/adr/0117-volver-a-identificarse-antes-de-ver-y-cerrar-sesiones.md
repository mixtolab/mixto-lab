# 0117. Volver a identificarse antes de ver y cerrar sesiones

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo (SA-15 de la
[lista de control](../seguridad/lista-de-control.md)). Toca rutas sensibles:
`apps/web/src/server/auth/` (`account.ts`, `oidc.ts`, `oidc-http.ts`, `policy.ts`, `throttle.ts`,
`users.ts` y el proveedor de prueba `testing/fake-oidc-provider.ts`), la ruta
`app/api/auth/oidc/start` y `packages/db/src/schema.ts` (una columna nueva, con su migración). Lo
marcado como propuesta no estaba pedido.

## Qué cambia de ADR anteriores

- [ADR 0060](0060-pantalla-de-cuenta.md), "Cerrar pide probar otra vez
  quién se es": ya no se escribe la contraseña en cada cierre ni vale una "entrada reciente". Ver la
  lista también pide identificarse. El límite de intentos de la contraseña actual deja de contar en
  las claves de la entrada (correo y dirección): cuenta en una clave de la sesión. La razón con la
  que el 0060 descartó una ventana se contesta abajo, en "Por qué una ventana".
- [ADR 0015](0015-entrada-con-proveedor-oidc.md): la entrada con el proveedor tiene un segundo uso,
  volver a identificarse, con `prompt=login` y `max_age=0`.
- [ADR 0112](0112-vida-maxima-tope-y-la-sesion-anterior.md): además de cambiar la contraseña,
  volver a identificarse le da un token nuevo a la sesión. Es el menor 7 de otro cambio.

## Decisión

1. **Ver y cerrar las sesiones propias pide que la sesión que pide se haya identificado hace a lo
   más 10 minutos** (`REAUTH_WINDOW_MS`, en `policy.ts`). La marca es una columna nueva,
   `session.identified_at` (nula: nunca). La pone la base con su hora y la compara con su hora:
   ninguna punta sale del reloj de la app. La librería de sesiones no conoce la columna y no la toca
   al renovar la sesión. La compuerta (`identifiedRecently`, en `account.ts`) pide dos cosas a la
   vez: la marca de hace poco y que la sesión siga con el token que trajo la cookie de la petición
   (ver "Cambios de la revisión", punto 1).
2. **Entrar no cuenta**, por ninguno de los tres caminos: la contraseña, `startSession` (invitación,
   primer arranque) y la vuelta del proveedor. Toda sesión nace sin marca. La única que la pone es
   `markIdentified` (`account.ts`), que en la misma instrucción le da a la sesión un token nuevo, y
   solo si la sesión sigue con el token que trajo la petición: de dos identificaciones a la vez
   desde la misma cookie, marca una.
3. **Con la contraseña** (`reidentifyWithPassword`): se comprueba la actual, se marca la sesión, se
   estrena token y se pone la cookie nueva. Si la cookie no se puede poner, la marca queda con un
   token que nadie tiene: la persona vuelve a entrar. Se anota, sin el token.
4. **Con el proveedor.** La cuenta tiene un botón que lleva a la ruta de inicio con
   `purpose=reauth`. La ruta pide la sesión, y la persona y la sesión van selladas en la cookie del
   flujo, que el navegador no puede cambiar. Al proveedor se le pide una identificación nueva
   (`prompt=login`, y `max_age=0`, con el que el estándar le obliga a mandar `auth_time`). A la
   vuelta:
   - la identidad tiene que estar ya enlazada a esa persona: no se enlaza nada ni se pide la
     contraseña. Otra persona o una identidad sin enlazar se rechaza;
   - el token tiene que traer `auth_time`. Edad = `iat − auth_time`, dos horas del mismo reloj, el
     del proveedor. Sin `auth_time`, con `auth_time` posterior a `iat` o con una edad de más de 600 s,
     se rechaza;
   - que el token es de ahora no sale de ninguna hora: lleva el `nonce` del flujo, que vive 10
     minutos;
   - la sesión que trae la cookie del navegador tiene que ser la del flujo, y seguir con el token
     de esa cookie al marcar;
   - la marca es `now() − edad`: una identificación de hace 5 minutos deja 5 minutos de ventana;
   - la vuelta va siempre a `/account`. Un rechazo vuelve a `/account?reauth=failed`, con un aviso.
5. **El límite de intentos** (`SESSION_PROOF_THROTTLE`): un solo contador por sesión,
   `r:<id de la sesión>` (`sessionProofKey`), para volver a identificarse y para cambiar la
   contraseña. Diez fallos entre las dos en 15 minutos bloquean las dos 15 minutos en esa sesión. La
   clave es el número de la sesión, no su token: estrenar token no la reinicia. Acertar la borra.
   Como en la entrada, el intento se cuenta antes de comprobar, para que una ráfaga no pase del
   máximo. No cuenta en el correo ni en la dirección.
6. **El límite que provoca otro, y la salida del dueño.**
   - Los fallos de la pantalla de entrada, que cualquiera provoca con el correo de la persona, ya no
     tocan este contador. Antes (0060) diez fallos en la entrada bloqueaban también el cambio de
     contraseña y el cierre de sesiones. Ahora la dueña, con su sesión, se identifica, ve y cierra.
   - Quien tiene una copia de la cookie comparte la sesión y su contador: puede dejarla bloqueada 15
     minutos y repetirlo. La salida es **salir y volver a entrar**: salir cierra la sesión, y con ella
     la copia; la sesión nueva tiene su contador propio. También le sirve **el proveedor**, que no
     prueba ninguna contraseña y no mira el contador. Y otra sesión suya, de otro navegador, tiene
     su contador aparte.
   - Si quien copió la cookie además bloquea la entrada con el correo (ya se podía antes de esto),
     la dueña sigue teniendo el proveedor, el enlace por correo si la instalación tiene correo, un
     administrador que cierre sus sesiones y la consola.
7. **Quien olvidó la contraseña y entra con el proveedor tiene salida desde la app.** El botón del
   proveedor aparece a quien tiene una identidad de proveedor enlazada, tenga o no contraseña.
   Elegir una contraseña nueva así queda abierto.
8. **Quien no tiene ni contraseña ni identidad de proveedor** ve que desde ahí no puede confirmar y
   que un administrador puede cerrar sus sesiones.
9. **Cerrar mira la marca dentro de la transacción**, con las sesiones de la persona tomadas con
   candado (orden del ADR 0060/0112) y con la hora de ese momento (`clock_timestamp()`), no la del
   comienzo de la transacción: lo que el cierre esperó por los candados cuenta para el plazo.
   `markIdentified` es un `UPDATE` de una sola fila: no forma un ciclo con nadie.
10. **La cuenta no le pregunta nada al proveedor para dibujarse.** El botón sale de las filas de
    cuentas de la persona (`identificationOptions`). Un proveedor caído o colgado no demora la
    pantalla. Quién se identifica lo comprueba la vuelta, con el emisor que publica el proveedor
    (puede escribirse distinto del configurado, por ejemplo sin la barra final).

## Por qué una ventana

El ADR 0060 descartó "una ventana de entrada reciente también para quien tiene contraseña: pedirla
en el momento es más fuerte, y una sesión copiada recién no pasa". La ventana de aquí es otra
cosa: no la abre la entrada, sino una identificación hecha desde la sesión, y esa identificación le
da a la sesión un token nuevo. Una cookie copiada antes, también una copiada recién después de
entrar, queda inútil. El costo es el que se declara: quien copie la cookie nueva dentro de los 10
minutos siguientes ve y cierra sesiones hasta que la marca vence. Para eso tiene que tener el
navegador en ese momento.

## Lo que se supone

- **Un proveedor que no respeta `prompt=login`** puede devolver la sesión que la persona ya tenía
  abierta allá, con su `auth_time` verdadero. Pasa si esa entrada tiene a lo más 600 s, y la ventana
  se acorta en lo mismo (`identified_at = now() − (iat − auth_time)`). Va junto a "entrar no
  cuenta": un `auth_time` de una entrada vieja no se hace pasar por una identificación nueva. Si
  falla, quien tiene el equipo de la persona con la sesión del proveedor abierta se identifica como
  ella, que es el mismo caso que el ADR 0060 ya dejaba abierto.
- **Un proveedor que no manda `auth_time`.** Quien entra solo con él pierde la salida de hoy (la
  "entrada reciente" de hasta 10 minutos del 0060). Le quedan un administrador, el enlace por correo
  si hay correo, y la consola. Nada se pierde: solo no ve ni cierra sus sesiones desde la app.
- **Entre la emisión del token y la vuelta.** La edad se mide hasta `iat`. Lo que pase entre `iat`
  y la vuelta a la app no se descuenta de la marca; lo acota la vida del flujo (10 minutos, con el
  reloj de la app). Con un proveedor que emite el token al canjear el código, como hace el estándar,
  son milisegundos. Con uno que le pusiera a `iat` la hora en que entregó el código, la ventana
  podría empezar hasta 10 minutos después de la identificación de verdad.
- **Relojes.** La edad es una resta de dos horas del proveedor. Las dos puntas de la ventana son de
  la base. Dos horas siguen saliendo del reloj de la app: la vida de la cookie del flujo (10
  minutos, como en toda entrada con el proveedor) y la ventana del límite de intentos (como en la
  entrada). Además la librería rechaza un token vencido según el reloj de la app: un proveedor
  atrasado más que la vida de sus tokens no deja entrar ni identificarse. Falla cerrado.
- **Contar antes de comprobar** (el menor 3 de otro cambio, aquí en el contador de la sesión): más de diez
  identificaciones correctas a la vez desde la misma sesión bloquean esa sesión 15 minutos. Una
  persona no lo hace; si pasa, la salida es la del punto 6.
- **Una cookie de flujo sin el campo `reauth`** (las de antes de esto) es siempre una entrada
  normal. Un flujo de identificación que vence no se puede leer, así que vuelve como una entrada
  rechazada: a la pantalla de entrada con su aviso, no a la cuenta.
- **El botón del proveedor** aparece a quien tiene una identidad de cualquier emisor. Si la
  instalación cambió de proveedor y la persona solo tiene una identidad del anterior, la vuelta le
  dice que el proveedor no confirmó. No identifica a nadie.

En ningún caso se pierde ni se corrompe un dato: lo peor es no poder ver o cerrar sesiones desde
la app por un rato, o ver y cerrar las propias.

## Se descartó

- Pedir la contraseña en cada cierre (0060): quien no tiene contraseña quedaba con una entrada que
  no prueba nada frente al proveedor, y ver la lista no pedía nada.
- Que entrar cuente: una cookie copiada recién después de entrar vería y cerraría sesiones.
- Pasarle `maxAge` a la librería o comparar `auth_time` con la hora de la app o de la base: la
  respuesta dependería de que los relojes coincidan.
- Seguir contando los fallos en el correo y la dirección: cualquiera con el correo le cerraba la
  salida al dueño.
- Leer la descripción del proveedor para decidir el botón: un proveedor colgado demoraba la cuenta
  hasta 10 s en cada carga.

## Pruebas

- `server/auth/account.test.ts`, contra la base: ver y cerrar sin identificarse no hacen nada;
  entrar con la contraseña o con `startSession` no marca; pasado el plazo deja de verse, y lo mide la
  base aunque el reloj de la app esté corrido una hora para cualquier lado; identificarse estrena
  token y la cookie de antes no entra; la marca de otra sesión no sirve; una sesión cerrada o ajena
  no se marca; si la cookie falla la marca queda; el contador compartido (seis y cuatro bloquean las
  dos); estrenar token no lo reinicia; diez fallos en la entrada no le impiden a la dueña
  identificarse, ver, cerrar y cambiar la contraseña; una copia de la cookie que agota el contador,
  y la salida (salir y volver a entrar); una sesión no bloquea a otra; una ráfaga no pasa del
  máximo; acertar borra la cuenta.
- `server/auth/oidc.test.ts`, con el proveedor de prueba: lo que se le pide al proveedor (y que una
  entrada normal no lo pide); la vuelta marca la misma sesión, estrena token y no abre otra; entrar
  con el proveedor no cuenta; la marca descuenta la edad; una identificación de más de 10 minutos,
  sin `auth_time`, con `auth_time` posterior o que no es un número no marca; otra persona o una
  identidad sin enlazar no identifica ni enlaza; otra sesión en el navegador no marca; cancelar en
  el proveedor; una cookie de flujo sin el pedido es una entrada normal; relojes del proveedor y de
  la app corridos; quien olvidó la contraseña se identifica con el proveedor y cierra; el contador
  agotado no frena al proveedor; el emisor escrito distinto.
- De la revisión, en esos dos archivos: una petición en curso con la cookie de antes no ve ni
  cierra; dos identificaciones a la vez marcan una sola; la espera de un candado cuenta para el
  plazo; el plazo y la edad se cortan en diez minutos justos; el mismo `sub` de otro emisor no
  identifica; la vuelta no marca si la sesión estrenó token en el camino o si marcar falla.
- `server/auth/session-lifecycle.test.ts`: renovar la sesión no toca la marca.
- `app/api/auth/oidc/start/route.test.ts`: `purpose=reauth` sella la sesión; sin sesión manda a
  entrar; un proveedor caído vuelve a la cuenta.
- Recorridos: `e2e/cuenta.ts` (escritorio y teléfono) y `e2e/entrar-con-proveedor.spec.ts`.

## Para las tareas que siguen

- Una pantalla nueva que muestre o cambie algo delicado de la cuenta pide la misma compuerta:
  `identifiedRecently(db, sesión)`, en `account.ts`, con la persona, la sesión y el token de la
  cookie de la petición (`getPresentedSession()`). Nunca la marca leída por el número de la sesión a
  secas: una petición que leyó su sesión con la cookie de antes pasaría apenas la dueña se
  identifica. Si cambia algo, la llama dentro de su transacción y con la fila de la sesión ya tomada
  con candado.
- El token de la cookie no va en `CurrentSession`, que recorre toda la app: solo lo trae
  `getPresentedSession()` (`service.readSession`), y es para compararlo, no para guardarlo, anotarlo
  ni mandarlo a una pantalla.
- Toda prueba de contraseña hecha desde una sesión cuenta en `sessionProofKey` con
  `SESSION_PROOF_THROTTLE`, no en las claves de la entrada.
- Nada más que `markIdentified` pone la marca, siempre estrena token y solo marca la sesión que
  sigue con el token de la petición. Ninguna entrada la pone.
- Un flujo del proveedor que tenga que identificar de nuevo usa `begin(next, { reauth })`.
- El proveedor de prueba sabe hacer de proveedor viejo: `authenticatedAt` en la persona,
  `tamper.ignoreReauth`, `tamper.clockSkewSeconds`, y anota lo que se le pide en `authorizations`.

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto, el 23-nov-2026 (PR de revisión sobre `claude/arreglo-234`). No
pasaba sin graves: dos, los dos arreglados, cada uno con una prueba que falla sin el arreglo.

1. **Una petición con la cookie de antes veía y cerraba en cuanto la dueña se identificaba (de la
   fase: abre un acceso).** La marca y el token nuevo se ponen juntos sobre el mismo número de
   sesión, y ver, cerrar y marcar miraban solo ese número. Una petición de quien copió la cookie que
   ya había leído su sesión (todavía válida) y seguía en curso encontraba la sesión marcada y
   pasaba. Reproducido contra la base: la dueña se identifica y, detrás de ella, esperando la misma
   fila, el cierre pedido con la cookie de antes responde `{ ok: true, closed: 1 }` y le cierra la
   otra sesión. En main eso no pasaba: cerrar pedía la contraseña. Quien copió la cookie no necesita
   acertar el momento: le basta mandar cierres seguidos, que hacen fila en los candados de las
   sesiones, hasta que la dueña se identifique. Rompía la frase "la cookie de antes no abre nada".
   - Arreglo: la petición lleva el token de su cookie (`getPresentedSession()`, `SessionRef`) y la
     compuerta lo compara en la misma instrucción que lee la marca (`standingOf`): la lista, fuera de
     transacción; el cierre, dentro de la suya y con las filas tomadas. `markIdentified` marca solo
     si la sesión sigue con ese token. El token no entra a `CurrentSession`.
   - La misma causa, sin abrir nada: dos identificaciones a la vez desde la misma cookie
     estrenaban token las dos. Medido: las dos respondían bien, una sola emitía cookie y la otra
     anotaba `auth.rotated_session_cookie_failed`. No se reprodujo que el navegador quedara con una
     cookie muerta, pero dependía del orden de llegada de las respuestas. Ahora marca una sola; la
     otra responde `session_closed` y no emite nada.
   - En la vuelta del proveedor, si la base falla al marcar, se anota por el registro (que no
     escribe los valores de la consulta) y la persona vuelve a su cuenta con el aviso, en vez de
     dejar el error sin atrapar.
   - Pruebas (`account.test.ts`): "una petición en curso con la cookie de antes no ve ni cierra
     cuando la dueña se identifica", "dos identificaciones a la vez desde la misma cookie: marca una
     sola, y su cookie es la que vale", y "quien vuelve a identificarse con la contraseña estrena
     token…", que antes cerraba con la referencia de antes y ahora exige que no. En `oidc.test.ts`:
     "si la sesión estrenó token mientras la vuelta estaba en curso, la vuelta no marca ni estrena
     otro" y "si marcar falla, la vuelta no marca…".
2. **La espera de un candado le alargaba el plazo al cierre (de la fase por la letra: rompe "a lo
   más 10 minutos"; su alcance es chico).** La comparación usaba `now()`, que dentro de una
   transacción es la hora en que empezó. El cierre espera primero los candados de las sesiones.
   Medido: con la marca a 2 s de vencer y el cierre esperando 4 s una fila, cerró con la marca a
   602 s. El alargue es lo que dure la espera.
   - Arreglo: `clock_timestamp()`, leído con los candados ya tomados.
   - Prueba: "lo que el cierre espera por un candado cuenta para el plazo: si vence esperando, no
     cierra".

**Pruebas que faltaban para frases de la promesa** (el código estaba bien; rompiéndolo, ninguna
prueba daba rojo). Se sumaron:

- el mismo `sub` en otro emisor no identifica ("el mismo sub en otro emisor no es la identidad de
  la persona…");
- el corte de la edad en 600 s justos ("la edad se corta en diez minutos justos: 600 s sirve y
  601 s no"); las pruebas de antes aceptaban cualquier corte entre 300 y 605 s;
- el tamaño de la ventana ("el plazo es de diez minutos justos…"); las de antes aceptaban una
  ventana de entre 9 y 11 minutos.

**Comprobado sin hallazgo:** las 17 de 32 pruebas de main de `account.test.ts` que el PR dice que
fallan, una por una, y por la razón que dice; la entrada conserva su límite por correo y por
dirección (`throttle.ts` solo suma una clave y `auth.test.ts` no cambió); no hay otra ruta, acción
ni API que liste o cierre sesiones propias (las rutas de la librería no se publican, y un
administrador no puede cerrar las suyas por la pantalla de miembros); la cookie del flujo no se
puede cambiar ni mezclar con una entrada; el registro no escribe tokens; el comando de rutas
sensibles da 11 líneas.

**Menores**, para un issue:

1. `markIdentified` no mira que la sesión esté vigente: marca y estrena token en una fila vencida o
   pendiente. Hoy no se llega (los dos caminos leen antes la sesión), pero la función es pública.
2. `changeOwnPassword` (ADR 0112) estrena token por el número de la sesión, sin comparar el token
   de la petición. Un cambio de contraseña y una identificación a la vez desde la misma cookie
   pueden dejar dos cookies emitidas y una sola válida; cuál queda en el navegador depende del
   orden de llegada.
3. Un error de consulta sin atrapar en una página o en una ruta lo imprime el marco, no el
   registro: la app no tiene `onRequestError`, y el mensaje del error trae los valores de la
   consulta. Entre esos valores está el token de la cookie en la lectura de la sesión que hace la
   librería (de antes) y, desde esta revisión, en la lectura de la marca de `/account`. No se
   comprobó con la app corriendo: sale de leer el código.
4. Entre la emisión del token del proveedor (`iat`) y la vuelta puede pasar hasta la vida del flujo
   (10 minutos) sin descontarse de la marca. Queda declarado en "Lo que se supone"; no se arregló.
5. `listOwnSessions` lee la marca y la lista en dos instrucciones: si la marca vence entre las dos,
   la lista sale igual. Son milisegundos.
6. La prueba de la migración hace de "instancia vieja" con SQL escrito a mano, no con el código
   viejo. Alcanza para lo que afirma (no pone ni borra la marca). Mientras una instancia vieja siga
   viva, sus pantallas listan y cierran con la regla anterior: la guía de despliegue ya pide
   detenerlas antes.

## Queda abierto

- Elegir una contraseña nueva después de identificarse con el proveedor (quien la olvidó).
- Aceptar, por configuración, un proveedor que no manda `auth_time`.
- Un flujo de identificación vencido vuelve a la pantalla de entrada, no a la cuenta.

## Migración y dependencias

Una migración, `0036_session_identified_at`: la columna `session.identified_at`, nula, sin valor
por defecto ni índice. Las sesiones abiertas antes quedan sin marca: siguen sirviendo para entrar,
pero tienen que volver a identificarse para ver y cerrar sesiones. Una instancia vieja que escribe
sesiones durante el despliegue no conoce la columna: sus sesiones nacen sin marca, y renovar una no
borra la que tenía. Lo prueba `packages/db/src/migration-0036.test.ts`; sin el "sin valor por
defecto", sus tres pruebas dan rojo. Sin dependencias nuevas.
