# 0020. Recuperación de contraseña y envío de correo mínimo

Fecha: 2026-11-18. Estado: aceptada. Tarea 20 de F0. Lo marcado como propuesta no estaba pedido.
Desde el [ADR 0060](0060-pantalla-de-cuenta.md), usar el enlace cierra las sesiones con
`closeSessions`, que las toma con candado en el orden de su identificador. Desde el
[ADR 0096](0096-contrasenas-comunes-y-costo-del-hash.md), la contraseña nueva tampoco puede ser
común ni estar hecha casi solo del correo o el nombre de la persona. Lo demás no cambia.

El equipo aprobó dos cosas: el enlace es de un solo uso y vale 30 minutos, y hay un camino sin
correo, en el que un administrador genera el enlace.

## Decisión

- **Dos caminos, un mismo enlace.** Con correo configurado, la persona lo pide en la pantalla de
  entrada y le llega por correo. Sin correo, quien administra el espacio lo genera en Ajustes,
  Miembros, y lo entrega por su cuenta. En los dos casos el enlace abre la misma pantalla.
- **El enlace.** Lleva un token de 32 bytes al azar. En la base se guarda solo su hash
  (SHA-256), en la tabla nueva `password_reset` (migración 0007). Vence a los 30 minutos. Cada
  persona tiene a lo más un enlace: pedir otro reemplaza al anterior. Los vencidos los borra la
  limpieza de cada hora.
- **Abrir el enlace no lo gasta.** Los filtros de correo y las vistas previas abren los enlaces
  antes que la persona. El enlace se gasta al cambiar la contraseña, no al mirarlo.
- **Usarlo es una sola transacción** que toma la fila del enlace con candado: cambia la
  contraseña, borra el enlace, cierra **todas** las sesiones de la persona y olvida sus intentos
  fallidos de entrada. Usado desde dos pestañas a la vez, sirve una sola vez. Después nadie
  queda dentro: la persona entra con la contraseña nueva.
- **La respuesta no dice si la cuenta existe.** La pantalla responde lo mismo para cualquier
  correo bien escrito. Y tarda lo mismo: el tope se cuenta antes de mirar si hay cuenta, y
  buscarla, crear el enlace y mandar el correo ocurre después de responder. Si el correo no
  sale, lo sabe quien opera (queda en el registro), no quien pidió.
- **Tope de pedidos**, con la misma tabla `auth_throttle` de la entrada y claves aparte: 3
  pedidos por correo y 20 por dirección de red, por hora. Pasado el tope, el pedido se rechaza
  durante una hora. La dirección de red solo cuenta si la instalación dijo en qué cabecera
  viene (`CLIENT_IP_HEADER`), igual que en la entrada.
- **El enlace sale de `APP_URL`**, nunca de la dirección con que llegó la petición: así una
  petición con otro nombre de servidor no consigue un correo con un enlace hacia otro sitio.
- **Auditoría.** Tres acciones nuevas: `password_reset.requested` (pedido por correo, sin
  autor porque no se sabe quién pidió), `password_reset.link_created` (lo generó un
  administrador, con su nombre) y `password_reset.completed` (la persona cambió su contraseña;
  dice por qué camino llegó el enlace, quién lo generó y cuántas sesiones se cerraron). El
  pedido y el cambio quedan en cada espacio de la persona; el enlace generado, en el espacio
  desde el que se generó. En las filas nunca va el token ni su hash. Un pedido por un correo
  sin cuenta no deja fila: no hay espacio donde anotarlo.
- **El token no queda escrito.** No va al registro ni a la auditoría, la página pide al
  navegador no mandar su dirección a otros sitios, y el registro de peticiones rechazadas
  cambia el token de la ruta por una marca (también el de las invitaciones).
- **Envío de correo mínimo.** Un adaptador SMTP en `@mixto/platform`, que F4 reutiliza. Se
  configura con `SMTP_HOST` y `MAIL_FROM` (los dos o ninguno), y opcionales `SMTP_PORT` (587),
  `SMTP_SECURITY` (`starttls`, `tls` o `none`), `SMTP_USER` y `SMTP_PASSWORD`. Con `starttls` y
  `tls` el cifrado es obligatorio y el certificado se comprueba: si el servidor no ofrece
  cifrado, el correo no sale. `none` manda en claro y no admite usuario ni contraseña. Los
  correos van en texto plano y su texto sale de las claves de idioma, en el idioma de la
  persona.
- **Librería del protocolo.** `nodemailer`, fijada en la versión exacta 10.6.0. Hablar SMTP con
  sus cifrados y codificaciones no se escribe a mano. Se le cierra el acceso a archivos y a
  direcciones, y toda llamada tiene un tope de 15 segundos.

## Propuestas (no estaban pedidas)

- **Un administrador solo genera el enlace de alguien si podría hacerlo en todos los espacios
  de esa persona.** La cuenta es una sola para toda la instalación: quien elige su contraseña
  entra a todos sus espacios. Sin esta regla, administrar un espacio serviría para entrar a
  otro. Si la persona también está en un espacio que quien pide no administra, no hay botón y
  la acción se rechaza.
- **Nadie se genera un enlace a sí mismo.** Quien tuviera abierta la sesión de otra persona
  podría quedarse con la cuenta. Tampoco a alguien con un rol más alto que el propio (la misma
  regla que ya rige para cambiar a un miembro).
- **El enlace de un administrador vale mientras él siga pudiendo generarlo.** Se vuelve a
  comprobar al abrirlo y al usarlo: si a quien lo generó lo quitaron o le bajaron el rol, o la
  persona entró a otro espacio, el enlace que quedó hecho ya no sirve.
- **A quien puede entrar con el proveedor de identidad no se le genera enlace** (revisión de la
  tarea). Vale para quien ya tiene una identidad enlazada y para quien tiene el correo
  comprobado, porque a esa persona el proveedor la enlaza sin pedirle la contraseña (ADR 0015).
  No le hace falta el enlace: entra con el proveedor. Y si un administrador le cambiara la
  contraseña, ella seguiría entrando como siempre sin notarlo, mientras él guarda una
  contraseña de su cuenta para cuando ella tenga más permisos o entre a otro espacio. Con eso
  la regla de todos los espacios dejaría de valer con el tiempo. Solo rige si la instalación
  tiene un proveedor configurado, y se vuelve a comprobar al abrir y al usar el enlace.
- **Con correo configurado, el camino del administrador se cierra.** La persona pide su enlace
  sola, y un enlace que pasa de mano en mano es más débil que uno que llega a la casilla.
- **Aviso de "tu contraseña cambió"** a la casilla de la cuenta, cuando hay correo. Si no fue
  su dueño, se entera.
- **Cambiar la contraseña con un enlace que llegó por correo deja el correo como comprobado.**
  Quien lo abrió demostró que la casilla es suya. Eso afecta a la entrada con proveedor (ADR
  0015): a una cuenta con el correo comprobado ya no se le pide la contraseña para enlazarla.
- **Una cuenta sin contraseña** (entraba solo con el proveedor) queda con una al usar el enlace.
- **Los números del tope**: 3 por correo y 20 por dirección de red, por hora.
- **El contrato de permisos (ADR 0006) suma un cambio de miembro**, `resetAccess`, y un motivo
  de rechazo, `self_target`. Las reglas que ya estaban no cambian.
- **`password_reset` es la tabla 17 de F0.**

## Lo que cuesta

- Una dependencia nueva (`nodemailer`) y seis variables de entorno opcionales.
- Los recorridos de punta a punta levantan una segunda instalación, con correo, además de la
  de siempre: que una instalación mande correos se decide al arrancar. Son 2 recorridos más
  (9 pruebas en total) y unos segundos más de arranque.
- En modo serverless, mandar el correo después de responder depende de que la plataforma deje
  terminar ese trabajo. La guía lo pide como requisito cuando se configura el correo.

## Queda abierto

- **La única persona propietaria de una instalación sin correo no tiene quién le genere el
  enlace**, y lo mismo quien está en espacios sin un administrador en común. Resuelto en la
  tarea 21 (ADR 0021): un comando de consola para quien opera la instalación, que genera el
  enlace con su fila de auditoría. Sirve también para quien perdió su casilla en una
  instalación con correo, donde los administradores ya no generan enlaces.
- Con correo y con proveedor de identidad a la vez, quien entra solo con el proveedor puede
  crearse una contraseña pidiendo el enlace. Si una instalación quiere que se entre solo con
  el proveedor, hace falta un ajuste que apague la entrada con contraseña; hoy no existe.
- Sin `CLIENT_IP_HEADER` no hay tope por dirección de red, solo por correo: alguien puede pedir
  enlaces para muchos correos distintos. A cada casilla le llegan a lo más 3 por hora. El
  límite general por origen le corresponde a la línea base web (S2).
- Una persona sin ningún espacio puede recuperar su contraseña por correo, pero no queda fila
  de auditoría: las filas viven en un espacio.
- No se comprueba si la contraseña nueva aparece en filtraciones conocidas. Rige la misma regla
  de largo que al crear la cuenta. (Desde el [ADR 0096](0096-contrasenas-comunes-y-costo-del-hash.md)
  se rechazan además las comunes de una lista que viaja con la app; revisar filtraciones en línea
  sigue abierto.)

## Revisión (2026-11-18)

Otra sesión revisó la tarea con foco en seguridad. Las propuestas de arriba se aceptan: cada
una cierra un camino concreto para quedarse con una cuenta ajena o para saber si existe. Tres
cosas cambiaron:

- **Entrar con la contraseña de antes justo mientras cambia ya no deja una sesión viva.**
  Comprobar una contraseña tarda una fracción de segundo. Una entrada que empezaba antes del
  cambio y terminaba después dejaba una sesión abierta con la contraseña vieja, porque nacía
  cuando el cambio ya había borrado las demás. Quien conociera la contraseña vieja y probara
  entrar sin parar podía sobrevivir al cambio. Ahora la entrada mira la contraseña guardada
  antes y después de comprobarla, esperando a un cambio que esté en curso, y si cambió anula
  su propia sesión. Rige para toda entrada con contraseña (`signIn` en `server/auth/service`).
  Quien cambie una contraseña tiene que tocar la fila de la cuenta antes de borrar las sesiones.
- **A quien puede entrar con el proveedor de identidad no se le genera enlace** (ver las
  propuestas).
- **La limpieza de cada hora borra las cuentas de intentos sin uso** (`auth_throttle`). Antes
  solo se borraban después de una entrada buena, y la pantalla pública de recuperación deja una
  fila por cada correo distinto que alguien escriba: la tabla podía crecer sin tope. Se borran
  las filas sin bloqueo vigente y sin intentos en las últimas 2 horas, el doble de la ventana
  más larga; una prueba cuida que ese plazo nunca quede más corto que una ventana.

Lo que se miró y quedó como estaba: el enlace no se puede reusar ni adivinar; la respuesta y
su demora no dicen si la cuenta existe; el enlace sale de `APP_URL`; el token no llega al
registro ni a la auditoría; un administrador no gana con el enlace nada que no tuviera ya en
ese momento; y marcar el correo como comprobado solo ocurre con un enlace que llegó a la
casilla, después de cerrar las sesiones y cambiar la contraseña de quien estuviera dentro.

Riesgo que queda, anotado: quien genera un enlace puede usarlo él mismo. En una cuenta que
solo entra con contraseña eso se nota, porque su dueña ya no puede entrar y tiene que pedir
otro enlace, que cierra todo otra vez. Queda en la auditoría de cada espacio de la persona.
Un aviso dentro de la app al entrar ("tu contraseña cambió con un enlace que generó tal
persona") lo haría visible antes; es propuesta para las pantallas de cuenta.

## Para las tareas que siguen

- **Roles a medida.** La regla de todos los espacios decide hoy con los roles de fábrica. Cuando
  un espacio tenga roles a medida, `decideResetAccess` tiene que recibir los de cada espacio:
  sin ellos, un rol que no conoce cuenta como un rol sin permisos.
- **Cambiar el correo de una cuenta** (pantallas de cuenta) tiene que borrar su enlace de
  recuperación pendiente y dejar el correo como no comprobado.
- **Cualquier otro cambio de contraseña** toca primero la fila de la cuenta y después borra las
  sesiones, dentro de una transacción, para que valga el cuidado de la entrada.

- **F4 (avisos y envíos)** usa `createMailerFromConfig` y `Mailer` de `@mixto/platform`, y las
  mismas variables. El texto de cada correo va en las claves de idioma, bajo `mail`.
- El servidor de correo de prueba (`@mixto/platform/testing/smtp`) sirve para probar cualquier
  envío sin salir de la máquina.
- Quien agregue otra ruta con un token en la dirección la suma a `pathForLog`.
