# 0019. Restauración y vuelta a la versión anterior

Fecha: 2026-11-17. Estado: aceptada. Tarea 19 de F0. (El 0018 lo usa la tarea 16.)

## Decisión

- **`deploy/server/restore.sh <respaldo>`** restaura un respaldo de la tarea 14 en la
  instalación de esa carpeta. Comprueba `SHA256SUMS`; se niega si el respaldo viene de una
  versión más nueva que el código (compara la última migración aplicada del respaldo con la
  última que trae la imagen, y si no puede leer alguna de las dos no sigue); sin `--replace` se
  niega si la base ya tiene personas; detiene app, programador, respaldo diario y proxy.
- **Una restauración que falla no cambia nada.** El respaldo se carga con `pg_restore` en una
  base aparte y sus archivos se desempacan en una carpeta aparte (dentro de la de temporales del
  almacén, que la app no ve y el respaldo no copia). Recién cuando las dos cosas salieron bien se
  cambia la base (se borra la vieja y se renombra la nueva) y se cambian los archivos. Las
  huellas solo dicen que la copia es igual a la que se hizo, no que cargue: por eso se prueba
  cargándola antes de tocar lo que hay. Pide espacio para una segunda copia mientras dura.
- **La llave se comprueba antes de abrir la app.** Tras el cambio arranca solo la app (la
  migración lleva un respaldo viejo a la versión actual), sin proxy ni programador: nadie entra
  de afuera y nadie sella nada. Si la llave abre lo guardado, levanta todo. Si no, deja todo
  detenido y lo dice.
- **Comprobación de la llave maestra.** La instalación guarda en `app_setting`
  (`secrets.key_check`) un texto conocido sellado con su llave. La primera llamada al punto de
  entrada de tareas lo crea; si lo selló una llave que ahora solo abre, se vuelve a sellar con
  la de hoy, para que rotar no lo deje sin abrir. `/api/health` dice si abre. Después de
  restaurar, `restore.sh` lo mira como se dice arriba: si la llave de `.env` no es la del
  respaldo, la app no llega a atender a nadie ni a sellar secretos nuevos con una llave que no
  corresponde a lo guardado. Se guarda el texto sellado tal cual: su formato ya lleva versión
  (`mxs1`).
- **La llave se guarda aparte y se trae al instalar** (`MASTER_KEY=… ./install.sh`). Los demás
  secretos se generan de nuevo: no hacen falta para recuperar los datos.
- **Volver a la versión anterior es restaurar el respaldo de antes de actualizar** con el código
  de esa versión. Las migraciones van solo hacia adelante y lo guardado por la versión nueva
  queda en su formato (ADR 0005), así que cambiar solo el código no basta.

## Propuestas que no estaban pedidas

La comprobación de la llave (fila nueva en `app_setting`, sin migración); que `restore.sh` se
niegue sin `--replace` si hay personas; que una instancia con la llave equivocada responda 503 en
`/api/health`.

De la revisión: cargar el respaldo aparte y cambiar al final, para que una restauración que
falla no deje la instalación sin datos; y comprobar la llave con el proxy y el programador
detenidos (antes la app con la llave equivocada quedaba abierta uno o dos minutos).

## Cómo se prueba

- `packages/platform/src/secrets/key-check.test.ts`: se crea en la primera llamada, no abre con
  otra llave y no se pisa, se vuelve a sellar al rotar, una sola fila con cinco llamadas a la vez.
- Recorrido anotado en la bitácora de F0: respaldo de una instalación con datos hechos desde la
  interfaz; instalación borrada entera; instalación nueva con solo la llave guardada; restaurar;
  los datos quedan iguales tabla por tabla, se entra con la misma contraseña; con otra llave la
  app queda detenida; un respaldo de una versión más nueva se rechaza; y una actualización a una
  versión con una migración nueva se deshace con el respaldo de antes de actualizar.
- La revisión repitió ese recorrido con el guion nuevo (bitácora de F0, "Revisión de las tareas
  14, 15 y 19") y sumó: un respaldo que no carga o cuyos archivos no desempacan, con huellas que
  calzan, deja la base y los archivos como estaban; y durante la comprobación con la llave
  equivocada solo corren la base y la app.
