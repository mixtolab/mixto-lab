# 0059. El plazo de cada lote en el conector de Postgres

Fecha: 2026-11-19. Estado: aceptada, revisada (ver "Cambios de la revisión"). Arreglo (N4). Cambia cómo lee el conector de Postgres ([ADR 0026](0026-conector-de-postgres.md)). Lo
marcado como propuesta no estaba pedido.

El 2026-11-20 se sumó el arreglo (`client_encoding`), al final: "Cambios del arreglo". Esa parte también está revisada: "Cambios de la revisión del arreglo".

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-20), contra Postgres 16.16 y
17.12. Dos hallazgos graves, los dos arreglados con su prueba. Lo demás aguantó: ninguna tanda
corre sin plazo, lo que no cabe en un cursor no entrega filas ni deja escribir, y las pruebas
nuevas fallan con el código de main.

1. **El texto de quien escribe la consulta viajaba en un pedido simple.** La copia de la consulta
   (punto 7) iba como comentario `--` al comienzo del pedido de cada lote, y ese pedido aceptaba
   varias sentencias. Que no se ejecutara dependía de una sola cosa: de cómo lee un comentario el
   servidor de la fuente.
   - Hoy no se rompe. Lo que se midió:
     - en 16.16 y 17.12, por pedido simple, un comentario `--` seguido de cada carácter de ASCII
       (del 1 al 127) y de los saltos y espacios de Unicode (U+0085, U+2028, U+2029 y otros):
       solo `\n` y `\r` lo terminan;
     - las conversiones de codificación que el servidor trae por defecto, con la función
       `convert`, buscando un salto o un nulo en lo convertido. En 16.16 y 17.12: toda secuencia
       de uno y de dos bytes de cada conversión, toda secuencia de tres bytes de las trece
       codificaciones de varios bytes, y cada punto de código desde UTF-8 hacia cada codificación
       de servidor. Ninguna hace aparecer un salto;
     - no se probaron las secuencias de cuatro bytes (GB18030, EUC_TW, MULE_INTERNAL).
   - Pero el ADR decía que, si lo supuesto falla, no se pierden datos, y no era cierto. Con la
     limpieza de la copia quitada, la prueba dejó la tabla en 0 filas, con la credencial que
     escribe. Y lo supuesto es de la fuente del cliente, no del Postgres de prueba: otra versión,
     o un servidor que habla el mismo protocolo con otro analizador.
   - Había una forma que no depende de eso, así que era un parche donde cabía lo robusto.

   **Arreglo:** el pedido de un lote ya no es un pedido simple. Son sentencias preparadas, una
   detrás de otra, en un solo pedido con un solo cierre (`BatchRequest`):
   - la primera es el `fetch`, con la copia como comentario **al final**. La sesión no escribe
     nada después del texto de la persona;
   - las que siguen fijan `transaction_timeout` (donde existe) y el plazo ocioso, como antes.

   En una sentencia preparada el servidor no acepta más de una sentencia, y lo que siga al `fetch`
   sin separarse es un error de sintaxis. Con la limpieza quitada, ahora la tabla queda entera en
   los 24 casos de las pruebas de la copia (el lote falla con error). Quien administra la fuente
   ve lo mismo en `pg_stat_activity`: `fetch forward n from "mixto_read" -- <consulta>`. Los
   recorridos de consultas largas no cambiaron y pasan.
   - **Por qué un solo pedido y no dos.** El plazo ocioso tiene que quedar fijado antes de que el
     servidor se ponga a esperar. Con el `fetch` en un pedido y el plazo en el siguiente, entre
     los dos el servidor espera con el que puso la consulta.
   - Hay una prueba que mira lo que viaja por el cable, con un intermediario entre la sesión y el
     servidor: ningún pedido simple lleva texto de la consulta, ni al leer por lotes, ni al
     rechazar lo que no es una lectura, ni al estimar. Con el código anterior falla.
   - Otra arma a mano una copia sin limpiar (con `\n`, con `\r`, con una y con varias sentencias)
     y la manda con la credencial que escribe: el servidor rechaza el pedido entero (42601) y la
     tabla queda entera.
2. **Si la fuente cortaba la conexión mientras se abría la sesión, se caía el proceso.** Al abrir,
   la sesión lee dos ajustes de la fuente (punto 4). Esa lectura quedó entre el momento en que la
   sesión empieza a escuchar los errores de la conexión y el momento en que declara su estado. Si
   la conexión se caía justo ahí, el aviso tocaba una variable que todavía no existía, y el error
   (`ReferenceError`) saltaba fuera de todo llamado: eso tumba el proceso entero. Basta una fuente
   que acepta la conexión y la corta. En main no pasaba: no había ninguna espera entre medio.
   **Arreglo:** el estado se declara antes de escuchar. La prueba usa un servidor que saluda y
   corta: abrir falla como `unavailable` y nada salta fuera.

**Lo que no se sostenía del texto**, corregido más abajo:

- "En esas codificaciones, ningún segundo byte puede ser un salto de línea." Sí puede. Con
  `convert`, BIG5 hacia `EUC_TW` y hacia `MULE_INTERNAL` convierte bien 166 secuencias de dos
  bytes cuyo segundo byte es `\n` o `\r` (medido en 17.12; hacia las demás codificaciones no se
  encontró ninguna). Se probó en una base `EUC_TW` (16.16), con el pedido como lo armaba el PR: el
  salto que escribía la sesión quedaba dentro del comentario, el pedido entero era un comentario
  y el servidor no contestaba ningún `fetch`. No llegaba una lectura corta, pero solo porque
  `fetchedOf` lo exigía. Con la copia al final no hay nada que tragar: en la misma base, el lote
  falla con error.
- Las codificaciones que solo puede usar quien se conecta son siete, no seis: faltaba
  `SHIFT_JIS_2004`. La prueba la suma.
- "Siete de nueve fallaron con el código de main; subir el plazo al tope ya pasaba." Fue cierto
  con las primeras pruebas. Con las de ahora fallan ocho: la de subir el plazo también, porque
  después se le sumó mirar que el proceso quede `idle` (punto 6). Nada quedó más flojo.

**Lo que supone el arreglo, y qué pasa si falla.**

- Que el servidor no acepta más de una sentencia en una sentencia preparada. Es lo mismo que ya
  suponían el `declare`, `estimate` y el catálogo. Si un servidor lo aceptara, se vuelve a
  depender de la limpieza de la copia, como antes de la revisión.
- Que el pedido de un lote llega entero o no llega. Sale en una sola escritura. Si la red se
  cortara en silencio justo a mitad de esa escritura, después del `fetch` y antes del cierre, el
  servidor quedaría esperando el resto con la transacción abierta y sin plazo ocioso, hasta que
  el sistema dé la conexión por muerta. Hace falta además que la consulta haya quitado el plazo
  ocioso en ese mismo lote. No se pierde ni se corrompe ningún dato.
  - **Es un trueque de la revisión, y va como propuesta.** El pedido simple del PR no tenía esta
    ventana: el servidor no empieza a correr un mensaje que no llegó entero. A cambio, si fallaba
    lo que suponía, se escribía en la fuente.
  - No se provocó: es lo que se deduce de cómo el servidor lee un pedido de varias sentencias
    preparadas (corre cada una al llegar y recién arma el plazo ocioso con el cierre). Tampoco se
    comprobó si el cifrado lo evita.

**Menores que quedan** (van a un issue, no se arreglaron aquí):

- `fetch forward n` acepta hasta 2 147 483 647 (comprobado en 16.16). Con un `maxBatchRows`
  mayor, el lote falla como `syntax` (`batchRowsOf`, en `session.ts`). El motor pide lotes de
  1000 filas a lo más (`BATCH_ROWS`, en `packages/query/src/execute.ts`).
- Lo que queda en la sesión aunque la transacción se deshaga, y ya pasaba en main: los candados
  de sesión (`select pg_advisory_lock(…)` es una lectura y lo deja tomado para el llamado
  siguiente) y las sentencias preparadas. Si la fuente tiene `max_prepared_transactions` mayor que
  0, un `prepare transaction` por el camino de una sola vez dejaría una transacción preparada en
  la fuente; no se comprobó, porque de fábrica vale 0. El filtro del motor no deja pasar ninguno
  de los dos.
- Un corte que llega al servidor antes que un `fetch` ya enviado se pierde, y el llamado cancelado
  espera hasta su plazo ("Lo que cuesta"). Ya pasaba en main. Lo robusto es repetir el corte
  mientras el llamado no termine.
- Un `copy … to stdout` lento, por el camino de una sola vez, se rechaza recién cuando llega su
  primer trozo, y el servidor los junta antes de mandarlos: en la prueba tardó los 30 s de la
  consulta, con un plazo de 60. Nunca pasa de su plazo. Ya pasaba en main.
- El plazo ocioso puede llegar a casi el doble ("Lo que cuesta"). Se podría fijar exacto
  calculándolo en el servidor al terminar el lote.
- Las esperas de `withTimeout` no se cancelan cuando la respuesta llega antes: cada apertura deja
  un temporizador de 15 s y cada cierre uno de 5 s, que no retienen el proceso.

## Qué pasaba

Se comprobó primero, con pruebas contra el Postgres de prueba (versión 16) y el código de main.
Lo de `transaction_timeout` se comprobó a mano contra un Postgres 17.12.

- **Una consulta podía quitarse el plazo.** La sesión leía con `pg-cursor`: una sola sentencia
  del protocolo extendido y un `Execute` por lote. El servidor vuelve a mirar `statement_timeout`
  en cada `Execute`, y si vale 0 apaga el plazo que venía corriendo. Una consulta que en su
  primera fila hace `set_config('statement_timeout', '0', true)` corría sin plazo desde el
  segundo lote. En la prueba, con 1,5 segundos de plazo, durmió 30.
- De las nueve primeras pruebas del bloque "lo que una consulta no puede quitarse", siete
  fallaron con el código de main:
  - quitarse el plazo, también cambiando de rol o de `search_path` en la misma fila;
  - esperar un candado en el lote siguiente, sin plazo de candado ni de sentencia;
  - un resultado que nadie termina de leer: entre dos `Execute` el servidor no da la transacción
    por ociosa, así que tampoco la cerraba su plazo ocioso;
  - cancelar cuando el corte no logra entrar, y cerrar la sesión con un lote en curso. En los dos
    casos la sesión suelta la conexión, y la consulta seguía en la fuente sin plazo.
- Dos ya pasaban y quedan como guarda: subir el plazo al tope (el servidor no reinicia un plazo
  que ya corre) y cancelar a mitad de los lotes (el corte desde otra conexión funciona).
- **Desde la versión 17, también con `transaction_timeout`.** Mientras ese plazo vale más que 0 y
  no es mayor que los otros dos, el servidor da por hecho que corta antes, y no arma el de la
  sentencia ni el de la transacción ociosa. Al cambiarlo dentro de la transacción, lo arma solo si
  no hay uno corriendo. Una consulta que lo sube al tope (lo arma en casi 25 días) y después lo
  baja a 1 deja la transacción sin ningún plazo que sirva. Con el primer arreglo, contra 17.12,
  las dos pruebas nuevas fallaron: el lote siguiente durmió entero, y un resultado que nadie
  terminaba de leer dejó la transacción abierta.
- **`estimate` dejaba salir del solo lectura** (encontrado en el punto 4 del encargo). Mandaba el
  `explain` sin valores por el pedido simple, que acepta varias sentencias. Con la credencial que
  puede escribir, `select 1; rollback; set default_transaction_read_only = off; commit; delete
  from …; commit` borró la tabla entera. Por la app no se llegaba, porque el filtro del motor no
  deja pasar dos sentencias. Pero la sesión del conector es la segunda capa, y no la cumplía.

## Decisión

1. **Lo que cabe en un cursor se lee con un cursor de la base**, como en el almacén
   ([ADR 0033](0033-almacen-de-materializacion.md)):
   - `declare "mixto_read" no scroll cursor for <consulta>`, siempre como sentencia preparada,
     con los valores aparte;
   - `fetch forward <n>` por lote.
2. **Antes de cada lote, un pedido propio fija los plazos** con el tiempo que queda:
   `set local statement_timeout` y `set local idle_in_transaction_session_timeout`. El `fetch` va
   solo en el pedido siguiente.
   - Desde la versión 13, el servidor cuenta el plazo aparte para cada sentencia de un pedido.
     Antes lo contaba una vez para el pedido entero, desde que empieza, con el valor de ese
     momento, que puede ser el que puso la consulta (lo dice la documentación de
     `statement_timeout`).
   - En pedidos separados vale igual en todas las versiones.
3. **El pedido del `fetch` termina fijando otra vez el plazo ocioso.** El servidor lo arma con el
   valor que hay cuando termina de contestar, y la consulta lo pudo cambiar durante el lote. Sin
   esta línea, una consulta que lo apaga deja la transacción abierta sin plazo mientras nadie
   lee. Se comprobó: quitándola, la prueba "un resultado que nadie termina de leer" falla.
   Desde la revisión, el `fetch` y esta línea son sentencias preparadas dentro de un mismo pedido,
   no un pedido simple con varias sentencias.
4. **`transaction_timeout` en 0, antes de cada lote y al terminarlo**, solo donde el servidor lo
   tiene (en uno anterior a la 17, nombrarlo sería un error).
   - En 0, el servidor desarma ese plazo y arma siempre los otros dos. Va antes que ellos en cada
     pedido.
   - Al abrir, antes de que corra ninguna consulta, la sesión lee de `pg_settings` si el servidor
     lo tiene y cuánto vale. Así sabe el que puso quien administra la fuente.
   - **Ese plazo no se pierde** (propuesta): la sesión lo cuenta en el suyo. Un llamado nunca
     tiene más tiempo que el plazo de transacción de la fuente. Antes del arreglo, ese plazo
     cortaba la conexión (`unavailable`). Ahora lo corta la sesión, como `timeout`, y la sesión
     sigue sirviendo.
5. **El plazo corre también en la sesión.** Si no queda tiempo, el lote no se pide y el llamado
   sale con error de clase `timeout`. Entre el pedido de los plazos y el del `fetch`, la sesión
   mira si la cancelaron y, si es así, no pide el lote.
6. **Un lote que falla deshace la transacción en ese momento**, también cuando se cumple su plazo,
   y no recién cuando quien lee cierra el resultado. Una transacción abortada quedaría esperando
   con el plazo ocioso que puso la consulta. La prueba mira el servidor: el proceso queda `idle`,
   no `idle in transaction (aborted)`. Quitando el arreglo, fallan tres pruebas.
7. **Quien administra la fuente sigue viendo la consulta.** Con el cursor, lo que corre en cada
   lote es el `fetch`, y `pg_stat_activity` mostraba solo eso: la consulta no se veía, y los
   recorridos de consultas largas ([ADR 0034](0034-cancelacion-cola-y-concurrencia.md)) no la
   encontraban. Ahora cada pedido de lote lleva una copia de la consulta como comentario de línea
   (`--`), al final del `fetch`.
   - **Es texto de quien escribe la consulta, y viaja solo dentro de una sentencia preparada**,
     donde el servidor no acepta más de una sentencia. Cambió en la revisión: antes iba al
     comienzo de un pedido simple, que acepta varias (ver "Cambios de la revisión").
   - De la copia salen los saltos de línea (`\n` y `\r`), que terminarían el comentario, y el
     carácter nulo, que cortaría el pedido. Si algo de ella quedara igual fuera del comentario, el
     servidor rechaza el pedido entero: no se ejecuta.
   - Un comentario de bloque no serviría: se anidan, y un `/*` dentro de un texto entre comillas
     lo dejaría abierto.
   - Se recorta a lo que muestra el servidor (`track_activity_query_size`, leído al abrir, menos
     lo que la sesión escribe antes), sin partir un carácter. Mandar más no se vería. Por defecto
     son 1024 bytes por lote.
   - La prueba usa la credencial que escribe y una lectura válida cuya segunda línea, si el
     comentario terminara en el salto, saldría del solo lectura y borraría la tabla. Se corre con
     `\n`, con `\r` y con los dos: la tabla queda entera y las filas llegan.
8. **Lo que no cabe en un cursor corre una sola vez, y nunca entrega filas.** Es lo que el
   servidor rechaza en el `declare` con 42601 o 0A000.
   - La sesión deshace, abre otra transacción de solo lectura con el tiempo que queda y corre la
     sentencia tal cual, pidiendo una fila.
   - Si falla, sale su propio error: una escritura sale como `permission` (la suite de
     conformidad lo exige) y algo mal escrito, como `syntax`.
   - Si no falla, sale como `syntax`, con "solo corre una lectura" en el mensaje de la fuente.
   - Nunca hay un segundo `Execute`, así que todo lo que hace corre dentro del plazo fijado al
     abrir la transacción. Prueba: un `prepare` en un llamado y su `execute` en el siguiente,
     con la consulta que se quita el plazo, terminan dentro de él.
9. **No se fija `lock_timeout`.** La espera por un candado pasa siempre dentro de una sentencia,
   que ya tiene su plazo, y la documentación de Postgres dice que un `lock_timeout` igual o mayor
   que `statement_timeout` no sirve de nada. Fijarlo, además, alargaría el que haya puesto quien
   administra la fuente. El encargo nombraba `lock_timeout` entre los plazos que ninguna tanda
   puede perder. Lo que pide se cumple igual: ninguna espera de candado corre sin plazo.
   - Una prueba lo comprueba: con `lock_timeout` de 300 ms puesto en la cuenta, el corte lo da
     ese, no el minuto de la sesión.
   - Otra prueba muestra el comportamiento pedido: una consulta que se quita los dos plazos y
     espera un candado en el lote siguiente sale por plazo.
10. **Siempre hay plazo** (propuesta). Con `timeoutMs` en 0, negativo o `NaN`, la sesión usa 1 ms;
    antes, 0 era "sin plazo". El contrato dice que `timeoutMs` es el tiempo que queda, y el motor
    manda siempre 1 o más.
11. **`estimate` y el catálogo mandan siempre una sentencia preparada**, también sin valores: así
    el servidor no acepta dos sentencias. `estimate` corre además con un plazo propio de
    30 segundos (propuesta); antes no tenía ninguno.
12. **`cursor_tuple_fraction = 1` al abrir** (propuesta, como el almacén). Por defecto, un cursor
    se planifica para entregar rápido las primeras filas. Así se planifica como antes, cuando la
    consulta no iba en un cursor.

## Lo que una consulta puede cambiar en su transacción

Lo que el encargo pedía probar con `set_config(…, true)`:

- **`statement_timeout`**, a 0 o al tope: se fija antes de cada lote. Hay pruebas.
- **`idle_in_transaction_session_timeout`**: se fija antes y después de cada lote. Hay prueba.
- **`lock_timeout`**: ver el punto 9. Hay pruebas.
- **`transaction_timeout`** (desde la versión 17): ver el punto 4. Hay tres pruebas: subirlo y
  bajarlo con el lote siguiente durmiendo, lo mismo con un resultado que nadie termina de leer, y
  el plazo de transacción de la fuente, que sigue valiendo. Donde el servidor no lo tiene, se
  saltan y el informe lo muestra.
- **`role`**: solo puede pasar a un rol del que la credencial es miembro. Eso no da más de lo que
  la credencial ya puede, y los plazos los puede fijar cualquier rol. Hay prueba.
- **`search_path`**: lo que manda la sesión (`set local`, `fetch`, `rollback`, `select 1`) no
  nombra tablas, funciones ni operadores, así que no hay nada que redirigir. Lo que lee al abrir
  (`pg_catalog.pg_settings`) corre antes de cualquier consulta. Hay prueba.
- **El modo de solo lectura**:
  - `transaction_read_only` ya no se puede cambiar después del `select 1` del comienzo (25001,
    `permission`).
  - `default_transaction_read_only` vale para las transacciones siguientes, y cada una la abre la
    sesión con `begin read only`.
  - Por `estimate` sí se salía, con varias sentencias: ver "Qué pasaba".
- **`idle_session_timeout`** (desde la versión 14): solo cuenta fuera de una transacción, y lo que
  la consulta le ponga se descarta al deshacer. Hay prueba: con 1 ms puesto para toda la sesión,
  la sesión sigue sirviendo después de una pausa.
- Un cambio con `set_config(…, false)` dura lo que la transacción: la sesión siempre termina
  deshaciendo, y al deshacer el servidor descarta también esos cambios. Hay prueba.
- **`client_encoding`**: con él, el servidor lee la copia de la consulta (punto 7) con otra
  codificación, y manda con ella las filas del lote. Hay prueba con las siete codificaciones que
  solo puede usar quien se conecta (SJIS, SHIFT_JIS_2004, BIG5, GBK, GB18030, UHC, JOHAB), con la
  credencial que escribe y texto fuera de ASCII antes de cada salto: la copia nunca corre.
  - Desde el arreglo la sesión fija UTF-8 antes de cada `fetch` y lo lee después, en el
    mismo pedido: si la consulta lo dejó en otra codificación, el lote no se entrega y el llamado
    falla. Ver "Cambios del arreglo". Antes de ese arreglo, los textos que la consulta
    devolvía después del cambio llegaban mal decodificados y sin error (la librería lee siempre
    UTF-8).

## Lo que cuesta

- Una ida y vuelta más por lote, y dos más por llamado: el `declare` y los plazos del primer lote.
  Con lotes de miles de filas pesa poco. Con una fuente lejana y lotes chicos, se nota. Abrir la
  sesión cuesta otra, para leer los dos ajustes.
- Cada pedido de lote lleva la copia de la consulta: hasta `track_activity_query_size` bytes, 1024
  por defecto.
- `execute` ya no acepta lo que no es una lectura: `show`, `explain`, `set`, `do`, `call`,
  `execute`, `listen`. El motor tampoco los dejaba pasar: su filtro acepta `select`, `with` y
  `values`. La prueba "un cambio de ajustes de la sesión no llega al llamado siguiente" usaba
  `show` y `set`. Ahora lee con `current_setting`, comprueba que `set` se rechaza y sigue
  afirmando lo mismo.
- Lo que no es una lectura corre una vez antes de rechazarse, dentro del plazo. Un `prepare` queda
  en la sesión, como ya pasaba (ADR 0026), y un `explain analyze` ejecuta su consulta.
- **El plazo ocioso puede llegar a casi el doble.** Después de un lote cuenta desde que el lote
  termina, con lo que quedaba al pedirlo. Si quien lee desaparece, la transacción puede quedar
  abierta hasta casi el doble del plazo, y nunca sin él. Vale también para el plazo de
  transacción de la fuente: la sesión lo cumple en lo que corre, pero con un lector que
  desaparece la transacción puede durar hasta casi el doble.
- **El plazo ocioso corta la conexión**, no solo la transacción: así lo hace el servidor. Una
  sesión cuyo resultado quedó sin leer hasta el plazo ya no sirve, y su llamado siguiente sale
  como `unavailable`.
- **Un corte puede no llegar a tiempo.** Si el pedido de corte llega al servidor antes que un
  `fetch` ya enviado, el servidor lo descarta, igual que antes del arreglo. Pasa solo si la red
  demora el `fetch` más de lo que tarda en abrirse una conexión entera. Entonces ese lote termina
  con su plazo.
- Un 55P03 (el plazo de candado que puso la fuente) sale como `unavailable`, no como `timeout`.
  Queda abierto.
- `pg-cursor` sigue. Lo usa el camino de lo que no cabe en un cursor, que pide una fila y guarda
  contra `COPY`.

## Lo que se supone

- **Que el servidor es Postgres 9.6 o posterior**, por `idle_in_transaction_session_timeout`.
  Con uno anterior, la sesión falla al abrir la primera transacción: no lee nada, y no pierde
  ni cambia datos.
- **Que un comentario `--` termina solo en `\n` o `\r`.** Es lo que hace Postgres 16 y 17
  (comprobado carácter por carácter). Si un servidor lo terminara con otra cosa, el resto de la
  copia quedaría fuera del comentario, pero dentro de una sentencia preparada: el lote falla con
  error y nada de la copia se ejecuta.
- **Que el servidor no acepta más de una sentencia en una sentencia preparada**, y **que el pedido
  de un lote llega entero o no llega**: ver "Cambios de la revisión".
- **Que el pedido de un lote contesta con su `fetch` y llega hasta su última sentencia.** Si no,
  la sesión no toma lo que llegó por un lote vacío: el llamado falla, y la lectura no termina
  corta.
- **Que `pg_settings` dice lo que puso quien administra la fuente.** Se lee antes de cualquier
  consulta, y la consulta no puede cambiar lo que ya se leyó. Si no lo dice, la sesión igual
  desarma `transaction_timeout` y cumple sus propios plazos. Lo único que se pierde es el plazo
  más corto de la fuente.

## Para las tareas que siguen

- **Almacén.** La sesión del almacén tiene el mismo hueco del plazo ocioso: fija los
  plazos solo antes del `fetch`. El arreglo es el punto 3: terminar el pedido del `fetch` con
  `set local idle_in_transaction_session_timeout`. Desde la versión 17 tiene también el hueco de
  `transaction_timeout` (punto 4). Ahí sirve también el punto 6: deshacer cuando un lote falla.
  Las pruebas de este ADR sirven de molde. (Hecho en el [ADR 0069](0069-la-baja-con-su-fila-y-cancelar-en-el-servidor.md): el plazo ocioso al final
  del `fetch` y deshacer cuando una tanda falla. `transaction_timeout` en 17 sigue abierto.)
- **Un conector nuevo de la familia SQL que lea por lotes** tiene que fijar el plazo antes de cada
  lote y el plazo ocioso al terminarlo, y desarmar cualquier plazo que el servidor ponga por
  encima de esos dos. Se prueba con una consulta que se los quite. Si lee con un cursor de la
  base, quien administra la fuente deja de ver la consulta: ver el punto 7. El texto de quien
  escribe la consulta viaja solo en sentencias preparadas, nunca en un pedido que acepte varias
  sentencias; la prueba que mira el cable sirve de molde.
- **CI corre Postgres 16.** Las tres pruebas de `transaction_timeout` se saltan ahí. Se
  comprobaron a mano contra 17.12. Un trabajo de CI con 17 las correría siempre.
- **`client_encoding`.** Resuelto en otro cambio ("Cambios del arreglo"). Una sesión nueva que
  lea filas de una consulta de otra persona por un cursor tiene que fijar la codificación antes de
  cada `fetch` y leerla después, en el mismo pedido. La sesión del almacén no lo hace todavía.
- **Tarea 24 (prueba de carga).** Medir con la ida y vuelta de más por lote.
- **Tarea 26 (segunda ronda del contrato).** Si el contrato fija qué clase sale para lo que no es
  una lectura, mirar el punto 8.

## Cómo se prueba

En `packages/connector-postgres/src/postgres.test.ts`, contra un Postgres de verdad. Se corrió
contra el de prueba (16) y contra un 17.12.

- **"Lo que una consulta no puede quitarse"**, quince pruebas. Plazo de 1,5 s, lotes de
  una fila y una consulta que cambia algo en su primera fila y duerme desde la segunda. Cada
  prueba mira el estado del servidor en `pg_stat_activity`, no solo el reloj. Antes de cancelar o
  cerrar, espera a que el servidor muestre la consulta durmiendo, sin contar con cuánto tarda en
  llegar.
  - Quitarse el plazo, subirlo al tope, cambiar de rol o de `search_path`, y jugar con
    `transaction_timeout`. Cada una sale como `timeout` antes de 5 s, y el proceso queda `idle`.
  - Un candado sin plazo de candado ni de sentencia, y el plazo de candado de la fuente, que
    sigue valiendo. Lo mismo con el plazo de transacción de la fuente.
  - Un resultado que nadie termina de leer, también con `transaction_timeout`: el servidor
    cierra la transacción.
  - Quien administra la fuente ve la consulta mientras corre un lote, y deja de verla al
    cancelar.
  - Un `idle_session_timeout` que pone la consulta no llega a la sesión.
  - Cancelar a mitad de los lotes: la consulta deja de correr en el servidor.
  - Cancelar cuando el corte no logra entrar, y cerrar la sesión con un lote en curso: la
    consulta termina en la fuente con su plazo.
- **La copia de la consulta**: con la credencial que escribe, una lectura con saltos `\n`, `\r` y
  `\r\n` que serían sentencias fuera del comentario. La tabla queda entera y las filas llegan.
  Cuando la consulta cambia `client_encoding`, en siete codificaciones y con tres textos, el lote
  falla (desde otro cambio; antes llegaban las filas).
  Aparte, la copia no lleva saltos ni nulos y se recorta sin partir un carácter.
- **De la revisión**:
  - lo que viaja por el cable: ningún pedido simple lleva texto de la consulta;
  - una copia sin limpiar, con la credencial que escribe: el servidor rechaza el pedido y la
    tabla queda entera;
  - un pedido de lote que no contesta un `fetch`, o que no llega a su última sentencia, no se
    toma por un lote;
  - una consulta más larga que lo que muestra el servidor se ve hasta donde cabe;
  - una fuente que corta la conexión mientras se abre la sesión.
- **Lo que no es una lectura**: `show`, `explain`, `set`, `do`, `listen`, `commit`, un cursor
  con el nombre del de la sesión y `select … into`. Ninguno entrega filas y la sesión sigue
  sirviendo. Además, `prepare` y `execute` en dos llamados.
- **`estimate`** con varias sentencias: sale `syntax` y la tabla queda entera.
- **El plazo que se pide al servidor**: el tope, el mínimo cuando no hay tiempo o no hay un
  número, y `transaction_timeout` nombrado solo donde existe y antes de los otros.
- La suite de conformidad (`pnpm conformance:connectors`) pasa igual, en 16 y en 17: 21
  comprobaciones y la de los trabajos se salta, como antes.
- Los recorridos de consultas largas encuentran otra vez la consulta en la fuente.

## Cambios del arreglo (`client_encoding`)

Arreglo (N3, toca `packages/connector-postgres/src/`, que es ruta sensible: lleva
revisión propia). Viene del "Queda abierto" de otro cambio. Estado: aceptada, revisada (ver "Cambios
de la revisión del arreglo", más abajo). Lo marcado como propuesta no estaba pedido.

### Qué pasaba

Una consulta puede cambiar la codificación en la que el servidor le manda los textos a la sesión:
`select set_config('client_encoding', 'SJIS', true)` en una fila, o una función de la base que
ejecute un `set`. La librería lee siempre UTF-8, así que `日本` llegaba como `���{`, sin error y
como si fuera un dato bueno. Un dataset publicado con esa consulta les muestra un dato equivocado a
los demás.

Mirar el aviso que manda el servidor no alcanza. Desde la versión 14 lo manda al terminar el
pedido, y solo si el valor es distinto del último que dijo: un cambio y su vuelta dentro de un mismo
pedido no se ven. Lo mismo vale para leer el valor al terminar: dice lo que hay en ese momento, no
lo que hubo antes.

### Lo que se midió, y lo que de ahí se deduce

Se corrió contra Postgres 16.16 y 17.12, con `declare … cursor` y `fetch forward`. Los bytes de
cada `DataRow` se miraron por pedido simple en las dos versiones, y las pruebas de abajo miran lo
que entrega la sesión (parse, bind y execute en un solo pedido) con cada codificación:

- **Todas las filas de un `fetch` salen con la codificación que hay cuando el `fetch` termina**,
  también las que la consulta ya había calculado antes de cambiarla. Con una consulta que la cambia
  en la fila 3 de 6 y no la devuelve, las seis filas salen en SJIS (`93fa967b`). Con una que la
  cambia en la fila 3 y la devuelve en la 5, las seis salen en UTF-8. Con un recorrido de tabla, con
  `order by`, con `values` y con `generate_series` pasa igual.
- La razón: un `fetch` es una sentencia de utilidad que devuelve filas, y el servidor la corre
  entera hacia una tabla temporal de filas y recién después las manda (la estrategia
  `PORTAL_UTIL_SELECT`). No es una coincidencia de tiempos: es lo mismo para cualquier `fetch`, y
  es lo que miden las pruebas. Al construir no se leyeron las fuentes de Postgres; la revisión sí
  las leyó y lo confirma ("Cambios de la revisión del arreglo").
- Una consulta suelta (sin cursor) no se comporta así: manda cada fila al calcularla, y un cambio y
  su vuelta dentro de ella sí estropearía las filas de en medio. La sesión lee con cursor desde otro
  cambio, y este arreglo se apoya en eso: un conector que leyera con una consulta suelta no tendría
  este resguardo.

De ahí sale que, **para un `fetch`, la codificación que se lee justo después es la de todas sus
filas**, y que un cambio y su vuelta dentro de un mismo lote no estropean nada: el lote sale en
UTF-8. Lo que sí estropea un lote es que la consulta deje la codificación cambiada al terminarlo.

### Lo que se eligió

**Fijar UTF-8 antes de cada `fetch` y leerla después, en el mismo pedido.** Es la primera salida
del issue, y las sentencias del pedido de un lote quedan así (`fetchStatements`):

1. `set local client_encoding = 'UTF8'`
2. el `fetch`, con la copia de la consulta al final (punto 7)
3. `show client_encoding`
4. lo que ya había: `transaction_timeout` en 0 donde existe y el plazo ocioso

Si la lectura no dice `UTF8`, el lote **no se entrega**: el llamado falla con la clase `syntax`
("The source could not run the query") y el mensaje de la fuente dice qué pasó. Se deshace la
transacción, y con ella el cambio.

- **Va en el mismo pedido**, sin nada entre el `fetch` y la lectura: el servidor corre las
  sentencias en orden y no corre ninguna parte de la consulta entre las dos. La lectura dice con
  qué codificación salieron las filas. No depende del aviso del servidor.
- **La fijación va antes del `fetch`** por dos razones: el servidor lee la copia de la consulta (que
  va en el texto del `fetch`) y escribe los nombres de las columnas con ella, y una consulta puede
  haber cambiado la codificación al planificarse (`declare` ejecuta lo que el planificador pliega:
  una función que dice ser inmutable corre ahí, antes de ninguna fila). Hay prueba de las dos.
- **Es `show`, no `current_setting(…)`.** La consulta puede cambiar el `search_path` de la
  transacción, y un nombre sin esquema podría resolverse a una función suya que diga `UTF8`. Un
  `show` no resuelve ningún nombre. Hay prueba con una `current_setting` falsa puesta primera en el
  `search_path`.
- **Falla cerrado.** El pedido solo cuenta como lote si el `fetch` y la lectura contestaron lo que
  se pidió (`FETCH` y `SHOW`), la lectura trajo una sola fila con texto, y el servidor llegó hasta
  la última sentencia. Las filas de la lectura no se mezclan con las del `fetch`: cada fila se
  asigna a la sentencia que el servidor está contestando.
- **Lo que no es UTF-8 se rechaza, aunque sea equivalente.** `SQL_ASCII` (el servidor no convierte)
  y el alias `UNICODE` (el servidor lo acepta y `show` dice `UNICODE`, no `UTF8`) fallan igual:
  rechazar es seguro, y aceptarlos exigiría comparar nombres y no preguntarle al servidor. Los
  alias que el servidor escribe como `UTF8` (`utf8`, `utf-8`) pasan.

### Por qué no la otra salida (rechazar la consulta)

El issue ofrecía "rechazar la consulta que lo cambia, en el filtro del motor o con un rol que no
pueda fijarlo". No se puede, y por eso no se eligió:

- **El filtro no ve lo que corre.** La consulta puede llamar a una función de la base cuyo cuerpo
  hace el `set` (hay prueba, y el texto de la consulta no nombra `client_encoding`), armar el nombre
  del parámetro con otras funciones, o planificarse con una función inmutable. Un filtro sobre el
  texto dejaría pasar lo que no sabe leer, y lo que deja pasar es el hueco de hoy.
- **Ningún rol puede dejar de poder fijarlo.** `client_encoding` es un parámetro que cualquier
  cuenta puede cambiar (no hay nada que quitarle), y la credencial es de quien administra la
  fuente, no nuestra.
- Comprobar en la sesión, en cambio, vale para toda consulta, sea cual sea el camino por el que
  cambió.

Tampoco se eligió pedir las filas de a una con una lectura entre cada par: dejaría pasar los mismos
casos, porque el servidor ya manda cada lote con una sola codificación, y costaría una sentencia
más por fila.

### Con qué se probó

`postgres.encoding.test.ts` (218 pruebas), contra Postgres 16.16 y 17.12. La lista de
codificaciones se compara en la corrida con la que el servidor acepta del lado del cliente: 41
(todas las que el servidor nombra, salvo `MULE_INTERNAL`, que el servidor nombra pero no deja como
`client_encoding`; otra prueba comprueba que es un error de la fuente). Para cada una, un texto que
la codificación sabe escribir y cuyos bytes en ella no son los de UTF-8 (se lo pregunta al servidor
con `convert_to`: con un texto que la codificación no tiene, el servidor falla al convertir también
sin el arreglo, y la prueba no mostraría nada). El texto se arma en el servidor, no escrito en la
consulta: un literal entra con la codificación que haya y sale con la misma, así que llega intacto
aunque la sesión esté en otra (se vio con `select '日本'` en SJIS), y no sirve para ver en qué
codificación está la sesión.

Para cada codificación:

- la consulta la cambia y la deja, con un solo lote y con un lote por fila: falla, y no llega
  ninguna fila;
- la cambia en un lote y la devuelve en el siguiente: falla, y no llega el lote malo;
- la cambia en un lote de más adelante: los lotes anteriores llegan bien y el que la cambió falla;
- una función de la base la cambia, sin que el texto de la consulta la nombre: falla;
- la cambia y la devuelve dentro de un mismo lote, con cuatro formas de plan (`generate_series`,
  `values`, `order by` y un recorrido de tabla), devolviéndola por un nombre, por un alias y con
  `null`: los textos salen bien (esta es la guarda del supuesto, ver abajo).

Y, aparte: el cambio al planificar, la copia con la credencial que escribe (la tabla queda entera),
la `current_setting` falsa en el `search_path`, los alias, una cuenta con otra codificación por
defecto (`alter role … set client_encoding = 'SJIS'`: la librería manda UTF-8 al conectar y gana),
un `set client_encoding` suelto, `set_config(…, false)`, y un error de la consulta después del
cambio: en todos, la sesión sigue sirviendo y en UTF-8.

**Con el código de antes del arreglo fallan** 164 de las 218 pruebas del archivo nuevo, y 11 de las
21 de la copia de la consulta en `postgres.test.ts`:

- por cada codificación que no es UTF8: la que la deja, la del lote siguiente y la del lote de más
  adelante (40 cada una) y la de la función de la base (39: en SQL_ASCII no se prueba);
- cinco de las de abajo: el cambio al planificar, la `current_setting` falsa, un alias de otra
  codificación, `UNICODE` y `set_config(…, false)`.

**Cuatro de esas 164 fallan solo porque ahora la sesión rechaza más, no porque llegara un texto
malo**: las tres de SQL_ASCII (el servidor no convierte, y el texto llegaba bien) y la de `UNICODE`
(es UTF-8). Las otras 160 son textos que llegaban mal decodificados y sin error.

**No fallan** las de "la cambia y la devuelve dentro de un mismo lote": ya llegaban bien, y son la
guarda del supuesto, no una prueba del arreglo. Las de UTF8 tampoco fallan: no cambian nada.

**Los testigos de "la sesión sigue en UTF-8"** son un texto escrito en la consulta, además de uno
armado en el servidor y de `current_setting`. Desde que cada lote fija UTF-8 antes del `fetch`, los
dos últimos salen bien aunque la sesión hubiera quedado en otra codificación. El escrito no: el
servidor lo lee al declarar el cursor, con la codificación de la sesión, y con SJIS sale como
`譌･譛ｬ…` (comprobado a mano con una conexión puesta en SJIS).

### Lo que se supone, y qué pasa si falla

- **Que el servidor corre el `fetch` entero antes de mandar la primera fila.** Es lo que hace
  Postgres con toda sentencia de utilidad que devuelve filas (comprobado en 16.16 y 17.12, con cada
  codificación). Si un servidor mandara las filas a medida que las calcula, una consulta que cambia
  la codificación y la devuelve dentro de un mismo lote entregaría los textos de en medio mal
  decodificados, sin error; una que la deja cambiada se seguiría viendo. No se pierde ni se cambia
  ningún dato guardado. Lo guarda la prueba "la devuelve a UTF8 dentro del mismo lote", que corre
  con cada codificación y falla si el servidor cambia. No se agregó una comprobación al abrir la
  sesión: no se puede hacer sin depender de la codificación de la base (un texto que una base
  `EUC_JP` no tiene no se puede ni escribir), y complicaría lo que se quiere simple.
- **Que `show client_encoding` dice la codificación en uso.** Lo que dice no es siempre el nombre
  canónico (con `UNICODE` dice `UNICODE`): se rechaza, y rechazar es seguro.
- **Que la librería manda UTF-8 al conectar.** `pg-protocol` escribe `client_encoding=UTF8` en el
  mensaje de arranque; lo que diga la cuenta o la base queda por debajo. Hay prueba con una cuenta
  en SJIS. Si una versión de la librería dejara de mandarlo, esa prueba falla.

### Lo que cuesta

- Dos sentencias más por lote, en el mismo pedido: ninguna ida y vuelta más.
- Una consulta que cambie `client_encoding` y lo deje distinto de UTF8 al terminar un lote ya no
  corre. Lo que corría ya entregaba sus textos mal.
- **No cubre el texto de un mensaje de error.** Si la consulta cambió la codificación y después
  falla, el mensaje de la fuente (`sourceMessage`, que solo ve quien administra la conexión) puede
  traer sus textos mal leídos. No es un dato. Queda abierto.
- **No cubre `estimate`**, que corre `explain` sobre la consulta: solo lee números del plan.
- **La sesión del almacén tiene el mismo hueco** (`packages/platform/src/materialization/`), y
  queda abierto: ahí pasa lo mismo con la consulta de quien arma el dataset.

### Otros parámetros que cambian cómo llegan los valores

Se corrieron por el conector, con el cambio vigente al terminar el lote (Postgres 16.16 y 17.12):

| Parámetro                     | Qué llega                                                         | Sin error                 |
| ----------------------------- | ----------------------------------------------------------------- | ------------------------- |
| `standard_conforming_strings` | lo cuida la tarea 26 (la sesión lo fija; el filtro lo lee)        | no aplica                 |
| `DateStyle` (German, SQL…)    | error: "A connector produced a value that is not a valid date"    | no                        |
| `bytea_output = escape`       | error: `TypeError` ("did not come in hexadecimal form")           | no                        |
| `TimeZone`                    | el mismo instante (el conversor lo lleva a UTC)                   | sí, bien                  |
| `IntervalStyle`               | el intervalo, que llega como texto, con otra escritura (`P1DT2H`) | sí, bien                  |
| `lc_monetary`                 | el texto de un `money`, que llega como texto                      | sí, bien                  |
| **`extra_float_digits`**      | **`0.1 + 0.2` llega como `0.3` en vez de `0.30000000000000004`**  | **sí, y cambia el valor** |

Solo `extra_float_digits` entrega, sin error, un valor distinto del que la sesión promete (los
decimales de punto flotante salen completos, `SESSION_OPTIONS`). No es texto mal decodificado: es
precisión que la consulta pide perder. El arreglo lo dejó abierto; **la revisión lo cerró**, con la
misma forma (fijarlo antes del `fetch` y leerlo después) y la misma garantía por lote: ver "Cambios
de la revisión del arreglo". `DateStyle` y `bytea_output` fallan fuerte, pero con un
`AppError`/`TypeError` que no es un error de la fuente: queda abierto que salgan como `syntax`.

### Para las tareas que siguen

- Una sesión que lea por lotes con un cursor lo que escribe otra persona fija la codificación antes
  de cada `fetch` y la lee después, en el mismo pedido, con `show`. La prueba de las codificaciones
  (`postgres.encoding.test.ts`) sirve de molde, también para el texto que se arma en el servidor.
- Cualquier parámetro de sesión que cambie cómo llega un valor y que la consulta pueda tocar se
  trata igual que este: fijarlo antes y leerlo después; no basta fijarlo al abrir.
- Al subir de versión de Postgres, correr `postgres.encoding.test.ts`: su guarda dice si el
  servidor sigue mandando un `fetch` entero de una vez.

## Cambios de la revisión del arreglo

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-20), contra Postgres 16.16 y 17.12.
Encontró un hallazgo grave y lo arregló en otro cambio, sobre la rama de la tarea. Lo marcado como
propuesta no estaba pedido.

### El supuesto se sostiene, y no es de tiempos

El arreglo se apoya en que el servidor corre un `fetch` entero antes de mandar su primera fila. La
revisión lo comprobó de dos maneras.

**En las fuentes de Postgres** (ramas `REL_16_STABLE` y `REL_17_STABLE`, iguales en este tramo):

- `ChoosePortalStrategy` (`tcop/pquery.c`) le da a una sentencia de utilidad que devuelve filas la
  estrategia `PORTAL_UTIL_SELECT`, y `UtilityReturnsTuples` (`tcop/utility.c`) dice que un `fetch`
  que no es un `move` las devuelve.
- Con esa estrategia, `PortalRun` llama primero a `FillPortalStore`, que corre la sentencia entera
  (aquí, la consulta del cursor por las filas pedidas) hacia un almacén de filas, y recién después
  a `PortalRunSelect`, que las saca de ese almacén (`RunFromStore`) y las manda. Nada de la
  consulta corre entre un paso y el otro.
- Las filas quedan en el almacén como valores, no como texto. `printtup`
  (`access/common/printtup.c`) pasa cada valor a texto con la función de salida de su tipo y lo
  convierte a la codificación del cliente (`pq_sendcountedtext`, que llama a
  `pg_server_to_client`) al mandar la fila. Por eso vale lo mismo para todo ajuste que cambie cómo
  se escribe un valor, no solo para la codificación: el que cuenta es el que hay cuando el `fetch`
  termina.
- Para una consulta suelta la estrategia es `PORTAL_ONE_SELECT`, que manda cada fila al
  calcularla. Es lo que el arreglo ya decía.

**Con una reproducción que busca romperlo**, en 16.16 y 17.12: un solo `fetch` de 200.000 filas
anchas (unos 120 MB, muy por encima de `work_mem`, así que el almacén de filas va a disco), con el
cambio en la fila 1.000 y la vuelta en la 150.000, con cursor `no scroll` y con `scroll`, y con el
cambio y la vuelta en un `fetch` posterior al primero.

- Con cursor, cambia y vuelve: 0 filas mal leídas de 200.000. Cambia y se queda: las 200.000 mal
  leídas, también las 999 calculadas antes del cambio.
- La misma consulta sin cursor: 149.000 filas mal leídas (de la 1.000 a la 149.999). Así que la
  prueba sí delata a un servidor que mande las filas a medida que las calcula.
- Por la sesión, con un lote de 100.000 filas: lo mismo, 0 mal leídas.

### Lo demás que se comprobó

- **Las corridas que afirma el PR se reproducen.** Las 218 pruebas pasan en 16.16 y en 17.12. Con
  el `session.ts` de main fallan 164 de las 218 y 11 de las 21 de la copia de la consulta. El
  paquete entero: 368 pasan y 3 se saltan en 16; 371 en 17.
- **El pedido de cada lote es uno solo.** Mirando el cable: una escritura y un cierre (`Sync`) por
  lote, con las fijaciones, el `fetch` y las lecturas adentro. Antes va, como desde otro cambio, el
  pedido simple que fija los plazos. Ahora hay prueba (la del cable, en `postgres.test.ts`).
- **El plazo sigue valiendo.** El servidor arma el plazo de cada sentencia de un pedido
  cuando empieza a leerla y lo desarma cuando termina (`start_xact_command` y
  `exec_execute_message`, en `tcop/postgres.c`). Las sentencias que ahora van antes del `fetch` son
  de la sesión, así que el `fetch` se arma con el plazo que la sesión fijó en el pedido anterior.
  Las pruebas de plazos pasan en las dos versiones.
- **Un error de este arreglo suelta la conexión** como los demás: deshace la transacción ahí
  mismo, la fuente queda `idle` y la sesión sirve para el llamado siguiente.
- **El mensaje** es fijo: no lleva filas, valores ni el texto de la consulta.
- **Ninguna prueba se aflojó.** Las de la copia de la consulta piden ahora siempre el error, y su
  testigo (un texto escrito en la consulta) es más fuerte que el anterior.
- **Los otros parámetros**, corridos de nuevo por la sesión en las dos versiones. `DateStyle` da
  error con `SQL`, `German` y `Postgres`, en fechas y en instantes, y con `ISO, DMY` entrega el
  mismo valor. `bytea_output = escape` da error, también con un valor vacío y con uno que empieza
  con una barra invertida. `TimeZone` entrega el mismo instante, también con un desfase con
  segundos (una fecha de 1880). Ninguno entregó un valor distinto en silencio en una columna con
  tipo.

### Hallazgo grave: `extra_float_digits` (arreglado; propuesta)

El arreglo lo dejó abierto y a decisión del equipo. La revisión lo clasificó como grave y lo cerró,
porque es la misma clase de defecto que otro cambio, que el issue declara "no es un menor": un dato
equivocado, sin aviso, que un dataset publicado les muestra a otros como bueno.

- **Qué pasaba.** Una consulta que deja `extra_float_digits` de 0 para abajo (con `set_config`, con
  una función de la base o al planificarse) recibía sus `float` redondeados. No solo
  `0.1 + 0.2` como `0.3`: con `-15`, `123456.789` llegaba como `100000` y `pi()` como `3`. Lo mismo
  dentro de un arreglo. La sesión promete lo contrario (`SESSION_OPTIONS`: los decimales de punto
  flotante salen completos), y fijarlo al abrir no alcanza, como dice este mismo ADR en "Para las
  tareas que siguen".
- **Qué se hizo.** Lo mismo que con la codificación, y con el mismo código. `session.ts` tiene
  ahora una lista de ajustes (`PINNED_SETTINGS`: `client_encoding` en `UTF8` y
  `extra_float_digits` en `3`). El pedido de cada lote los fija todos antes del `fetch` y los lee
  todos después, cada uno con su `show`:
  1. `set local client_encoding = 'UTF8'`
  2. `set local extra_float_digits = '3'`
  3. el `fetch`, con la copia de la consulta al final
  4. `show client_encoding`
  5. `show extra_float_digits`
  6. lo que ya había: `transaction_timeout` en 0 donde existe y el plazo ocioso

  Si alguna lectura no dice el valor de la sesión, el lote no se entrega y el llamado falla con la
  clase `syntax`. `BatchRequest` falla cerrado igual que antes, ahora con cada lectura: si falta
  una sola, o no contesta un valor, o no la contesta un `show`, el pedido no cuenta como lote.
- **Se fija antes del `fetch`**, aunque para este ajuste no hace falta para leer el pedido: así un
  cambio hecho al planificar no llega al lote (hay prueba), y el lote no depende de que la fuente
  haya tomado lo que la sesión le pidió al conectar.
- **Se rechaza todo lo que no sea `3`**, también `1` y `2`, con los que el servidor escribe lo
  mismo. Es la misma decisión que con `UNICODE`: rechazar es seguro, y aceptar exigiría saber qué
  escribe cada versión del servidor con cada valor.
- **Lo que cambia para quien escribe consultas (propuesta, para el equipo):** una consulta que deja
  `extra_float_digits` cambiado al terminar un lote ya no corre. Quien quiera menos decimales los
  pide con `round()` o pasando el número a `numeric`. Si el equipo prefiere que eso se permita, se saca
  la entrada de `PINNED_SETTINGS` y sus pruebas; la codificación no cambia.
- **No se sumaron `DateStyle`, `bytea_output`, `IntervalStyle` ni `TimeZone` a la lista.** Los dos
  primeros ya dan error. `TimeZone` no cambia el instante que llega, y una función de la fuente
  puede cambiarlo con razón: rechazarlo rompería consultas que hoy entregan lo bueno. Quedan como
  menores, abajo.

### Con qué se probó

`postgres.float-digits.test.ts` (31 pruebas), en 16.16 y 17.12, con `float8`, `float4` y un
`float8` dentro de un arreglo, y con seis valores: cuatro que redondean (`-15`, `-8`, `-1`, `0`) y
dos que no (`1`, `2`). Una prueba le pregunta al servidor, sin pasar por la sesión, qué escribe con
cada uno. Para cada valor: lo cambia y lo deja (un lote y un lote por fila), en un lote y lo
devuelve en el siguiente, en un lote de más adelante, y lo cambia y lo devuelve dentro del mismo
lote de tres formas. Aparte: una función de la base lo cambia sin que la consulta lo nombre, una
función que dice ser inmutable lo cambia al planificar, el mensaje del error, un `set` suelto,
`set_config(…, false)` y el estado de la conexión en la fuente después del error.

- **Sin el arreglo de la revisión fallan 23 de las 31**, en 16 y en 17. En 17 de ellas llegan
  números redondeados sin error (`[0.3, 100000, 1, 3, '{0.3}']` con `-15`). Las otras 6 son las
  de `1` y `2`, que fallan solo porque ahora se rechaza más.
- **No fallan sin el arreglo** las 6 de "lo cambia y lo devuelve dentro de un mismo lote", que son
  la guarda del supuesto, la que le pregunta al servidor y la del `set` suelto.
- **El testigo de "la sesión sigue en 3"** es un número pasado a texto con valores fijos
  (`(0.1::float8 + 0.2::float8)::text`): el servidor lo calcula al planificar, cuando se declara
  el cursor, con el valor que tenga la sesión y antes de que el lote lo fije. Con una sesión en 0
  sale `0.3` (comprobado a mano en las dos versiones).
- En `postgres.test.ts` cambiaron las pruebas que nombraban la forma del pedido: la lista exacta
  de sentencias, lo que `BatchRequest` no toma por lote (ahora también si falta una de las dos
  lecturas) y la del cable, que ahora comprueba además que cada lote es un solo pedido.
- El paquete entero, con el arreglo: 399 pasan y 3 se saltan en 16; 402 en 17. La suite de
  conformidad pasa en las dos (24 pasan, 0 fallan, 2 se saltan).

### Lo que se supone, y qué pasa si falla

- Lo mismo que el arreglo: que el servidor corre el `fetch` entero antes de escribir la primera
  fila. Ya no es solo una medición: está en las fuentes, arriba. Si un servidor lo hiciera
  distinto, un cambio y su vuelta dentro de un lote entregarían valores de en medio mal, sin
  error. No se pierde ni se cambia ningún dato guardado. Lo guardan las pruebas de "lo devuelve
  dentro del mismo lote", de los dos archivos.
- Que `show extra_float_digits` dice `3` cuando vale 3. Si una fuente lo escribiera distinto,
  todo llamado fallaría con error: se vería en la primera consulta, y no entrega nada malo.

### Lo que cuesta

- Dos sentencias más por lote (cuatro contando las del arreglo), en el mismo pedido: ninguna ida
  y vuelta más.
- Una consulta que deje `extra_float_digits` distinto de 3 al terminar un lote ya no corre.

### Lo que queda abierto (menores, para un issue)

1. **Dos de las 218 pruebas no afirman nada**: "una función de la base la cambia" termina con
   `if (trivial) return` para UTF8 y SQL_ASCII y cuenta como pasada
   (`postgres.encoding.test.ts`). Que se salten a la vista.
2. **No hay prueba de un nombre de columna fuera de ASCII** con la codificación cambiada al
   planificar. El ADR dice que la hay; la prueba usa nombres en ASCII. A mano funciona.
3. **La guarda del supuesto usa lotes de 5 filas.** Sumarle un lote que no quepa en `work_mem`,
   como el de la reproducción de arriba.
4. **`estimate` no fija la codificación.** Con una función que la cambia al planificar y un
   nombre fuera de ASCII en el plan, el JSON del plan llega en otra codificación: falla al leerlo,
   como `unavailable` ("The source failed") y con un trozo del plan en el mensaje de la fuente. Da
   error, no un número malo, pero la clase no es la que toca.
5. **`DateStyle` y `bytea_output`**: dan error, pero como `AppError` y `TypeError`, no como error
   de la fuente. Además el error nace al convertir, después de entregado el lote: la transacción
   queda abierta hasta que quien lee cierra el cursor (lo corta el plazo ocioso). Sumarlos a
   `PINNED_SETTINGS` es una línea cada uno y los vuelve un `syntax` que suelta la conexión ahí.
6. **Lo que llega como texto cambia de escritura** con `DateStyle`, `IntervalStyle`, `TimeZone` y
   `lc_monetary`: un arreglo o un rango de fechas (`[01/02/2026,01/03/2026)` con `SQL, DMY`), un
   intervalo (`P1DT2H`), un `money`. No son valores con tipo y el contrato dice que llegan "como
   los escribe la fuente", pero ya no dependen solo de la fuente. Decidir si se fijan; con
   `TimeZone` hay que mirar que una función de la fuente puede cambiarlo con razón.
7. **El mensaje de la fuente de un error posterior al cambio** puede traer textos mal leídos (ya
   lo decía el arreglo).
8. **Falta el texto para la persona** (claves es y en) de por qué falló la consulta (ya lo decía
   el arreglo).
9. **Una consulta que baja `statement_timeout` a mitad de un lote** deja con ese plazo a las
   sentencias de la sesión que siguen al `fetch` en el mismo pedido (el servidor arma el plazo de
   cada una al empezar a leerla). Con 1 ms no se vio fallar: llegaron las filas. Si alguna vez no
   alcanzara, el servidor cortaría esa sentencia y el lote saldría como error, no como un dato
   malo. Ya pasaba desde otro cambio con las que fijan plazos.

**La sesión del almacén** (`packages/platform/src/materialization/postgres-session.ts`) tiene los
dos huecos: no fija ni lee `client_encoding`, y fija `extra_float_digits` una sola vez, al empezar.
Es de otro cambio con otro cambio, que se construyen ahora: no se tocó.

### Para las tareas que siguen

- Un ajuste nuevo que la consulta pueda cambiar y que entregue un valor distinto sin error se suma
  a `PINNED_SETTINGS`, con su valor como lo escribe `show`, y con sus pruebas en el molde de
  `postgres.float-digits.test.ts`. No hay que tocar el pedido ni `BatchRequest`.
- Para saber con qué valor quedó la sesión después de un llamado no sirve leerlo dentro de un
  lote: el lote lo fija antes. Sirve algo que el servidor calcule al declarar el cursor: un texto
  escrito en la consulta (codificación) o una conversión con valores fijos (dígitos).
