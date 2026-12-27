# 0021. Comando de consola para recuperar una contraseña

Fecha: 2026-11-18. Estado: aceptada. Tarea 21 de F0, pedida por el equipo a partir de lo que dejó
abierto el ADR 0020. Lo marcado como propuesta no estaba pedido.

Lo pedido: un comando para quien opera la instalación, que sirva cuando nadie puede generar el
enlace desde la pantalla. Reutiliza la lógica de la tarea 20, genera un enlace de un solo uso
que vale 30 minutos, no muestra ni guarda contraseñas, deja auditoría, funciona en los modos
servidor y serverless, y queda en la guía de instalación.

## Decisión

- **`reset-link <correo>`**. El código vive en `apps/web/src/ops/reset-link.ts` y llama a
  `createResetLinkAsOperator`, una función nueva de `server/auth/password-reset.ts` al lado de
  las de los otros dos caminos. Usa lo mismo que ellos: el mismo token de 32 bytes, el mismo
  hash en la tabla `password_reset`, el mismo vencimiento (`PASSWORD_RESET_TTL_MS`), el mismo
  reemplazo del enlace anterior y la misma pantalla para usarlo. Usar el enlace no cambia: una
  transacción que cambia la contraseña, borra el enlace y cierra todas las sesiones.
- **Origen nuevo, `operator`**, en `password_reset.origin` (migración 0008, que solo cambia la
  regla de valores permitidos). Un enlace de este origen vale hasta que vence, como uno que
  llegó por correo: no hay administrador cuyo permiso volver a comprobar. Usarlo no da el correo
  por comprobado, porque no demostró nada sobre la casilla. El vencimiento se cuenta con el
  reloj de la base (ver "Revisión").
- **Salida.** El enlace va solo, en una línea, a la salida estándar: es lo único que lleva el
  token, y se puede copiar o pasar a otra orden sin limpiar nada. Todo lo demás (de quién es,
  hasta cuándo vale, en cuántos espacios quedó auditado, o por qué falló) va como registro en
  JSON a la salida de errores, igual que la migración, y nunca lleva el token ni la clave de la
  base. Termina con 0 si generó el enlace, 1 si no pudo y 2 si se lo llamó mal.
- **No toca contraseñas.** No pide ninguna ni cambia la que hay: solo deja el enlace. La
  persona elige la suya al abrirlo. En la base queda solo el hash del token.
- **Auditoría.** Acción nueva, `password_reset.operator_link_created`, sin autor (quien opera
  no es una cuenta de Mixto Lab), en cada espacio de la persona, como el pedido por correo. Al usar
  el enlace queda la fila de siempre, `password_reset.completed`, con `origin: "operator"`.
- **Solo lee `DATABASE_URL` y `APP_URL`**, con las mismas reglas que al arrancar la app. No pide
  los secretos de la instalación: en serverless se corre desde una máquina con el código sin
  copiar más que esas dos variables. El enlace sale de `APP_URL`.
- **Cómo se entrega en cada modo.** En la imagen va armado en un solo archivo,
  `ops/reset-link.mjs`, como la migración (`apps/web/build-ops.mjs`, con esbuild, que ya usaba
  `@mixto/db`). En modo servidor: `docker compose exec app node ops/reset-link.mjs <correo>`, con
  las variables que la instalación ya le pasa a la app. En serverless y a mano:
  `pnpm -s --filter @mixto/web reset-link <correo>` desde el código.

## Propuestas (no estaban pedidas)

- **El comando no pasa por las reglas de los administradores.** Sirve con o sin correo
  configurado, para cualquier rol y también para quien entra con el proveedor de identidad.
  Quien puede correrlo ya tiene la base y sus variables: el comando no le da nada que no
  tuviera. Las reglas de la tarea 20 existen para que administrar un espacio no sirva para
  entrar a otro; aquí no hay espacio de por medio.
- **Busca a la persona por su correo**, sin distinguir mayúsculas ni espacios, y dice si no hay
  cuenta con ese correo. A quien opera no hay nada que esconderle.
- **La fila de auditoría no dice quién operó.** El sistema no sabe quién está en la consola de
  la máquina; lo sabe el registro de la máquina o de la plataforma.
- **El enlace no se manda por correo aunque haya correo.** Uno de los casos es justamente quien
  perdió su casilla.

## Lo que cuesta

- Una migración chica y una acción de auditoría nueva, con su texto en los dos idiomas.
- `esbuild` pasa a ser dependencia de desarrollo de `@mixto/web` (la misma versión que ya usaba
  `@mixto/db`). La imagen pesa 1,2 MB más.
- Una persona sin ningún espacio no deja fila de auditoría: las filas viven en un espacio. Queda
  el registro de la salida de errores. Es el mismo hueco que ya tenía el pedido por correo.

## Para las tareas que siguen

- Otro comando para quien opera va en `apps/web/src/ops/`, con su entrada en `build-ops.mjs` y
  su línea `COPY` en el Dockerfile. La prueba de `reset-link` muestra cómo probar que el archivo
  armado corre solo, lejos del código.
- Si algún día existe un ajuste para apagar la entrada con contraseña (ADR 0020, queda
  abierto), este comando tiene que respetarlo.

## Revisión (2026-11-18)

Otra sesión revisó la tarea con foco en tres cosas: que el enlace de quien opera valga hasta
que vence, que el comando se salte las reglas de los administradores, y que el token salga
solo por la salida estándar. Las propuestas de arriba se aceptan. Tres cosas cambiaron:

- **Los 30 minutos se cuentan con el reloj de la base.** El comando calculaba el vencimiento
  con el reloj de la máquina donde corre. En el modo servidor es la misma máquina de la app,
  pero en serverless y a mano es la de quien opera: con ese reloj adelantado el enlace vivía de
  más, y con el reloj atrasado nacía vencido. Ahora `createResetLinkAsOperator` le pregunta la
  hora a la base. Los otros dos caminos no cambian: los genera la propia app.
- **Aviso cuando la persona entra con el proveedor de identidad** (propuesta de la revisión,
  no estaba pedida). Un administrador no puede generarle enlace a esa persona porque no notaría
  la contraseña nueva (ADR 0020). El comando sí puede, y está bien que pueda: es la salida si
  el proveedor deja de responder, y negarlo solo empujaría a quien opera a escribir en la base
  a mano, sin auditoría. Pero el riesgo es el mismo, así que el comando lo dice: si la cuenta
  tiene una identidad del proveedor enlazada, deja en la salida de errores el aviso
  `ops.reset_link.signs_in_with_provider`. Mira la identidad enlazada en la base, no la
  configuración: el comando sigue leyendo solo `DATABASE_URL` y `APP_URL`.
- **Cada origen tiene su regla escrita.** La vigencia decía "todo lo que no sea de un
  administrador vale hasta que vence". Ahora nombra los tres orígenes, y uno que no conozca no
  vale. Importa al volver a una versión anterior (ADR 0019): una fila que dejó una versión más
  nueva no pasa por una regla que nadie decidió.

Lo que se miró y quedó como estaba:

- **Vale hasta que vence, sin revisar permisos.** Es correcto: no lo generó nadie con un
  permiso que se pueda perder. Usarlo sigue pasando por la misma transacción que los demás.
- **Saltarse las reglas de los administradores.** Quien corre el comando puede escribir en la
  base: con eso ya podía poner una contraseña o dejar un enlace a mano. El comando no le da
  nada nuevo, y a cambio deja auditoría en cada espacio de la persona y cierra sus sesiones al
  usarse. Con correo configurado, además, el aviso de "tu contraseña cambió" llega a la casilla.
- **El token.** Sale solo por la salida estándar. No va en los argumentos (queda el correo, no
  el enlace, en el historial de la consola y en los eventos del contenedor), ni en el registro,
  ni en la auditoría, ni en los errores de la base (el registro les quita los valores). La app
  ya cambia el token por una marca cuando registra la ruta de un enlace. En la imagen, lo que
  escribe una orden corrida con `exec` no va al registro del contenedor.

Queda abierto:

- **Quien perdió su casilla a manos de otra persona.** El comando le devuelve la entrada, pero
  mientras la cuenta tenga ese correo, quien tenga la casilla puede pedir otro enlace desde la
  pantalla de entrada. Hace falta poder cambiar el correo de una cuenta, que no existe todavía.
  Propuesta, sin tarea en el plan.
- El enlace queda a la vista en la consola de quien opera hasta que se usa o vence. La guía
  pide no correr el comando donde lo que sale quede guardado.
