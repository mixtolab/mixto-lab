# 0007. Autenticación: correo y contraseña, sesiones en la base y límite de intentos

Fecha: 2026-11-17. Estado: aceptada; dos puntos cambiados por el
[ADR 0058](0058-cabeceras-de-seguridad-y-politica-de-contenido.md): salir es una ruta y no una
acción, y por https la cookie de sesión va con `__Host-`. El [ADR 0060](0060-pantalla-de-cuenta.md)
hace las pantallas de cuenta que aquí quedaban abiertas, y desde él `revokeUserSessions` dice
cuántas sesiones cerró y las toma con candado en el orden de su identificador. El
[ADR 0096](0096-contrasenas-comunes-y-costo-del-hash.md) cambia cómo se guarda la contraseña. El
[ADR 0112](0112-vida-maxima-tope-y-la-sesion-anterior.md) les pone a las sesiones una vida máxima y
un tope por cuenta, y cierra la sesión de la cookie al volver a entrar.
Lo marcado como propuesta no estaba pedido y espera al equipo.

## Decisión

- **Librería.** Better Auth, con la versión fija, sobre las tablas `user`, `session`, `account`
  y `verification` que ya existían. Se arma en un solo archivo (`apps/web/src/server/auth/auth.ts`)
  y el resto de la app usa lo que exporta `server/auth`.
- **Solo correo y contraseña.** El registro abierto está apagado. Las cuentas nacen por
  invitación o en la puesta en marcha, con `createUserWithPassword`, que corre dentro de la
  transacción de quien llama.
- **No se publican las rutas de la librería.** Se entra y se sale por acciones del servidor.
  Así no queda expuesto nada que no usamos (cambio de correo, borrado de cuenta y otras).
- **La sesión vive en la base y se lee en cada petición**, sin copia en la cookie. Borrar la
  fila corta el acceso en la petición siguiente (`revokeUserSessions`).
- **Cookie.** Solo para el servidor (`HttpOnly`), `SameSite=Lax`, y solo por https cuando
  `APP_URL` es https. Va firmada con `AUTH_SECRET`: quien lea la base no puede armar una cookie
  con el identificador que encuentre ahí. Por eso el identificador se guarda tal cual.
- **Duración.** Siete días sin uso. Con uso se renueva sola, a lo más una vez por día, al
  cargar una página. Se renueva en `proxy.ts` porque es el único lugar por donde pasa toda carga
  de página y donde se puede reescribir la cookie; las páginas solo leen.
- **Límite de intentos.** Diez fallos seguidos con el mismo correo bloquean el siguiente
  intento, también si trae la contraseña buena. El límite va enganchado a la entrada de la
  librería, no a la pantalla: cualquier camino que llegue a ella pasa por él.
  - El intento se cuenta antes de comprobar la contraseña y se borra si resultó bueno. Con un
    candado por fila, varios intentos a la vez no pasan del máximo.
  - Un correo que no existe se cuenta y se bloquea igual que uno que existe, y recibe la misma
    respuesta. El bloqueo no delata quién tiene cuenta.
  - Se guarda la huella del correo, no el correo.
  - Vive en la base (tabla `auth_throttle`), no en memoria: sirve con varias instancias y en
    modo serverless.
- **Peticiones desde otro sitio.** `proxy.ts` rechaza toda petición que cambia algo y viene de
  un origen distinto de `APP_URL`. Además pone el identificador de la petición.
- **Correo en minúsculas.** Se compara y se guarda en minúsculas, y la base lo exige en `user`
  y en `invitation` (migración `0005`).

## Propuestas (no estaban pedidas)

- **Contraseña de 12 a 128 caracteres**, sin reglas de composición.
- **Bloqueo de 15 minutos**, y dos fallos separados por más de 15 minutos no cuentan como
  seguidos.
- **Límite por dirección de origen**: 30 fallos desde la misma dirección la bloquean 15
  minutos, para quien prueba muchos correos. Solo corre si la instalación dice de qué cabecera
  sale la dirección (`CLIENT_IP_HEADER` y, si hay una cadena de intermediarios,
  `TRUSTED_PROXIES`). Sin eso no se confía en ninguna cabecera, porque quien pide puede
  escribirla.
  - Igual que con el correo, el intento se cuenta antes de comprobar la contraseña: una ráfaga
    de intentos lanzados a la vez desde una dirección no pasa de 30. Si el intento no terminó
    en "correo o contraseña incorrectos" (entró bien, o el correo ya estaba bloqueado), se
    descuenta. Entrar bien no borra los fallos de la dirección, porque la comparten varias
    personas.
  - Si está configurada la cabecera y una petición no trae una dirección en la que confiar
    (falta, o trae varias y no hay `TRUSTED_PROXIES`), el límite por dirección no corre para
    esa petición y queda un aviso en el registro (`auth.address_unresolved`).
- **Tabla nueva `auth_throttle`**: es la tabla número 15 de F0; el plan decía 14.
- **Sesión de siete días que se renueva con el uso.**

## Lo que cuesta

- Cualquiera que sepa un correo puede bloquearle la entrada 15 minutos a esa persona fallando
  diez veces. Es el costo de bloquear por correo, que es lo que pide la tarea. El bloqueo vence
  solo y no cierra las sesiones ya abiertas.
- Sin dirección de origen configurada, alguien puede llenar `auth_throttle` probando correos
  distintos. Las filas viejas se borran en cada entrada buena.
- Si más de 30 personas de una misma dirección (una oficina detrás de una sola salida) entran
  en el mismo instante, alguna puede recibir "demasiados intentos" por un momento: mientras se
  comprueban, sus intentos cuentan. Se levanta solo en cuanto entran; basta reintentar.
- **Cómo se guarda la contraseña.** La transforma la librería con scrypt (N=16384, r=16, p=1,
  32 MB por intento) y una sal al azar por contraseña; nunca queda en claro ni en el registro.
  Es más liviano que el mínimo que hoy recomienda OWASP para scrypt (N=131072, r=8, p=1): se
  dejó así porque cada intento de entrada paga ese costo, también los de quien ataca. Los
  parámetros no van guardados junto a la contraseña transformada; el día que se suban habrá que
  reconocer el formato de hoy y volver a transformar cuando la persona entre. (Cambiado por el
  [ADR 0096](0096-contrasenas-comunes-y-costo-del-hash.md): ahora es scrypt con N=131072, r=8,
  p=1, con los parámetros guardados junto al hash, y el formato de antes se rehace al entrar.)

## Queda abierto

- **Recuperar la contraseña.** Ninguna tarea de F0 lo cubre y necesita envío de correo. Hasta
  que exista, a quien la olvide hay que crearle la cuenta de nuevo.
- **Entrada con proveedor externo** (tarea 13). Hecha, ver ADR 0015: no publica las rutas de
  la librería ni guarda los tokens del proveedor.
- **Limpieza periódica** de sesiones vencidas y de `auth_throttle`: conviene pasarla a una
  tarea programada (tarea 12).
- **Pantallas de cuenta**: cambiar la contraseña y cerrar las otras sesiones.

## Para las tareas que siguen

Desde `apps/web/src/server/auth`:

- `getSession()` y `requireSession()`: quién pide. La segunda lanza `unauthenticated`.
- `createUserWithPassword(tx, { email, name, password })`: crea la persona con su contraseña.
  Lanza `validation_failed` o `conflict`. No abre sesión.
- `startSession(userId)`: abre la sesión de alguien recién creado. Solo en una acción del
  servidor o una ruta, donde se pueden escribir cookies.
- `revokeUserSessions(tx, userId)`: cierra las sesiones de alguien, por ejemplo al quitarlo.
- `normalizeEmail`, `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`.
- Acciones `signInAction` y `signOutAction` en `server/auth/actions`.
