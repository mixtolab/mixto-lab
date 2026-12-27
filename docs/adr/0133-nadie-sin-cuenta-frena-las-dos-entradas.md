# 0133. Alguien sin cuenta no frena las dos entradas

Fecha: 2026-11-24. Estado: aceptada, revisada. Arreglo (grave 2 de la frontera
F1-5, N4), que cierra también otro cambio. Toca rutas sensibles: `apps/web/src/server/auth/` (`oidc.ts`,
`rate-limit.ts`, `policy.ts`, `password-hash.ts`, `auth.ts`, `throttle.ts`, `security-log.ts`,
`service.ts`, `account.ts`, `password-reset.ts`, `users.ts`, `instance.ts`, `actions.ts`). Lo marcado
como **propuesta** no lo pedía el plan.

## Qué cambia de ADR anteriores

- [ADR 0125](0125-limite-de-peticiones-oidc-y-pruebas-de-conexion.md): el costo que el equipo aceptó el
  23-nov-2026 (sin `CLIENT_IP_HEADER`, una sola fuente agota la llave de todos `o:g`) se quedó corto:
  el freno se repite cada quince minutos sin fin, y la entrada con contraseña también se frena. Este
  ADR lo arregla. Las tres llaves de la vuelta (`o:g`, `o:a`, `o:f`) ya no se cuentan antes de
  `identityFrom`, sino justo antes de la primera llamada real al proveedor. Su "Queda abierto" de
  otro
  cambio se cierra aquí.
- [ADR 0015](0015-entrada-con-proveedor-oidc.md): el inicio del flujo tiene tope por dirección, y un
  fallo del descubrimiento del proveedor se guarda un rato.
- [ADR 0007](0007-autenticacion.md): la fila de contraseñas del proceso tiene largo máximo.
- [ADR 0122](0122-registro-de-seguridad.md): `auth.sign_in_blocked` gana `by: "queue"`, y
  `request.rate_limited` gana el `scope: "oidc_start"`.

## El problema

1. **La vuelta del proveedor.** `o:g` contaba toda vuelta con cookie y `state` buenos, llegara o no
   al proveedor. Quien empieza 200 flujos (el inicio es público) y vuelve con un código inventado
   agota `o:g`, y la entrada con proveedor se frena para todos quince minutos, una y otra vez.
2. **El inicio** (`/api/auth/oidc/start`) no tenía tope, y si el proveedor no entregaba su
   configuración, cada petición volvía a preguntarle.
3. **La fila de contraseñas** tenía dos turnos por proceso y largo sin fin. 120 entradas inventadas
   dejaban a una buena esperando detrás de todas.
4. **En serverless** `CLIENT_IP_HEADER` era opcional. Sin ella no hay límite por dirección, y quedan
   solo las llaves de todos.

## Qué se decidió

### 1. La llave de todos cuenta solo lo que llega al proveedor

openid-client deja poner un `fetch` propio (`config[client.customFetch]`). Lo usan el canje del
código, las llaves del proveedor y los datos de la persona. La app pone `gatedFetch`, que antes de
llamar pide permiso a la "compuerta" de la vuelta en curso (`AsyncLocalStorage`). La compuerta cuenta
las tres llaves de la vuelta una sola vez, en la primera llamada. Si el límite rechaza, la llamada no
sale y la vuelta termina en `rate_limited`. Si la base no responde al contar, la llamada no sale y la
vuelta termina con ese error. Lo que la librería rechaza sin llamar (un `iss` que no calza, un error
que trae la vuelta) no gasta ninguna llave, como no la gastaban una cookie que no abre o un `state`
que no coincide. El descubrimiento no pasa por la compuerta: lo guarda su propio plazo (punto 2).
Lo que termina en entrada descuenta, como antes.

**El hallazgo que cambia la cuenta.** El proveedor de prueba anuncia
`authorization_response_iss_parameter_supported`, y la reproducción del issue no mandaba `iss`: la
librería rechazaba en local y no llamaba al proveedor. Con `iss=<emisor>`, que cualquiera lee de la
configuración pública del proveedor, un código inventado **sí** llega al canje. Contar solo lo que
llega al proveedor no basta para quien manda `iss`. Lo que lo cierra es la dirección: cada dirección
gasta a lo más 20 vueltas fallidas (`o:a`) y 30 inicios en quince minutos, así que agotar `o:g`
(200) pide al menos 10 direcciones. Por eso el punto 4 hace obligatoria la cabecera en serverless.
En modo servidor sin `CLIENT_IP_HEADER` queda abierto (ver "Lo que no cubre").

### 2. El inicio tiene tope por dirección, y el fallo del descubrimiento se guarda

- **Llave `os:a:{dirección}`**, ventana de 15 minutos, tope `OIDC_START_MAX_PER_ADDRESS`. Solo corre
  con `CLIENT_IP_HEADER`, como `o:a`. Se cuenta antes de sellar la cookie del flujo. Pasado el tope,
  la persona vuelve a `/login?error=oidc_rate_limited` (o a la cuenta, si venía a identificarse de
  nuevo), sin cookie de flujo y sin que la app llame al proveedor. Si algo después del conteo falla
  (por ejemplo, el descubrimiento), el inicio se descuenta.
- **Un inicio que termina en entrada se descuenta**, para que una oficina detrás de una misma
  dirección pueda entrar a la vez. La dirección y la ventana del inicio van selladas en la cookie del
  flujo (`FlowState.start`). Al entrar, la app descuenta en esa ventana. El descuento ocurre una sola
  vez por flujo, gracias a una llave de un solo uso `os:r:{sha256 de la cookie}` (tope 1, ventana de
  10 minutos, lo que vive la cookie). Sin ella, una cookie que entra tres veces (`OIDC_CALLBACK_MAX_PER_FLOW`)
  descontaría tres inicios.
- **Sin dirección.** Con `CLIENT_IP_HEADER` puesta y una petición que no la trae, el inicio y la vuelta
  usan una sola llave compartida, `sin-direccion`, como si todas vinieran de la misma dirección, y
  dejan `auth.address_unresolved`. Antes, una petición así no corría el límite por dirección.
- **El descubrimiento roto se guarda `OIDC_DISCOVERY_RETRY_SECONDS`** desde que se supo. En ese rato
  las entradas con proveedor fallan sin preguntarle, y los inicios que fallan así no gastan cupo.
- **(Propuesta del orquestador) Los dos valores van en la configuración**, en `packages/core/src/config.ts`.
  - `OIDC_START_MAX_PER_ADDRESS`, por omisión **30** (entre 1 y 10 000). Lo bueno se descuenta, así
    que lo que se gasta son los inicios que no terminan: una persona que se arrepiente, recarga o
    vuelve atrás. 30 en quince minutos deja holgura de sobra a una oficina, y es el mismo número que
    la dirección de la contraseña (`ADDRESS_THROTTLE`). Con 3 vueltas por cookie, deja a una dirección
    90 vueltas posibles, que de todas formas topa `o:a` en 20.
  - `OIDC_DISCOVERY_RETRY_SECONDS`, por omisión **30** (entre 1 y 3 600). Un proveedor caído se
    vuelve a preguntar a lo más dos veces por minuto y por proceso. Cuando vuelve, la entrada tarda a
    lo más medio minuto en notarlo.

### 3. La fila de contraseñas tiene largo máximo

- `createTurns(limit, maxWaiting)`. Los turnos del proceso son `createTurns(2, PASSWORD_QUEUE_MAX)`
  con **`PASSWORD_QUEUE_MAX = 32`**. Con la fila llena, la entrada lanza `PasswordQueueFull` **antes
  de encolarse y sin hacer el hash**. better-auth lo recibe como un 429 con código `PASSWORD_BUSY`, el
  servicio responde `reason: "rate_limited"` y la pantalla dice "hay muchas entradas a la vez, prueba
  en unos segundos" (claves `auth.signIn.busy` y `auth.link.busy`, es y en). El correo existente y el
  inexistente reciben lo mismo.
- **Por qué 32.** Una sola dirección no puede llenar la fila: su tope de intentos se cuenta antes de
  comparar (`ADDRESS_THROTTLE`, 30), y 30 < 2 + 32. Lo exige una prueba. **La espera máxima** de quien
  entra a la fila, con el costo de hoy (unos 270 ms por comparación) y 2 turnos: 32 delante, en 16
  rondas, más la propia, unas 17 × 270 ms ≈ **4,6 s**.
- **(Propuesta del orquestador) Un rechazo por fila llena no cuenta como intento fallido.** No se
  probó ninguna contraseña. El after hook descuenta el intento del correo (la dirección ya se
  descontaba en todo lo que no es 401) y anota `auth.sign_in_blocked` con `by: "queue"`.
- **Los caminos de quien ya probó quién es esperan su turno** (`whenFull: "wait"`): cambiar o poner
  contraseña desde la cuenta, usar un enlace de recuperación, crear una cuenta con contraseña, y, tras
  una entrada buena, rehacer un hash viejo o volver a comprobar la contraseña si otra entrada la
  rehízo a la vez. Todos van detrás de una sesión, de un enlace de un solo uso, de quien administra o
  de una entrada que ya salió bien: no los alcanza alguien sin cuenta, y rechazarlos perdería el
  trabajo de una persona que ya se identificó. La confirmación de un enlace con el proveedor pide la
  contraseña por la misma entrada que el formulario, así que con la fila llena también responde
  "hay muchas entradas a la vez".

### 4. Serverless no arranca sin `CLIENT_IP_HEADER`

`dependencyProblems` exige la variable con `RUN_MODE=serverless`. Sin ella, el arranque da
`config_invalid`, la nombra y dice qué poner (la cabecera en la que la plataforma pone la dirección de
quien pide, ver `docs/despliegue/serverless.md`). La guía serverless lleva la nota para quien ya tiene
una instalación y actualiza. El modo servidor no cambia: el compose ya fija la cabecera, y una
instalación propia sin ella sigue arrancando (queda dicho en `docs/instalacion.md`, "El límite de
peticiones").

## Lo que se supone, y qué pasa si falla

- **Que la plataforma serverless pone la cabecera y nadie de afuera la puede escribir.** Si quien pide
  la escribe, inventa direcciones y evade `o:a` y `os:a`. Quedan `o:f` (una cookie sellada no se
  inventa) y `o:g`, que solo cuenta lo que llega al proveedor. No se pierde ni se corrompe ningún dato:
  lo peor es el freno de la entrada con proveedor que había antes.
- **Que libuv tiene al menos 2 hilos** (por omisión tiene 4) **y la máquina al menos 2 núcleos libres.**
  Con menos, las dos comparaciones no corren de verdad en paralelo y la espera máxima crece (con un
  núcleo, unos 9 s); la fila sigue con su largo, así que nada espera sin fin.
- **Que la hora de la base avanza** (ADR 0125). La cookie lleva el comienzo de la ventana del inicio tal
  como lo dio la base. Si la ventana ya cerró cuando la persona entra, el descuento no encuentra la fila
  y no descuenta nada: el lado seguro.
- **Que la base responde.** Si falla al contar, la llamada no sale. Si falla al descontar el inicio,
  queda la cuenta de más y se avisa (`auth.rate_limit_release_failed`).
- **Que la compuerta se ve desde `gatedFetch`.** `AsyncLocalStorage` sigue a la vuelta a través de las
  promesas de la librería. Si una versión nueva de openid-client llamara fuera de ese contexto, la
  llamada saldría sin contar. Las pruebas de la reproducción cuentan canjes reales, así que una
  actualización así da rojo.

## Lo que no cubre (queda abierto)

- **Modo servidor sin `CLIENT_IP_HEADER`.** Una sola fuente que manda `iss` todavía agota `o:g` y frena
  la entrada con proveedor para todos, y puede llenar la fila de contraseñas, que entonces responde
  "hay muchas entradas a la vez" también a quien entra bien (al instante, sin dejarla esperando). No
  es solo un descuido: dejar la variable vacía es lo que la guía indica cuando la app recibe las
  peticiones directo, sin intermediario (el compose del modo servidor sí la fija, con su proxy). La
  prueba `oidc-start-limit.test.ts` lo deja escrito, y `docs/instalacion.md` lo dice junto a la
  variable.
- **Quien tiene cuentas y varias direcciones** puede llenar la fila con contraseñas buenas: cada
  entrada buena se descuenta de su correo y de su dirección. Hacen falta al menos 2 direcciones (30
  cada una) y 4 cuentas (10 por correo) para tener 34 comparaciones a la vez en un proceso.

## Pruebas de main que cambian por diseño

- `packages/core/src/config.test.ts`, `config-redis-plaintext.test.ts`,
  `packages/platform/src/cache/redis.test.ts`,
  `apps/web/src/instrumentation-node.test.ts`, `apps/web/src/deploy-config.test.ts` y
  `apps/web/e2e/env.ts`: las configuraciones serverless suman `CLIENT_IP_HEADER`, porque sin ella ya no
  arrancan. Hay pruebas nuevas de que sin ella no arranca.
- `apps/web/src/server/auth/oidc.test.ts`: "si el proveedor no responde, empezar la entrada falla y el
  intento siguiente vuelve a preguntar" pasa a "…falla, también en el intento siguiente". Volver a
  preguntar enseguida era el defecto. Que no se pregunte mientras dura el fallo guardado lo
  cuenta `oidc-start-limit.test.ts`. Mecánico: los armadores suman `startPerAddress`, `trackAddress`
  y `discoveryRetryMs`.
- `apps/web/src/server/auth/password-hash.test.ts`: `createTurns(1)` pasa a
  `createTurns(1, PASSWORD_QUEUE_MAX)`, sin cambio de lo que comprueba.
- `apps/web/src/app/api/auth/oidc/start/route.test.ts`: dos aserciones de lo que la ruta pasa a
  `begin` suman `request`. Hay pruebas nuevas del rechazo.

## Para las tareas que siguen

- **Una cookie de dispositivo** (una entrada buena reciente desde este navegador) dejaría pasar a quien
  ya entró aunque la fila o `o:g` estén agotadas. Es lo que cierra lo que queda en modo servidor sin
  cabecera, y lo que queda con cuentas.
- **Exigir `CLIENT_IP_HEADER` también en modo servidor** cuando la app está detrás de un intermediario,
  o avisar al arrancar si no está. Hoy no se sabe desde adentro si hay intermediario.
- **La llave compartida `sin-direccion` también en la contraseña.** Hoy, con la cabecera puesta y una
  petición que no la trae, la entrada con contraseña no corre el límite por dirección (solo avisa).
- **Un camino nuevo que compare contraseñas** decide si rechaza con la fila llena (por omisión) o
  espera (`whenFull: "wait"`). Espera solo si va detrás de una identidad ya probada.
- **Una llamada nueva al proveedor** dentro de la vuelta pasa por `gatedFetch` sin hacer nada: cuenta
  la primera y las demás pasan. Una fuera de la vuelta no tiene compuerta y no cuenta.
- **Un error nuevo que cruce de un objeto del proceso a quien lo atrapa** (la fila, el flujo del
  proveedor, la entrada) lleva su marca, como `AppError`: la app carga estos módulos más de una vez
  y `instanceof` contra la clase propia falla entre copias ("Cambios de la revisión", punto 1).

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto, el 24-nov-2026 (PR de revisión sobre `claude/arreglo-467`). No
pasaba sin graves: uno, de la fase, arreglado con una prueba que falla sin el arreglo. La vara
fueron las cuatro promesas del PR. Codex no revisó la punta (falló por el límite de uso de la
cuenta). La compuerta dio verde con las doce declaraciones del PR, y sus razones se sostienen.

1. **Con la fila llena, la app construida no respondía "hay muchas entradas a la vez": respondía un
   error 500 y contaba el intento (grave, de la fase: deja sin cumplir la promesa 3).** La app
   carga `password-hash.ts` tres veces en el mismo proceso: el paso previo (`proxy.ts`), las
   pantallas y las rutas traen cada una su copia (se ve en la salida de `next build`, y es lo que
   ya explica `AppError` en `@mixto/core`). La fila es una sola, de la copia que se carga primero,
   que es la del paso previo. La entrada la arma la copia que primero la pide: la de las pantallas,
   si la primera carga de página del proceso llega sin sesión (es el orden que se midió; que con
   una primera carga con sesión las dos copias coincidan es leído en el código). `entryTurn`
   preguntaba `instanceof PasswordQueueFull` contra la clase de su copia y el rechazo era de la
   otra: no lo reconocía. El error salía sin atrapar, y como no era un error de la librería, el paso que
   descuenta el intento no corría.
   - **Medido contra la salida standalone, por HTTP:** una puesta en marcha y, desde navegadores
     sin sesión, 80 entradas inventadas a la vez y la de la dueña detrás. Antes: 46 de las 80 y la
     de la dueña respondieron 500, y quedaron contados los 81 intentos (34 se compararon). Con el
     arreglo, en otra corrida igual: 44 y la de la dueña reciben el aviso, ninguna responde 500, y
     quedan contados solo los 36 que se compararon.
   - **El arreglo.** `PasswordQueueFull` se reconoce por su marca (`Symbol.for`), igual que
     `AppError`, así que `instanceof` vale entre copias. Prueba: `password-queue-copies.test.ts`,
     con dos copias del módulo y la fila de verdad del proceso.
   - **Lo mismo en el inicio con proveedor.** El flujo es uno por proceso y lo arma la copia de la
     pantalla de entrada; la ruta del inicio preguntaba `instanceof OidcRateLimitedError` con la
     suya. Pasado el tope, la persona veía "no se pudo entrar con el proveedor" y el registro decía
     `auth.oidc.unavailable`, como si el proveedor estuviera caído. El tope sí frenaba. Medido igual:
     el segundo inicio volvía a `/login?error=oidc_failed`; con el arreglo, a
     `/login?error=oidc_rate_limited`. Prueba en `start/route.test.ts`.
   - **Por qué no lo vio ninguna prueba.** Las pruebas de la fila arman su propia fila, y las de la
     ruta, su propio flujo: una sola copia de cada módulo. Los recorridos no llenan la fila.

2. **Lo que se intentó y aguanta.** Medido: la cookie del flujo escrita de otra forma (con
   relleno, con el alfabeto corriente, con los bits sobrantes cambiados) no abre, así que su huella
   no se esquiva; diez vueltas a la vez con la misma cookie llegan tres veces al proveedor; una
   dirección agotada y otra buena a la vez no se confunden; el inicio pedido desde otro sitio
   responde 403 y no gasta cupo (por HTTP); las direcciones IPv6 se cuentan por su prefijo /64.
   Leído en el código, sin correrlo: una invitación repetida hace una sola transformación, porque
   la fila de la invitación se toma antes.

3. **Menores, sin arreglar aquí** (van a issue):
   - **Agotar `o:g` pide 6 direcciones, no 10.** Las ventanas no están alineadas: una dirección
     mete 19 vueltas al cierre de la suya y 20 al abrirse la siguiente, 39 en una misma ventana de
     la llave de todos (medido). El "al menos 10" de este ADR y del 0125 es 200 / 39.
   - **El hueco sin dirección es más ancho que "quien manda `iss`".** Con un proveedor que no
     anuncia `authorization_response_iss_parameter_supported`, el código inventado llega al canje
     sin mandar `iss`: la reproducción del issue, tal cual, agota `o:g` igual que en main (medido
     con un proveedor que no lo anuncia). La prueba "la reproducción del issue" pasa porque el
     proveedor de prueba sí lo anuncia.
   - **Con la cabecera puesta, la contraseña no tiene tope para quien llega sin dirección**, y una
     sola fuente llega así cuando quiere si la cabecera es una lista y no hay `TRUSTED_PROXIES`
     (manda su propia cabecera y la plataforma agrega la real: dos valores, ninguna dirección).
     Medido: 120 entradas de una fuente, 34 comparadas, y la buena de otra dirección recibe
     "muchas entradas a la vez". El supuesto de este ADR dice que en ese caso "queda el freno de la
     entrada con proveedor"; es al revés: el proveedor lo cubre `sin-direccion` y lo que queda es
     la contraseña. Está en "Para las tareas que siguen", no en "Lo que no cubre".
   - **Un solo enlace de recuperación llena la fila sin tope.** Mandado 100 veces a la vez, las 100
     pasan la comprobación del enlace y esperan turno (`whenFull: "wait"`): 100 transformaciones,
     una sola cambia la contraseña, y mientras tanto las entradas de los demás reciben "muchas
     entradas a la vez". "Lo que no cubre" dice que hacen falta 2 direcciones y 4 cuentas.
   - **Más de 30 personas de una dirección a mitad del flujo a la vez:** la 31 recibe el aviso del
     límite hasta que entra una de las 30 (medido: apenas entra una, empieza la siguiente). La guía
     dice que una oficina entera entra a la vez.
   - **Dos instancias con relojes distintos descuentan dos veces el inicio de un flujo.** La cookie
     vence con el reloj del proceso y `os:r` con el de la base: si quien selló va 6 minutos
     adelantado, la cookie sirve todavía cuando `os:r` ya cerró (medido: 2, 1, 0). Lo aprovecha solo
     quien tiene cuenta, y gana un inicio.
