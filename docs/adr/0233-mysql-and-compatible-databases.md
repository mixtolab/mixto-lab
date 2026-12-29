# 0233. MySQL y compatibles: el conector y qué garantiza la solo lectura

Fecha: 2026-12-26. Estado: construida y revisada. F1b tarea 2 (N3). Lo marcado como
propuesta no estaba pedido.

Lo pedido: un conector para MySQL y compatibles (MariaDB, Aurora y Cloud SQL con MySQL) que pase la
suite contra un MySQL y un MariaDB de verdad, con parámetros, cancelación y topes, y que rechace
una escritura. Sin cambiar el contrato del conector (ADR 0022). El contrato alcanzó.

## El controlador

`mysql2` 3.27.0, licencia MIT, compatible con Apache 2.0. Trae ocho paquetes, todos MIT o Apache
2.0 y sin guiones de instalación. Se descartó el controlador oficial de MariaDB por ser LGPL.

Es un solo paquete (`@mixto/connector-mysql`) para las dos familias: hablan el mismo protocolo y
comparten todo el código.

## Dos tipos de conexión: MySQL y MariaDB

**Propuesta** (la decidió el hilo que coordina el proyecto el 2026-12-27; el equipo no la ha aprobado).

El paquete pone dos conectores, `mysql` y `mariadb`, cada uno con su manifiesto. Los servidores no
se comportan igual y lo que un conector declara vale para todo lo que se conecta con él. El caso que
lo pide: para resumir en la fuente una tabla que no cabe (ADR 0226) hay que numerar las filas en el
orden de la consulta. MySQL 8.4 lo conserva; MariaDB 11.4 ignora el `ORDER BY` de una subconsulta y
`ROW_NUMBER() OVER ()` numera las filas según sus valores. Con un solo tipo de conexión, separarlos
después obligaba a convertir las ya guardadas. MariaDB no resumía; desde el
[ADR 0267](0267-mariadb-summarizes-at-the-source.md) también resume.

- La prueba de la conexión avisa si el servidor es del otro tipo, y la conexión tampoco abre: se
  puede guardar sin probar, y el servidor puede cambiar detrás de la misma dirección.
- Se supone que un servidor es MariaDB cuando su `VERSION()` lo dice, y MySQL en otro caso. Si un
  compatible que no es MySQL ni lo dice se conecta como MySQL, nada se escribe ni se pierde; lo que
  pueda hacer distinto se ve al probarlo.
- Un gráfico sobre una tabla que no cabe, en un tipo de conexión que no sabe resumirla, lo dice con su
  texto en `es` y `en` (`source_cannot_group` llega hasta el widget).

## Resumir en la fuente (MySQL)

El equipo aprobó el 2026-12-27 sumar al contrato `dialect.grouping.textRoundsFloats`: MySQL resume
tablas enormes, salvo columnas `FLOAT` y `DOUBLE`. Un `FLOAT` se escribe con seis cifras
(16777216 sale como `16777200`) y el menor o el mayor vuelven con más cifras que las que entrega el
conector. Sobre esas columnas la fuente lista y agrupa, y dice que no puede sumar, promediar, sacar
el menor o el mayor ni filtrar por valor. El motor no distingue `FLOAT` de `DOUBLE`, así que la
regla vale para las dos.

El texto se compara con `utf8mb4_0900_bin`, que distingue mayúsculas, tildes y espacios al final.

**El orden.** MySQL no numera las filas de una subconsulta siguiendo su `order by`: con una unión de
tablas lo pierde. Declara `grouping.losesQueryOrder` (dato de contrato que el equipo aprobó el
2026-12-27): si la consulta del dataset pide un orden, propio o de una consulta que lleva dentro, no
se entrega desde MySQL nada que dependa de él (las primeras filas, con o sin orden pedido por el
widget, las filas filtradas y los grupos sin orden propio) y el widget dice que no puede. Siguen los
totales y los grupos ordenados. Una consulta sin `order by` no promete ningún orden y se responde.

El widget lo dice con su propio texto (`query_order_not_kept`) y sin reintento. Las otras causas
usan el aviso de que hay demasiados datos, tampoco con reintento.

Se supone que el orden está escrito en la consulta: si viene de dentro de una vista, no se ve, y
esas respuestas pueden traer otras primeras filas u otro orden de grupos que la tabla entera. No se
reconoce: leer la definición de la vista pide un permiso que la cuenta de lectura no tiene por qué
tener. Está como límite conocido en `packages/connector-mysql/README.md`. Se
descartó obligar el orden con una pista (`NO_MERGE`) o un `limit`: MySQL no promete ninguno.

Se probó en MySQL 8.4 con 300 formas al azar (`query-pushdown-mysql.test.ts`) sobre una consulta sin
orden, una ordenada por otra columna que la clave y una con unión de tablas. Sin la regla, las de la
unión dan resultados distintos a los del motor.

Declarar `grouping` alcanza a tres cosas más:

- **Permiso por fila.** La primera lectura se filtra en MySQL (ADR 0226). Una política sobre una
  columna `FLOAT` o `DOUBLE` no se escribe allá: la filtra la app.
- **El motor que calcula con el modelo (ADR 0237) no calcula en MySQL:** pide una copia, como antes
  de este cambio. Lee los números aproximados por su texto, que aquí redondea, y parte de su SQL
  (`VALUES` como tabla) no es de MySQL. Lo decide `textRoundsFloats`.
- **Las fórmulas (ADR 0228)** piden además que el conector declare cómo escribirlas, y MySQL no lo
  hace. Cuando lo haga, tienen que tratar `FLOAT` y `DOUBLE`.

## Solo lectura

Tres capas, que no dependen de lo que pueda la cuenta:

1. **Se ejecuta solo lo que empieza como una lectura y entrega columnas.** La primera palabra tiene
   que ser `select`, `with`, `show`, `describe`, `desc`, `explain`, `values`, `table` o un
   paréntesis, y el servidor, al preparar la sentencia, tiene que decir que entrega columnas. Un
   comentario que el servidor ejecuta (`/*!`, `/*M!`) al principio la rechaza.
2. **Cada consulta corre en una transacción de solo lectura**, que se deshace al terminar.
3. **Una sola sentencia**, siempre preparada.

La primera capa existe porque la transacción no basta: probado contra MariaDB 11.4, dentro de ella
corren `analyze table`, `check table`, `cache index` y `set statement tx_read_only=0 for optimize
table`.

Lo que sigue siendo cierto de cualquier conector: la única garantía real es una cuenta que solo lea.
Una función de la base con `SQL SECURITY DEFINER` corre con los permisos de quien la creó; la
transacción impide que escriba datos, no que haga otra cosa que su autor le haya puesto.

- **`LOAD_FILE` se rechaza siempre.** Entrega el contenido de un archivo del servidor a una cuenta
  con el privilegio `FILE`, y para el servidor eso es leer: ninguna de las tres capas lo frena
  (probado en MariaDB). Se rechaza todo texto que contenga `load_file`, también dentro de un texto
  o un comentario; un comentario no parte el nombre de una función. Una vista o una función de la
  base creada por quien sí tiene `FILE` queda fuera de este control.
- **En MySQL, `explain` se rechaza:** al prepararlo no anuncia columnas. En MariaDB sí corre.
- La prueba de la conexión lee `SHOW GRANTS` para avisar si la cuenta puede escribir. Con un rol
  que no está activo, dice que no se sabe.

## Los ajustes de la sesión

Al abrir una conexión se quita el `sql_select_limit` global que pueda traer el servidor, que
recortaría sin avisar el catálogo y los permisos. Antes de cada consulta se fijan UTC, `utf8mb4`, el modo del servidor sin lo que cambia cómo se lee
el texto (`ANSI_QUOTES`, `NO_BACKSLASH_ESCAPES` y los modos compuestos) y los plazos. Una consulta
podría cambiar la zona horaria mientras corre:

- con la indicación `SET_VAR` (MySQL), que repone el valor al terminar: se rechaza la consulta;
- con una función de la base: antes de entregar el último lote se comprueba que la zona y el juego
  de caracteres siguen como se fijaron, y si no, el resultado termina en error. Los lotes
  anteriores ya se entregaron, y el resultado no queda como bueno.

Una función que cambie la zona y la reponga antes de terminar no se detecta: para eso alguien tiene
que haberla creado en la base con ese fin.

## Plazo, cancelación y tope de filas

El plazo lo cuenta el conector con su reloj; el del servidor es el respaldo si el proceso muere.
Cancelar, pasarse del plazo o cerrar la sesión cierra la conexión desde otra (`KILL CONNECTION`) y
el pedido siguiente abre una nueva. Al llegar al tope de filas se corta solo la consulta
(`KILL QUERY`) y la conexión se sigue usando.

Quien canceló o pasó su plazo no espera la respuesta a ese corte. La respuesta tarda lo que
tarde el servidor, hasta los 5 s que el conector la espera: MariaDB 11.4 demora 2 s en contestar el
`KILL` de una consulta que está en `SLEEP` cuando otras sesiones también usan `SLEEP` (comparten un
candado), aunque la conexión cortada recibe su error al instante. El pedido siguiente y el cierre
de la sesión sí la esperan: la sesión no abre otra conexión ni se da por cerrada con un corte sin
contestar. Lo mismo si la cancelación llega mientras se espera el `KILL QUERY` del tope de filas:
la conexión se abandona, porque ese corte todavía puede caerle a lo que corra en ella.

La otra conexión puede no abrirse (un tope de conexiones por usuario, el servidor lleno). En el
tope de filas se lee entonces lo que queda y se bota, dentro del plazo del pedido. En un plazo o
una cancelación la conexión se abandona y la consulta sigue en el servidor hasta que note el corte
o cumpla su propio plazo. Si el pedido de corte salió y no se sabe si llegó, la conexión también se
abandona, para que no le caiga a la consulta siguiente.

Se supone que el número que da `CONNECTION_ID()` es el que entiende `KILL`. Con un intermediario
entre la app y el servidor (un repartidor de conexiones) puede no serlo: ahí el corte falla, la
conexión se abandona y la consulta sigue en el servidor hasta su propio plazo. No se pierde ni se
cambia ningún dato.

## Cifrado

El controlador comprueba el certificado contra la dirección a la que conecta, que es la que revisó
la puerta a la red, así que con `verify-full` compararía con `localhost`. El conector hace la
comprobación él mismo, contra el nombre que escribió la persona y antes de mandar la contraseña,
enganchado en el paso de cifrado del controlador (`connection.ts`). Si otra versión dejara de pasar
por ahí, la conexión falla; y `mysql.tls.test.ts` lo prueba. Por eso la versión del controlador va
fija.

- **Verificar** (por defecto) usa las autoridades en que confía Node. Los servicios administrados
  que firman con una autoridad propia piden agregarla con `NODE_EXTRA_CA_CERTS`. Si el nombre del
  certificado no es el de la dirección que se usa, queda "cifrar sin verificar".
- **Sin cifrar**, MySQL 8 obliga a pedirle su clave pública para mandar la contraseña, y esa clave
  viaja sin verificar. Solo se permite en ese modo, y la ayuda del campo lo advierte.

## Tipos

- `TINYINT(1)` es un entero, no un booleano: admite de -128 a 127. Booleano es `BIT(1)`.
- `TIME` es texto: en MySQL es una duración de hasta 838 horas. La suite de conformidad no prueba
  el tipo `time` en este conector.
- `TIMESTAMP` sale como instante en UTC y `DATETIME` como hora sin zona. Una fecha en cero sale
  nula.
- Los parámetros viajan como texto y la marca les pone el tipo. Un número con más cifras que las
  que guarda el servidor se rechaza antes: el servidor lo recortaría sin avisar.

Nada de moneda, unidades ni formatos: el conector entrega tipos y valores, y cómo se muestran lo
decide quien usa Mixto Lab.

Dos cosas que el servidor hace distinto de lo esperable: `LIMIT {{n}}` con un parámetro da error de
sintaxis, porque la marca va dentro de un `CAST`; y comparar una columna `latin1` con un texto que
no cabe en ese juego de caracteres (un emoji) da error, no cero filas.

## Lo que el motor lee distinto que MySQL

El analizador del motor supone que toda fuente que cita nombres con comillas invertidas tiene
además textos entre tres comillas (`'''…'''`), que MySQL no tiene. Por eso una consulta **con
parámetros** que escriba un texto de una sola comilla como `''''` o `""""` se rechaza
(`parameter_in_quotes`). Escrito `'\''` funciona. No cambia ningún resultado: solo rechaza de más.

No se arregla aquí: el dialecto no dice si hay textos de tres comillas, y para que lo diga hay que
cambiar el contrato del conector, que aprueba el equipo. **Propuesta:** sumarlo al dialecto.

## Variantes y versiones

Probado contra MySQL 8.4 y MariaDB 11.4. **Aurora y Cloud SQL con MySQL no se probaron**: hablan el
mismo protocolo, y quedan como "sin probar" hasta tener una cuenta. Las marcas de los parámetros
piden MySQL 8.0.17 o posterior; en versiones anteriores a las probadas no se comprobó nada y el
conector no mira la versión.

## Lo que cambia fuera de la carpeta

- Los servicios `mysql` y `mariadb` entran a las pruebas que exigen un servicio real (ADR 0107):
  `TEST_MYSQL_URL` y `TEST_MARIADB_URL`, en el CI, en el control local y en la compuerta. La
  compuerta los exige desde un PR posterior al del conector: la copia de main de sus pruebas se
  colgaba si la lista crecía en el mismo PR. Desde entonces esas pruebas sacan la lista de
  `servicios.mjs`. La compuerta no mira todavía qué deja una prueba en MySQL (ADR 0139); cada
  prueba borra lo suyo.
- En el CI, a la compuerta, que es la copia de main, se le pasa la lista de servicios que ella
  conoce. Sin eso, un PR que suma un servicio no podría pasar su propia corrida.
- Un caso de la imagen puede declarar un servidor propio (`servicio`, ADR 0087): la prueba lo
  levanta en su red. Antes solo había un Postgres y fuentes simuladas.
- La función que nombra `mixto.factory` puede crear una lista de conectores, y el paquete trae un
  caso de la imagen por cada uno: `imagen/caso.mjs` y `imagen/caso-<id>.mjs`.
