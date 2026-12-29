# 0071. Los recorridos no piden superusuario

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión").

Otro pendiente. El vaciado de la base de los recorridos usaba `session_replication_role = replica`,
que solo puede cambiar un superusuario, y la guía no lo decía.

## Decisión

`resetInstallation` (`apps/web/e2e/db.ts`) vacía dentro de una transacción: apaga con
`alter table … disable trigger user` los disparadores propios de cada tabla (el de solo inserción
del registro de auditoría, el de las versiones de datasets), hace `truncate … restart identity
cascade` y los vuelve a encender. Eso pide ser dueño de las tablas, no superusuario. Los
disparadores de las llaves foráneas son del sistema y no se tocan. Si algo falla, la transacción
vuelve atrás y los disparadores quedan como estaban: nunca quedan apagados.

Lo primero que hace esa transacción es pedir, en una sola orden, el candado de `truncate` sobre
todas las tablas (`lock table … in access exclusive mode`). Así una transacción de la app que
está a medias termina antes y el vaciado la espera (revisión, más abajo).

El vaciado no pide más que ser dueño de las tablas. Los recorridos enteros piden más que eso al
usuario de `FLOWS_ADMIN_DATABASE_URL`: crear bases, crear roles, ser dueño de la base a la que
apunta y ver las consultas de otras cuentas (`pg_read_all_stats`). `docs/installation.md` lo dice,
con las órdenes para crearlo, y `apps/web/e2e/permisos.ts` lo comprueba antes del primer
recorrido. (Corregido en la revisión: decía que alcanzaba con `CREATEDB` y `CREATEROLE`.)

Aparte: la tarjeta de partículas de `mixto-variantes.html` muestra el logo estático sin WebGL,
como las otras dos.

## Para las tareas que siguen

- Una tabla nueva con disparador que bloquee el vaciado se cubre sola (se apagan todos los
  disparadores de usuario). Un disparador del sistema que bloquee `truncate` habría que tratarlo
  aparte.
- Un recorrido nuevo que le pida otro permiso al usuario de `FLOWS_ADMIN_DATABASE_URL` lo suma
  en tres lugares: `apps/web/e2e/permisos.ts`, `docs/installation.md` y la prueba
  `apps/web/src/e2e-permisos.test.ts`, que crea el rol con las órdenes de la guía.

## Cambios de la revisión

Revisión después de la fusión (Fable 5.2, esfuerzo alto, 2026-11-20), contra Postgres 16.16. Otro
cambio entró a main sin revisión; la F1-1b volvió a revisarse por tarea. Dos hallazgos graves,
arreglados aquí, cada uno con una prueba que falla sin el arreglo. Los menores quedan para un
issue.

### Grave: con los permisos de la guía los recorridos no pasan

- **Qué pasaba.** La guía, este ADR y el PR decían que al usuario de los recorridos le alcanza
  con `CREATEDB` y `CREATEROLE`, y el PR afirmaba los 70 recorridos con un rol así. Con un rol
  `CREATEDB CREATEROLE`, `rolsuper = false`, y `~/.mixto/e2e-con-turno.sh`: pasan 48 de 70. Fallan
  11 y otros 11 no corren.
- **Qué faltaba**, sumando un permiso por corrida:
  - crear en la base de administración: `crearFuente` hace `create schema` ahí, y diez archivos
    de recorridos caen en su `beforeAll` con `permission denied for database`. Con ese permiso
    solo: 65 de 70;
  - poder escribir en esa base: `conexiones.spec.ts`, "una cuenta que puede escribir se
    advierte", usa al propio usuario como la cuenta que escribe, y sin nada donde escribir el
    conector dice `not_detected`. Siendo dueño de la base pasa;
  - ver las consultas de otras cuentas: `activas()` busca la consulta en `pg_stat_activity`, y
    sin `pg_read_all_stats` el texto de otra cuenta llega tapado. Cuatro recorridos de consultas
    largas fallan: tres se quedan esperando a ver una, y el del tope ve cero donde espera una. Y
    uno pasa sin mirar: "cancelar desde el navegador corta la consulta en la fuente" espera a
    ver cero, y ve cero siempre.
- **Por qué es grave.** El PR afirma una corrida que no se reproduce, y el issue era justamente
  que la guía no decía lo que hace falta: seguía sin decirlo. Además `e2e-con-turno.sh` carga
  `entorno-base.sh`, que pisa `FLOWS_ADMIN_DATABASE_URL` con el usuario `postgres`: exportar otra
  dirección antes no cambia con qué usuario corren.
- **El arreglo.** La guía y `e2e/env.ts` dicen los cuatro permisos y para qué es cada uno, con
  las órdenes para crear el usuario. `apps/web/e2e/permisos.ts` los comprueba una vez, antes del
  primer recorrido (`globalSetup` de Playwright): si falta alguno, no corre nada y dice cuál y
  para qué. Así un recorrido no pasa sin mirar por un permiso que falta.
- **La prueba.** `apps/web/src/e2e-permisos.test.ts` crea un rol con las órdenes de la guía, sin
  superusuario, y con él crea una fuente, ve su consulta y vacía una instalación migrada: no
  quedan filas ni disparadores apagados, y el registro de auditoría sigue sin dejarse vaciar. Al
  rol que solo crea bases y roles la comprobación le nombra lo que le falta, y no ve la consulta
  de la fuente. Con el vaciado anterior la misma prueba falla con `permission denied to
  set parameter "session_replication_role"`: también cuida lo que pedía el issue.
- **Corrido.** Los 70 recorridos con el turno, tres veces: 70 de 70. El guion del turno fija el
  usuario (`postgres`) y la base (`postgres`), así que no corrieron con un usuario de otro
  nombre: en el Postgres del hilo se dejó a `postgres` sin superusuario, con `CREATEDB`,
  `CREATEROLE`, miembro de `pg_read_all_stats` y dueño de la base con `alter database … owner
  to`. Las órdenes de la guía, tal cual, las corre la prueba. Con el mismo usuario sin ser dueño
  de la base ni ver la actividad: no corre ningún recorrido y el mensaje nombra las dos cosas.

### Grave: el vaciado cortaba a la app si tenía una transacción a medias

- **Qué pasaba.** Apagar un disparador toma sobre la tabla un candado que deja leer y no deja
  escribir, tabla por tabla, y recién después `truncate` pide el suyo, el más fuerte. Una
  transacción de la app que ya había leído una tabla y después la escribía (como el primer
  arranque, que mira si hay usuarios y después crea uno) quedaba esperando al vaciado, y el
  vaciado a ella. Postgres cortaba a la app con `deadlock detected` (40P01). Con el vaciado
  anterior esa transacción terminaba y el vaciado la esperaba.
- **Medido**, el vaciado frente a una transacción que lee una tabla y después escribe:

  | Vaciado           | Escribe la misma | Escribe otra, en un orden | En el otro orden |
  | ----------------- | ---------------- | ------------------------- | ---------------- |
  | Antes             | terminan los dos | cae el vaciado            | terminan los dos |
  | El de otro cambio | cae la app       | cae el vaciado            | cae la app       |
  | El arreglado      | terminan los dos | cae el vaciado            | terminan los dos |

- **Por qué es grave.** Funcionaba solo si la app no tenía nada a medias en el momento de
  vaciar, cabía lo robusto y el PR no lo decía. Los recorridos vacían con la app corriendo, y lo
  que el recorrido anterior dejó en marcha (una consulta larga, una carga, la cola) sigue ahí.
  En las corridas de esta revisión no llegó a pasar: ningún `deadlock detected` en el registro
  de Postgres en las cinco corridas completas que se miraron.
- **El arreglo.** La transacción del vaciado pide primero, en una sola orden, el candado de
  `truncate` sobre todas las tablas. Mientras lo espera no tiene tomado nada de la tabla que la
  app está usando, así que la app termina y el vaciado sigue. Queda igual que antes.
- **La prueba.** `apps/web/src/e2e-vaciado.test.ts`: una transacción lee `workspace`, el vaciado
  parte y queda esperando esa tabla, y la transacción escribe en ella. Sin el arreglo, la
  escritura termina con `deadlock detected`.
- **Queda, y es de antes** (menor): una transacción de la app que toca dos tablas en
  el orden contrario al de la lista del vaciado. Postgres corta a uno de los dos (en lo medido,
  al vaciado), y ese recorrido falla en su `beforeEach` con `deadlock detected`.

### Lo que se supone

- **Que la app no toca dos tablas en el orden contrario al del vaciado mientras se vacía.** Si
  pasa, Postgres corta a uno de los dos en un segundo: el recorrido falla en su `beforeEach`, o
  la app anota un error. La transacción del vaciado vuelve atrás entera: no se pierde nada y
  los disparadores quedan encendidos. Es así desde antes.
- La comprobación de permisos mira atributos del rol: pide ser dueño de la base. A quien le dé
  lo mismo por otro camino (permiso de crear en la base y en un esquema, sin ser dueño) le dice
  que falta, y no corre. Si falla esta suposición no se pierde nada: los recorridos no parten.
- La prueba de permisos crea roles: `TEST_DATABASE_URL` tiene que ser de un superusuario, como en
  el control. Si un día no lo es, falla al crear el primer rol, con el error de Postgres.
- Esa prueba borra al terminar sus tres roles y sus dos bases (`mixto_recorridos_*`, con un
  nombre al azar por corrida). Si el proceso muere a la mitad, quedan en el Postgres de pruebas:
  no estorban a otra corrida ni guardan nada que importe, pero la limpieza del ADR 0053 no los
  conoce. Sumarlos queda como menor.

### Comprobado sin hallazgo

- **Los disparadores no quedan apagados.** Sobre el vaciado ya arreglado, cortado a la mitad de
  dos maneras, las dos con todos los disparadores ya apagados: cerrándole la conexión
  (`pg_terminate_backend`) mientras espera en el `truncate`, y haciendo fallar ese `truncate`
  (esta quedó como prueba, en `e2e-permisos.test.ts`). Las filas siguen ahí. Con seis vaciados a
  la vez sobre la misma base: terminan los seis. Y en las siete bases después de tres corridas
  de los recorridos, una de ellas con fallas. Siempre cero apagados. Lo mismo dio el vaciado antes del arreglo.
- **Lo que queda fuera del vaciado.** El turno del primer arranque (`mixto_turns`) no guarda
  filas. Lo que el almacén deja fuera de `public` (un esquema por conexión, sus filas de turno
  en `mixto_data_load` y su rol de lectura) lleva el identificador de la conexión, que es un
  uuid y no sale de una secuencia: un recorrido no encuentra lo de otro. Se acumula hasta la
  corrida siguiente, que hace la base de nuevo; los roles no se van. Las tablas nuevas
  de `public` entran solas, porque la lista sale de `pg_tables`.
- **La tarjeta sin WebGL.** En Chromium con `--disable-3d-apis`, y también devolviendo `null`
  desde `getContext`: la tarjeta muestra el logo y la consola queda limpia, también al pasar el
  cursor y hacer clic. Con WebGL, igual que antes.
- **Nada aflojado.** Otro cambio no cambia ninguna prueba ni ningún plazo, y no toca rutas
  sensibles. Codex no dejó hilos: su revisión falló por cuota.
