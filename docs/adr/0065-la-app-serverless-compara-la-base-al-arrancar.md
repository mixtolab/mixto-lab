# 0065. La app serverless compara la base con sus migraciones al arrancar

Fecha: 2026-11-20. Estado: aceptada, revisada. Arreglo (N2), que sale del "Queda
abierto" de otro cambio y de su revisión (ADR 0061, "Lo que se supone"). Toca una ruta sensible
(`packages/db/src/migrate*`): lleva revisión propia. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

Desde el ADR 0061, `runMigrations` falla si la base trae una migración que los archivos no tienen,
y en modo servidor la app no arranca hasta que `migrate` termina (ADR 0016). En serverless la app
no migra: lo hace quien publica. Publicar una versión anterior sin correr `migrate` (volver atrás
sin seguir la guía) no lo comprobaba nadie, y esa versión escribía sobre una base de otra versión,
que no entiende.

## Decisión

1. **Al arrancar en serverless, la app compara el diario de la base con las migraciones que trae.**
   `checkMigrations` (`packages/db/src/migrate-check.ts`) lee el diario y llama a la misma
   comparación de `migrate-journal.ts` (`compareJournal`) que usa `runMigrations`. Se suma
   `compareAtStart`, que añade una clase: **pendiente** (un archivo que la base no tiene). Para
   `migrate` un pendiente es lo normal (es lo que va a aplicar), así que `compareJournal` nunca
   lo devuelve y `runMigrations` queda igual; la app que no migra sí lo frena, porque en
   serverless quien publica corre `migrate` antes.
2. **Es de solo lectura, y no toma el turno.** Manda **una sola sentencia**, un `select` sobre
   `drizzle.__drizzle_migrations`, por el pool de la app: sin transacción, sin `set`, sin
   `create`. Por eso funciona detrás de un intermediario de conexiones en modo transacción, no
   espera a quien migra (el turno del ADR 0054 deja leer el diario) y la conexión que abre es la
   que la primera petición usa. Un `select` toma mientras corre el candado más débil de la base
   (`access share`), que solo choca con quien borra o reescribe la tabla; no hay otro candado.
   Si el diario o su esquema no existen, la base nunca se migró y todo está pendiente: no lo crea.
3. **"No atiende" = la función no arranca.** En `instrumentation-node.ts`, `register` espera la
   comprobación; si no calza o no se pudo hacer, escribe el error y termina el proceso con
   código 1, igual que una configuración inválida. Next no atiende ninguna petición mientras
   `register` no termina (se probó: con el diario bloqueado por otra conexión, una petición que
   llega con el puerto abierto no recibe respuesta, y al morir la app, tampoco). La plataforma ve
   una función que muere al arrancar y el mensaje queda en su registro.
   - **Por qué así y no una respuesta 503 en cada petición.** Se descartó una puerta en
     `proxy.ts`: guardaría el resultado en la instancia (¿cuánto vale un "no calza"?: sin plazo
     queda pegado, con plazo es un parche), tendría que comprobar otra vez en cada petición
     mientras falle, y una ruta que no pase por el `proxy` quedaría abierta. Terminar el proceso
     no necesita estado ni plazo: la instancia siguiente vuelve a comprobar, y en cuanto la base y
     los archivos calzan, arranca sola.
   - **Lo que se pierde:** quien visita ve el error de la plataforma, no uno de Mixto Lab; el texto
     claro está en el registro de la función.
4. **Si no se puede comprobar, tampoco atiende.** La base que no contesta, una clave que no vale o
   archivos de migraciones que no están, dan `MigrationCheckError`: no se arranca "a ciegas". Las
   funciones que nazcan mientras la base se cae mueren y la plataforma las vuelve a lanzar.
   La espera a la base tiene un tope de 10 s (ver "Cambios de la revisión").
5. **El error no muestra secretos ni la dirección de la base.** El del diario ya se armaba solo con
   nombres de archivo, fechas y huellas (ADR 0061). El otro (`MigrationCheckError`) no copia el
   mensaje de la falla de origen, porque el de `pg` nombra el servidor y el puerto y el de la
   lectura de archivos, la ruta: solo lleva un código corto (`ECONNREFUSED`, `28P01`). Cualquier
   otro error del arranque no se escribe tal cual: se escribe que falló, sin su texto. Hay prueba
   de cada camino.
6. **Las migraciones viajan con la app (ADR 0017).** Hasta ahora la construcción de la app no
   traía los `.sql` ni el diario: la ruta de `MIGRATIONS_DIR` apunta al código fuente, que en la
   salida `standalone` no existe. `next.config.ts` pide que viajen los `*.sql` y
   `meta/_journal.json` (`outputFileTracingIncludes`, sin las fotos del esquema), y la app los
   busca desde su directorio de trabajo (`apps/web`, donde `server.js` se coloca solo):
   `../../packages/db/drizzle`. Si no están ahí, no arranca. Se probó con la salida `standalone`
   copiada a otra carpeta.
7. **Modo servidor: no se compara al arrancar (decisión).** Se miró `compose.yaml`, `install.sh`,
   el ADR 0016 y `servidor.md`: `app` no arranca hasta que `migrate` termina bien
   (`service_completed_successfully`), y `migrate` compara con el turno tomado, que es más
   estricto que una lectura suelta (ADR 0061). `install.sh` además detiene las instancias
   anteriores antes de migrar (ADR 0064). Una segunda comparación no cierra ningún hueco del
   camino que Mixto Lab soporta. Lo que sí cubriría es arrancar la imagen de la app sola, sin pasar
   por el compose: eso no es un camino soportado, y quien lo hiciera se saltó también el respaldo
   previo y la espera de `migrate`. **No es por falta de los archivos:** con
   `outputFileTracingIncludes` la imagen ya trae `packages/db/drizzle` dentro de la salida
   `standalone` (además de `/app/drizzle`, que usa `ops/migrate.mjs`), así que activarla en modo
   servidor es quitar la condición de `RUN_MODE` en `instrumentation-node.ts`. Se deja fuera
   porque suma una falla nueva al arranque de una instalación que hoy no la tiene (`pnpm dev` y
   las pruebas con una base sin migrar dejarían de arrancar) a cambio de nada en el camino
   soportado. Si alguna vez el modo servidor admite arrancar la app sola, se vuelve a mirar.

## Lo que se supone

- **Se compara una vez por instancia, al nacer.** Una función que ya está viva (en reposo, o
  caliente) no vuelve a comparar: si después alguien migra la base a otra versión, esa instancia
  sigue escribiendo hasta que muera. Cerrarlo del todo (comparar en cada petición, o con un
  plazo) cuesta una consulta por petición o es un parche con fecha, y el paso 4 de
  `docs/despliegue/serverless.md` ya pide sacar de servicio la versión anterior entera antes de
  migrar. Queda abierto como issue.
- **El directorio de trabajo es `apps/web`.** Lo hace `server.js` de la salida `standalone` al
  arrancar. Una plataforma que ejecute la construcción de otra forma y no encuentre las
  migraciones, no arranca (falla del lado seguro, con un mensaje que lo dice).
- **Los `.sql` llegan sin cambios de bytes** (ADR 0061): `outputFileTracingIncludes` los copia
  tal cual.

## Lo que cuesta

Una consulta y la lectura de los archivos (unas decenas de filas y de huellas ya calculadas) por
cada instancia que nace; la conexión se reutiliza en la primera petición. La medición está en el
PR.

## Cómo se prueba

- `packages/db/src/migrate-journal.test.ts`: `compareAtStart` y que `compareJournal` no devuelve
  pendientes nunca.
- `packages/db/src/migrate-check.test.ts`, con una base de verdad: al día pasa; con una migración
  más nueva, con una pendiente, con una aplicada y editada (la primera y la última) y sin migrar,
  falla y lo dice; no toma el turno (termina mientras otra conexión lo tiene) y solo `access
share` (`pg_locks`); manda una sola sentencia `select` y pasa con una credencial que solo puede
  leer el diario; los errores no traen la dirección, la clave, el usuario, la base ni la ruta.
- `apps/web/e2e/arranque-migraciones.spec.ts`, con la salida `standalone` real en modo
  serverless: con una migración que no conoce, con una pendiente y con una editada termina con
  código 1, dice por qué y no abre el puerto; mientras compara no responde nada; con la base al
  día atiende.

## Cambios de la revisión (2026-11-20)

Revisión propia (PR de revisión sobre la rama). Un hallazgo grave, arreglado, y un
pendiente del PR que se cerró.

1. **La comprobación esperaba a la base sin plazo (grave: se colgaba).** El pool de la app no
   tiene plazo para conectar y la sentencia no tenía ninguno. Con una base que recibe la conexión
   y no contesta (un intermediario de conexiones trabado), o con el diario tomado entero por otra
   sesión, la salida `standalone` quedaba viva para siempre: el puerto abierto, ninguna petición
   atendida y nada escrito en el registro. Se reprodujo con la app construida y un servidor que
   acepta la conexión y calla: a los 45 s seguía igual. El punto 4 decía "si no se puede
   comprobar, tampoco atiende", pero solo era cierto cuando la base contestaba con un error.
   - **Arreglo:** `checkMigrations` tiene un tope para todo, conectar y leer
     (`MIGRATION_CHECK_TIMEOUT_MS`, 10 s). Va por fuera de `pg`, porque el plazo de una sentencia
     del driver no cubre la conexión. Al vencer da `MigrationCheckError` con el código `TIMEOUT`,
     y la función termina con código 1 por el mismo camino de siempre.
   - **Es un plazo, y por qué vale aquí** (regla de la solución robusta): nada funciona "solo si
     la base tarda menos". Vencerlo no deja pasar nada: es "no se pudo comprobar" y la app no
     atiende. No hay otra forma de acotar la espera a un sistema ajeno que no contesta.
   - **Qué se supone y qué pasa si falla:** que una base sana contesta una lectura de decenas de
     filas en menos de 10 s (el PR midió 1 a 3 ms contra un Postgres local; la revisión no lo
     volvió a medir). Una base que tarda más en despertar cuesta un
     arranque fallido: esa función muere con `TIMEOUT` y la siguiente la encuentra despierta. Una
     base que nunca contesta en 10 s tampoco podía atender peticiones. No se pierde ni se
     corrompe nada: la comprobación solo lee.
   - **Lo que queda:** al vencer el plazo con el diario tomado, la sesión de la base que esperaba
     el candado sigue esperando hasta que quien lo tiene lo suelta (la base no nota antes que el
     proceso murió). Solo pasa si alguien toma el diario con `access exclusive`, que nada de
     Mixto Lab hace: el turno de migrar es `exclusive` y deja leer (ADR 0054).
   - Pruebas: `migrate-check.test.ts` (una lectura que no termina nunca; una que falla después
     de vencido el plazo no deja un rechazo sin recibir; un servidor de verdad que acepta y calla,
     sin host, puerto ni clave en el error) y un caso nuevo en el recorrido
     `arranque-migraciones.spec.ts` con la salida real. Las cuatro del paquete fallan sin el
     arreglo.
2. **El error inesperado ya no queda "sin ningún dato".** El PR lo dejaba abierto. Ahora
   `app.migrations_check_failed` lleva `errorClass` y `errorCode`. La clase es el nombre de la
   clase que construyó el error (un nombre del código), no su propiedad `name`, que es un dato
   cualquiera; las dos pasan por una forma estricta y lo que no la cumple no se escribe. Hay
   prueba con errores armados para filtrar (nombre, código y clase con la dirección de la base).

Lo que se comprobó y se sostiene, con la salida `standalone` construida:

- **No atiende ninguna petición.** Con el diario bloqueado, ninguna de ocho rutas contestó
  (`/api/health`, `/login`, `/setup`, `/`, el punto de entrada de tareas, un archivo estático, el
  ícono y `robots.txt`). Next no llama a `register` al construir, y lo espera también en cada
  ruta que no pase por su servidor (`route-module.js`) y antes del `proxy` (`web/adapter.js`);
  leído en el código de Next 16.4.6.
- **Solo lectura.** Con una base vacía dice "pendiente" y no crea el esquema ni la tabla. Con un
  rol que solo puede leer el diario, pasa, y las escrituras de la base no cambian.
- **Nada guardado de una falla.** Con la base caída termina con 1; con la base de vuelta, la
  instancia siguiente arranca y deja una sola conexión, en reposo.
- **Las migraciones de la salida** son las de `packages/db/drizzle`, byte a byte, con su diario,
  y nada más de `packages/db`. La salida copiada a otra carpeta y arrancada desde otro directorio
  compara con las suyas (`server.js` se cambia a su carpeta); sin ellas, no arranca.
- **Modo servidor.** `install.sh` detiene `app` y el programador antes de migrar, y `app` espera a
  `migrate`. No se encontró un camino soportado donde atienda sin haber esperado.

Menores que quedan para un issue (lista en el PR de revisión): el evento del registro se llama
`app.migrations_mismatch` también cuando no se pudo comprobar; los códigos de TLS de Node pasan de
20 caracteres y `MigrationCheckError` los descarta; con `next start` desde el repositorio se
compara con los archivos del repositorio, que son los de la construcción solo mientras el
repositorio no cambie después de construir; y la guía no dice que
cada petición a una versión que no calza lanza una función nueva, con su conexión.

## Para las tareas que siguen

- Un archivo nuevo que la app lea del repositorio en tiempo de ejecución tiene que viajar con la
  salida (`outputFileTracingIncludes`): la ruta del código fuente no existe en la construcción.
- Una clase nueva de diferencia entre la base y los archivos va en `migrate-journal.ts`, con su
  texto y su consejo. Si solo la quiere la app que no migra, va en `compareAtStart`, no en
  `compareJournal`.
- Un error nuevo del arranque que toque la base no se escribe con el mensaje de origen: usa un
  código corto, como `MigrationCheckError`.
