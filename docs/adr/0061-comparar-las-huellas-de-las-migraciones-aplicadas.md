# 0061. Comparar las huellas de las migraciones aplicadas

Fecha: 2026-11-20. Estado: aceptada, revisada. Arreglo (N3), decidido por el equipo el
19-nov-2026 como complemento del [ADR 0048](0048-una-migracion-en-main-no-se-edita.md) y de otro cambio.
Toca una ruta sensible (`packages/db/src/migrate*`): lleva revisión propia. Lo marcado como
propuesta no estaba pedido.

## Qué pasaba

Drizzle anota en `drizzle.__drizzle_migrations` la huella de cada migración que aplica y su fecha
del diario, pero no las compara: aplica lo que tenga una fecha posterior a la última anotada. Otro
cambio impide fusionar una migración de main editada, pero no mira una base que ya quedó distinta de
los archivos. Eso pasa si:

- se editó una migración antes de la regla del ADR 0048;
- se restauró una copia de la base hecha por otra versión;
- se corre una versión de la app que no es la que migró la base, en particular al volver a una
  versión anterior después de migrar: la base trae migraciones que esa versión no tiene, y su
  código escribiría sobre un esquema que no entiende.

## Decisión

1. **Qué se compara.** `runMigrations`, dentro del turno de migrar (ADR 0054) y antes de aplicar
   nada, lee todas las filas del diario y las compara con la carpeta de migraciones:
   - Cada fila con la migración de **su misma fecha** (`created_at` contra la fecha del diario de
     la carpeta, como texto: exacta). La huella tiene que ser igual.
   - La huella de los archivos es la que calcula drizzle (`readMigrationFiles`: SHA-256 del `.sql`
     entero, tal cual). No se recalcula aquí: se usa la que ya trae, la misma que drizzle anotó.
     El nombre de cada migración sale del diario de la carpeta (`meta/_journal.json`), porque
     `readMigrationFiles` no lo devuelve.
   - La comparación va **después de tomar el turno** y de dejar el índice único (ADR 0054, punto
     7). Con el turno tomado nadie anota en medio, y una instancia que esperaba compara con lo que
     la otra dejó anotado, no con lo de antes (prueba). Con las fechas ya únicas, cada fila tiene a
     lo más un archivo con el que compararse.
   - La transacción de migrar fija su nivel de aislamiento en `read committed`, tenga la base el
     que tenga por defecto: es lo que hace cierto el punto anterior. Ver "Cambios de la revisión".
2. **Tres clases de diferencia, y las tres hacen fallar sin aplicar nada:**
   - **Editada.** La fila y el archivo de su fecha tienen otra huella. Una migración ya aplicada
     se cambió.
   - **Aplicada sin archivo.** Una fila a la que ningún archivo de esta versión corresponde por
     fecha (o que no tiene fecha: la columna lo admite). La base está más adelante que el código,
     o viene de otra rama.
   - **Saltada (propuesta).** Un archivo con fecha anterior a la última aplicada y sin fila.
     Drizzle lo saltaría para siempre y nada lo avisaría: la base queda sin una migración que los
     archivos dicen que tiene. En main no puede pasar (`scripts/check-migrations.mjs` exige fechas
     estrictamente crecientes), pero sí en una base que migró desde una rama y después recibió
     main.
     Una lista vacía quiere decir que la base es un prefijo exacto de los archivos y lo que falta
     está pendiente de verdad.
3. **Qué pasa con una fila aplicada que los archivos no tienen: falla, no avisa y sigue.** La
   razón está en cómo se vuelve atrás una instalación: la única vuelta atrás que Mixto Lab sostiene
   es restaurar el respaldo de antes de actualizar, porque las migraciones solo van hacia adelante
   y la versión anterior no abre lo que guardó la nueva
   ([restaurar.md](../despliegue/restaurar.md), ADR 0005 y 0019). Sin esta comparación, poner el
   código viejo sobre la base nueva no encuentra nada pendiente, `migrate` termina en verde y la
   app vieja arranca y **escribe sobre una base que no entiende**. Con ella, `migrate` falla y
   `app` no arranca: en modo servidor la app espera a que `migrate` termine bien (`compose.yaml`).
   Avisar y seguir dejaría pasar justo eso.
4. **El error dice qué, con qué huellas y qué hacer.** `MigrationJournalError` (un `AppError`,
   código `conflict`), con la lista de diferencias en `problems` y en `details`. El mensaje trae,
   por cada diferencia, el nombre de la migración, su fecha y las dos huellas (la del archivo y la
   que anotó la base), y después qué hacer según la clase. Si hay más de diez, cuenta el resto.
   Termina diciendo que no se aplicó nada y que no hay forma de saltarse la comprobación.
5. **El error no muestra secretos.** Se arma solo con nombres de archivo, fechas y huellas. No
   lleva el SQL, ni rutas, ni la dirección de la base ni nada de la conexión. Una huella de la base
   que no tenga la forma de una (64 caracteres hexadecimales: una base tocada a mano) se corta a 80
   caracteres y se cita entre comillas. El registro ya oculta contraseñas en los textos
   (`scrub`). Hay prueba de que el mensaje no contiene la dirección ni la contraseña de la base.
6. **Cómo se sale de una diferencia.** No hay variable, opción ni ajuste que acepte una diferencia:
   la comprobación no se salta. Se sale haciendo que la base y los archivos coincidan, y eso pasa
   por el repo o por quien opera la base:
   - **Editada:** se deja el archivo como estaba (`git checkout`) y el cambio va en una migración
     nueva al final del diario (ADR 0048). Si la base la migró otra versión, se corre esa versión.
   - **Aplicada sin archivo:** se corre la versión que migró la base, o se restaura el respaldo de
     antes de actualizar (`docs/despliegue/restaurar.md`).
   - **Saltada:** se crea la base de nuevo, o se restaura un respaldo anterior a la última
     migración que anotó.
     Quien opera la base puede corregir el diario con SQL (es su base), pero eso no se hace desde la
     app ni desde ninguna opción de ella.

## Lo que se supone

- **Los archivos `.sql` llegan sin cambios de bytes a cada máquina.** La huella es la del archivo
  tal cual: otro fin de línea (CRLF por LF) es otra huella. Git ya no los cambia: `.gitattributes`
  fija el fin de línea de `packages/db/drizzle/*.sql` en LF (y el de todo el repositorio), y esa
  regla le gana a la conversión de la máquina (`core.autocrlf`). La imagen del modo servidor copia la carpeta tal cual. Queda
  supuesto que nadie copia el código por un medio que reescriba los fines de línea, y que no
  queda un clon con conversión hecho antes de esta regla (hoy no hay ninguna instalación,
  el registro interno). Si falla, falla del lado seguro: no aplica nada y nombra las migraciones;
  se sale clonando de nuevo. Ver "Cambios de la revisión".
- **Todo lo que está en main tiene una sola versión en la historia de main.** Se verificó el
  19-nov-2026 recorriendo la historia y no se supuso (ver "Cómo se verificó"). Una base creada
  desde cualquier punta de main pasa la comparación.
- **Una base creada desde una rama de trabajo puede no pasar.** Una migración corregida en una
  rama antes de entrar a main (ADR 0048, punto 2) deja su versión vieja en las bases de esa
  rama. Esas bases no son de una instalación: se crean de nuevo.
- **`migrate` es el punto donde la app deja de arrancar.** Lo es en modo servidor (la app espera a
  `migrate`, y `install.sh` falla). En serverless, `runMigrations` corre "antes de publicar cada
  versión" (`docs/despliegue/serverless.md`): publicar una versión vieja sin pasar por ese paso
  no la comprueba. Era un hueco: lo cierra el [ADR 0065](0065-la-app-serverless-compara-la-base-al-arrancar.md)
  (la app serverless compara al arrancar), en las versiones que lo traen.

## Cómo se verificó que main no trabe ninguna base

El issue pedía comprobar que ninguna migración tiene dos versiones en la historia de main. Se
recorrió, no se supuso:

- Los 78 PR fusionados a main tienen su commit de fusión en la cadena de primeros padres de main
  (`git log origin/main --first-parent`, 79 commits: los 78 y el primero). Esos son los únicos
  estados que tuvo main. Hay más commits en la historia completa (449), de las ramas de trabajo:
  ahí, ocho migraciones tienen más de una versión (la 0006, la 0011 y otras), porque se corrigieron
  en la rama antes de entrar, como permite el ADR 0048. Nunca estuvieron en main.
- Sobre esos 79 estados, por cada `.sql` de `packages/db/drizzle/`
  (`git log origin/main --first-parent --format=%H -- <archivo>` y el blob de cada commit): una
  sola versión cada uno. Lo mismo para cada entrada del diario (tag, fecha, `breakpoints`,
  `version`): 22 entradas, 22 combinaciones distintas, ninguna con dos versiones ni dos fechas
  iguales. Ningún `.sql` se borró ni renombró en la cadena de main.
- La 0011, que la revisión de la tarea 9 corrigió en su lugar, entró a main una sola vez (ya con la corrección; la revisión otro cambio fue a la rama de la tarea).
- Una base creada desde main, por `runMigrations` y por el `migrate` de drizzle, pasa la
  comparación: lo prueban "deja el mismo diario que drizzle" y "una base que migró drizzle pasa".

## Lo que cuesta

- Una base restaurada o creada desde una versión que no es una punta de main no pasa. Es lo que
  se busca; el error dice qué hacer.
- `migrate` lee todo el diario en cada corrida (unas decenas de filas) y las huellas ya las
  calculaba para leer los archivos.
- Una diferencia en la base deja de poder resolverse por la vía fácil de "correr otra vez". Quien
  opera tiene que decidir entre la versión que migró y el respaldo.

## Cómo se prueba

- `packages/db/src/migrate-journal.test.ts` (sin base): la comparación sobre lo leído, cada clase
  de diferencia, la fecha exacta, las filas sin fecha, el nombre de cada migración y la forma del
  mensaje.
- `packages/db/src/migrate.test.ts`, "las huellas de lo ya aplicado", sobre una base de prueba y
  una carpeta armada con `migrationsFolderWith`, con una migración pendiente en cada caso de
  falla:
  - archivos sin cambios: pasa, aplica lo pendiente, y correrlo otra vez no hace nada;
  - con la primera y con la última migración aplicada editadas en la carpeta: falla, nombra la
    migración, trae las dos huellas, no aplica la pendiente ni cambia el diario, y el mensaje no
    trae la dirección de la base ni su contraseña;
  - tres formas de fila sin archivo (la base más adelante que los archivos, una fila sin fecha y
    una más vieja que todo): falla sin aplicar nada;
  - un archivo más viejo que la última aplicada y sin fila: falla (propuesta);
  - una instancia que espera el turno compara con lo que la otra anotó mientras ella esperaba;
  - dos instancias a la vez sobre una base ya migrada con una pendiente: la aplican una sola vez;
  - una base migrada por el `migrate` de drizzle pasa.
- De la revisión, en el mismo bloque, con la base en `repeatable read` y en `serializable` por
  defecto: la versión anterior que espera el turno mientras la nueva migra falla con una fila sin
  archivo, y dos instancias a la vez aplican lo pendiente una sola vez sin que ninguna falle. Sin
  fijar el aislamiento, fallan las cuatro.
- De la revisión, en `migrate-journal.test.ts`: git contesta `eol: lf` para cada `.sql` de la
  carpeta (`git check-attr`), y ninguno trae un retorno de carro. Sin `.gitattributes`, la primera
  falla.
- De la revisión, fuera del paquete (`node --test`, sin la caché de `turbo`):
  `deploy/install.test.mjs`, qué respaldo nombra `install.sh` y qué versión deja anotada cuando
  la versión no arranca; y `deploy/line-endings.test.mjs`, que git saca con LF todo archivo del
  repositorio.
- Con la comparación quitada, siete de las diez pruebas de ese bloque fallan (las tres que pasan
  son las de "sin cambios", la de drizzle y la de dos instancias, que no deben cambiar). Siguen pasando las del turno
  (ADR 0054) y las de `migration-0005` y `migration-0027`, que migran en dos tandas con carpetas
  que son prefijo de la carpeta de verdad.

## Para las tareas que siguen

- Toda migración nueva entra al final del diario, con fecha mayor que la última (ADR 0048):
  cualquier otra cosa hace fallar `migrate` en las bases que ya la aplicaron, y ahora la falla es
  la de este ADR.
- Si una tarea arma una carpeta de migraciones para una prueba y migra la misma base dos veces
  con carpetas distintas, la segunda tiene que traer a la primera como prefijo exacto (mismo SQL y
  misma fecha en cada migración). `migrationsFolderWith` da la misma fecha a su primera migración
  extra, así que dos carpetas hechas por separado chocan en ella.
- Un cambio al esquema de `drizzle.__drizzle_migrations` (si una versión nueva de drizzle lo
  cambia) tiene que revisar `compareJournal`: asume `hash` y `created_at`.
- Una migración nueva se escribe con fin de línea LF, como las genera drizzle. Git la guarda y la
  saca así (`.gitattributes`); la prueba "los bytes de las migraciones" avisa si no.
- Todo archivo de texto del repositorio sale con LF (`.gitattributes`). Un archivo que necesite
  otro fin de línea, por ejemplo un dato de prueba con CRLF, se marca `-text` ahí: si no, git lo
  guarda con LF.
- Queda abierto: comprobar también al arrancar la app, solo de lectura, para el modo serverless.

## Cambios de la revisión (2026-11-20)

Revisó Fable 5.2, esfuerzo alto. Dos hallazgos graves, arreglados cada uno con su prueba; lo demás
se reprodujo.

### Grave 1: con otro nivel de aislamiento en la base, la comparación miraba un diario viejo

El PR afirmaba que la instancia que espera el turno compara con lo que la otra dejó anotado. Es
cierto solo si la transacción corre en `read committed`. La transacción partía con `begin` a
secas, así que tomaba el nivel que la base tenga por defecto (`default_transaction_isolation`, que
quien opera puede poner por base o por rol). Con `repeatable read` o `serializable`, una
transacción mira la base como estaba en su primera sentencia, y esa sentencia (los ajustes de
`DEAD_CLIENT_SETTINGS`) va antes de esperar el turno. Al recibirlo, lee el diario de antes.

Medido contra Postgres, con la base en cada uno de esos dos niveles:

- **La versión anterior espera el turno mientras la nueva migra.** No tiene nada pendiente, no ve
  la fila que la nueva anotó y termina en verde. Es justo el caso del punto 3: `migrate` pasa y la
  app vieja arranca sobre una base que no entiende. La comparación no dice nada.
- **La que espera trae otro SQL con la misma fecha** (la prueba del turno de este ADR). No sale
  `MigrationJournalError`: aplica lo suyo y falla al anotar. En `repeatable read`, con 23505, por
  el índice del ADR 0054; en `serializable`, con 40001. La base deshace lo que hizo.
- **Dos instancias iguales con una migración pendiente.** La segunda la aplica otra vez y falla
  (`CREATE TABLE` de lo que ya existe). Esto ya pasaba con otro cambio, antes de este PR: se comprobó
  con el `migrate.ts` de `ef1e250`. Nada queda aplicado dos veces, por el índice, pero la
  condición "dos a la vez siguen migrando de a una" no se cumplía.

Arreglo: la transacción empieza con `begin transaction isolation level read committed`
(`BEGIN`, en `migrate.ts`). Cada sentencia ve lo confirmado hasta ese momento, así que lo que se
lee con el turno tomado es lo que hay. Es el nivel con que ya corrían las migraciones en toda base
que no lo cambia. No se reordenaron las sentencias para tomar el turno primero: eso solo
funcionaría mientras nadie agregue una lectura antes.

### Grave 2: un clon con conversión de fines de línea trababa una base buena

El PR lo dejaba como supuesto y como pendiente. Se reprodujo: un clon de esta rama con
`core.autocrlf=true` saca los 22 `.sql` con CRLF (`git ls-files --eol`: `i/lf w/crlf`), y con esa
carpeta `runMigrations` sobre una base buena falla con las 22 como editadas. El consejo del error
(dejar el archivo como estaba) no sirve: en git los archivos son los mismos. El caso real es
serverless, donde `migrate` se corre "desde el proceso de publicación o desde tu máquina"
(`docs/despliegue/serverless.md`): una vez desde una máquina con conversión y otra desde una sin
ella. Antes de este PR no importaba, porque nadie comparaba.

Tenía que cerrarse ahora y no después: hoy ninguna base tiene anotadas huellas de archivos con
CRLF, y fijar los fines de línea más tarde trabaría a las que sí las tuvieran.

Arreglo: `.gitattributes` en la raíz, con `packages/db/drizzle/*.sql text eol=lf`. Comprobado con
un clon con `core.autocrlf=true` después del cambio: los `.sql` salen con LF y con las mismas
huellas.

### Lo que se comprobó y se sostiene

- **La historia de main, rehecha.** Sobre la cadena de primeros padres de `origin/main` (80
  estados al revisar; 79 en `ef1e250`, con 78 PR, como dice el PR), el diario de cada estado es
  prefijo exacto del siguiente por fecha y huella, las fechas van estrictamente en orden y ningún
  `.sql` trae CRLF. Es más de lo que miró el PR (una sola versión por archivo): descarta también
  una migración que hubiera entrado en medio. 22 migraciones, ninguna con dos versiones.
- **La huella.** `readMigrationFiles` de drizzle 0.45.4 calcula el SHA-256 del texto del archivo
  entero, y su `migrate` anota esa huella con la fecha del diario. Una base migrada por drizzle o
  por la versión anterior pasa.
- **La clase "saltada" es correcta.** El `migrate` de drizzle 0.45.4 aplica solo lo que tiene
  fecha mayor que la última anotada (`pg-core/dialect.js`): un archivo más viejo sin fila no se
  aplicaría nunca. Una base de main no puede tenerlo: `scripts/check-migrations.mjs` exige fechas
  en orden estricto y el CI lo corre, y la historia lo confirma. Dos ramas que entran en otro
  orden no lo producen: la segunda tiene que volver a generar su migración para pasar esa
  comprobación.
- **El archivo armado y la imagen.** `dist/migrate.mjs` no lleva el SQL adentro: lee la carpeta
  `../drizzle`, que la imagen copia tal cual. Corrido contra una base de prueba, y dentro de la
  imagen en la prueba de la vuelta atrás.
- **El error.** Con una fila sin archivo, con el diario ilegible (una columna renombrada) y con una
  fecha repetida, la línea del registro no trae la dirección ni la clave. Un texto con forma de
  dirección puesto a mano en `hash` sale con la clave tapada.
- **La vuelta atrás, corrida de verdad en los dos modos.**
  - Servidor, con Docker, en un proyecto de compose aparte: instalar, actualizar a una versión
    con una migración nueva, volver el código y `./install.sh`: `migrate` se niega y la app no
    arranca. `./restore.sh --replace` con el respaldo de antes de actualizar termina, la tabla
    nueva no está y todo queda arriba. El respaldo de la versión nueva se rechaza con el código
    anterior.
  - Serverless, sobre el Postgres de prueba: respaldo con el `pg_dump` de la guía, migrar a la
    versión nueva, `db:migrate` de la anterior falla; restaurar el respaldo y `db:migrate` de la
    anterior pasa.
- **Lo que afirma el PR.** Con la comparación quitada fallan siete de las diez pruebas del bloque.
  Las pruebas de `migrate.test.ts` que venían de otro cambio y de su revisión no cambiaron: el PR solo
  agrega.

### Tres menores arreglados después (2026-11-20)

El orquestador pidió arreglar tres de los menores antes de fusionar, porque el primero lo
empeoraba este mismo cambio: con la comparación, la vuelta atrás del modo servidor pasa siempre
por un `install.sh` que falla.

- **`install.sh` en la vuelta atrás.** Al volver el código a la versión anterior, la migración se
  niega sobre la base que dejó la nueva, y el guion nombraba como "el respaldo de antes de esta
  actualización" el que acababa de tomar, que es de la base nueva; además dejaba `MIXTO_VERSION`
  en la versión nueva, y los respaldos de después de restaurar anotaban una versión que no corría.
  Ahora:
  - Reconoce la vuelta atrás con datos, no con el texto del registro: la imagen de esta versión
    quedó hecha (por eso construir y levantar van por separado) y el respaldo que acaba de tomar
    anota una última migración posterior a todas las del diario de este código.
  - Dice que el fallo es el esperado y nombra el respaldo que sirve: de los de antes de
    actualizar, el más nuevo que hizo esta versión (`mixtoVersion`) **y** que no trae una
    migración posterior a las de este código (`lastMigrationAt`). La versión sola no alcanza: se
    repite si se va y se vuelve dos veces, y `install.sh` corrido dos veces sin restaurar deja un
    respaldo con esta versión anotada sobre la base nueva. Si ninguno cumple, lo dice y no nombra
    ninguno.
  - Lee las fichas (`manifest.json`) por el servicio de respaldo, que es quien las escribe, y no
    desde la máquina. En Linux ese servicio corre como administrador y deja las carpetas cerradas
    (`umask 077`): quien corre `install.sh` puede no tener permiso para abrirlas, y el guion
    caería sin avisar a nombrar el último por orden. Si no logra leerlas, lo dice, no nombra
    ninguno y la versión anotada vuelve a la que estaba.
  - Deja anotada la versión de este código, que es la que corre cuando `restore.sh` termina y
    vuelve a crear el servicio de respaldo. Si la imagen no alcanzó a construirse, la versión
    vuelve a la que estaba, como antes. Una actualización hacia adelante que falla sigue igual.
  - `docs/despliegue/restaurar.md` dice que ese aviso es el esperado y qué hacer.
- **Fines de línea de todo el repositorio.** `.gitattributes` lleva `* text=auto eol=lf`, además
  de la línea de las migraciones. Es la misma causa del grave 2: un clon con conversión dejaba con
  CRLF los guiones de `deploy/server`, que así no corren ni en la máquina ni en los contenedores.
  Es una regla para todo y no una lista, para que un guion nuevo quede cubierto sin anotarlo. No
  cambia nada en el índice (ningún archivo estaba guardado con CRLF) y lo binario no se toca.
- **La vuelta atrás en serverless.** El error de una fila sin archivo manda también a
  `docs/despliegue/serverless.md`, que ahora tiene [Going back to the previous version](../despliegue/serverless.md#going-back-to-the-previous-version) con lo que se
  corrió: respaldo antes de migrar, restaurar en una base vacía, `db:migrate` de la versión
  anterior en verde y recién entonces publicar. Restaurar encima de la base nueva no sirve:
  `pg_restore` se niega, y forzado con `--clean` deja las tablas de la versión nueva con un diario
  que dice que no se aplicaron, sin que `db:migrate` lo note.

Corrido de verdad con Docker sobre el commit del arreglo, en un proyecto de compose aparte:
instalar, actualizar a una versión con una migración nueva, volver el código y `./install.sh` dos
veces, sin restaurar entre una y otra. Las dos veces el aviso dice que es lo esperado y nombra el
primer respaldo, no los recién tomados. Con esa orden, `restore.sh --replace` termina; `.env` y el
servicio de respaldo quedan con la versión anterior, y un respaldo tomado después la anota. Con un clon hecho con `core.autocrlf=true`, ningún archivo
sale con CRLF. La vuelta atrás de serverless se corrió con las órdenes de la guía, tal como están
escritas, contra el Postgres de prueba; restaurar con el respaldo de un Postgres administrado no
se probó.

**Lo que se supone ahora.** Entre el `install.sh` que falla en la vuelta atrás y el
`restore.sh`, `.env` anota la versión de este código y la base todavía es la de la nueva. Un
respaldo tomado en ese rato (el diario, o el de otro `install.sh`) anota una versión que no es la
de su base. Si pasa, no se pierde nada: `restore.sh` lo rechaza con el código anterior porque
mira las migraciones y no la versión, y `install.sh` no lo nombra. Anotar bien ese rato pide que
`restore.sh` escriba la versión al terminar, sabiendo de qué versión es la imagen; no se hizo
aquí.

### Menores, sin cambio (van a issue)

- `details.problems` lleva la huella que anotó la base sin cortar; el mensaje sí la corta. Una
  base tocada a mano puede dejar una línea de registro muy larga.
- Ninguna prueba fija cómo calcula drizzle la huella (SHA-256 del archivo): si una versión nueva
  la calculara de otra forma, las pruebas pasarían y toda base dejaría de calzar. Falta una que
  la compare con una huella calculada aparte.
- Con una fecha repetida en el diario, quien opera ve el error crudo de crear el índice (23505),
  sin decir qué hacer. Viene del ADR 0054.
- Con todas las migraciones como editadas, el consejo del error no menciona los fines de línea.
- `.gitattributes` está en la raíz y no entra en lo que `turbo` mira para la tarea `test` de
  `@mixto/db`: si alguien lo borra, la prueba que lo cuida puede salir de la caché sin correr.
  La de `deploy/line-endings.test.mjs` corre sin esa caché.
- En una actualización hacia adelante que falla, `install.sh` sigue nombrando el último respaldo
  por orden y anotando la versión anterior aunque la migración nueva haya alcanzado a correr.
  Salió al arreglar la vuelta atrás; no se tocó.
- Por lo mismo de las carpetas cerradas, en Linux `restore.sh` necesita permiso para leer el
  respaldo que se le da (comprueba sus huellas desde la máquina). Es anterior a este cambio y no
  se comprobó en una máquina Linux: sale de leer `compose.yaml` y `backup.sh`.

### Lo que queda

- En serverless, publicar una versión anterior sin correr `migrate` no se comprueba (ya anotado).
- Un proceso detenido con el turno hace esperar a los demás sin plazo: es otro cambio, que espera una
  decisión.
