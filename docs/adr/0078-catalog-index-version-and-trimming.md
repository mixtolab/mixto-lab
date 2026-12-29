# 0078. Versión del índice del catálogo y recorte antes de limpiar

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión"). La decisión sobre
la versión del índice es la que dejó la revisión, no la del PR original. El disparador es un
añadido de la revisión que nadie pidió: va marcado como propuesta.

Otro pendiente (dos hallazgos de Codex sobre el catálogo, ADR 0037).

## Qué estaba mal

1. La versión del índice en memoria era `readAt::text`, y `readAt` sale de `new Date()`: dos
   refrescos de la misma conexión en el mismo milisegundo (o con el reloj atrasado) dejaban
   vigente el índice del primero.
2. `clip` reemplazaba nulos y medias parejas sobre todo el texto y recién después cortaba al
   tope: un texto de 50 MB se recorría entero para guardar unos cientos de caracteres.

## Decisión

**La versión es un valor al azar que la base le pone a la fila en cada escritura.** La tabla
`catalog_snapshot` tiene una columna `revision` (un `uuid`), y la versión del índice en memoria es
ese valor, sin la hora ni el número de transacción. La app no lo escribe: lo pone el disparador
`catalog_snapshot_new_revision`, antes de cada `INSERT` y de cada `UPDATE` de la fila, con
`gen_random_uuid()`, y pisa el que traiga la sentencia. Así cambia con cualquier escritura (el
refresco, la clave foránea que vacía `read_by`, una conversión de documentos, una sentencia a
mano) y no depende de que quien escribe se acuerde. Vale con varias instancias, porque el valor
está en la base que todas comparten.

Por qué al azar y no otra cosa:

- La hora (`readAt`, que sale de `new Date()`) se repite: dos refrescos en el mismo milisegundo, o
  un reloj que retrocede. Era la falla del issue.
- El número de transacción (`xmin`), un contador en la fila o una secuencia son de la base, y la
  base los devuelve atrás cuando se restaura un respaldo: el refresco siguiente recibe un número
  que ya se había dado. Así salió el PR original (`xmin` más la hora), y la revisión lo reprodujo
  (ver "Cambios de la revisión").
- La huella del contenido calculada en cada lectura obliga a recorrer el documento entero en cada
  búsqueda, que es justo lo que la memoria evita.
- Un valor al azar es lo único que una restauración no repite.

La migración `0030_catalog_snapshot_revision` agrega la columna con `gen_random_uuid()` por
defecto, de modo que cada foto que ya existía recibe su propio valor, y crea la función y el
disparador. El disparador va escrito a mano en la migración, como los de la 0027: drizzle-kit no
los genera y el esquema en código no los ve (`schema.ts` lo dice en el comentario de la tabla).

Quien lee compara por igualdad la versión de la memoria con la de la base; no hace falta que las
versiones tengan orden. Un índice que estaba en memoria con una versión de antes (la hora, o
`xmin` más la hora) nunca iguala a un `uuid`: se carga una vez al actualizar. Una instancia con el
código anterior sigue funcionando contra la base migrada, porque no nombra la columna.

Supuestos y qué pasa si fallan:

- Que `gen_random_uuid()` no repite un valor (122 bits al azar). Si lo repitiera para la misma
  conexión, justo entre lo que una instancia tiene en memoria y lo que hay en la base, esa
  instancia serviría el índice viejo hasta el siguiente refresco. Nada guardado se pierde.
- Que el disparador está. Si alguien lo quita o lo desactiva, las actualizaciones dejan de
  cambiar el valor y pasa lo mismo de arriba. `migration-0030.test.ts` falla si la migración deja
  de crearlo. Una réplica lógica aplica los cambios sin disparar los disparadores comunes y copia
  el valor del origen, que es lo que corresponde; esto está razonado, no corrido.
- Agregar la columna reescribe la tabla y la toma entera mientras dura. Tiene una fila por
  conexión; con miles de conexiones de catálogo grande, la migración tarda lo que tarde copiarlas.

**Recortar primero.** `clip` corta al tope y después limpia solo lo cortado. Si el corte cae entre
las dos mitades de una pareja, se descarta la mitad que queda. Para cualquier texto guarda lo
mismo que antes (la limpieza reemplaza una unidad por una, así que el largo no cambia y el
corte cae en el mismo lugar); la prueba lo compara con la versión anterior sobre una muestra.

## Para las tareas que siguen

- Una versión nueva de algo que se guarda en memoria no sale de `new Date()` ni de un número que
  la base puede volver a dar (`xmin`, un contador, una secuencia): sale de un valor al azar
  guardado en la fila, que cambia en cada escritura.
- Si ese valor lo tiene que cambiar toda escritura, lo pone la base con un disparador, no cada
  lugar de la app que escribe (propuesta de la revisión).
- Limpiar o validar un texto de la fuente va después de cortarlo al tope, nunca antes.

## Cambios de la revisión (2026-11-20)

Revisión propia (Fable 5.2, esfuerzo alto), contra Postgres 16.16, en dos vueltas. La primera
encontró un grave de diseño que no podía arreglar, porque pedía una migración y el turno de las
migraciones lo tenía otro cambio. La segunda, con otro cambio ya en main, lo arregló. Arriba, "Decisión"
ya dice el diseño final.

**Lo que se reprodujo del PR original.** Con el `catalog.ts` de main fallan sus dos pruebas (reloj
fijo: ve 2 recursos donde hay 3; 50 MB: una limpieza ve 50 000 000 de caracteres). `clip` da lo
mismo que el anterior en todas las cadenas de hasta 5 unidades sobre 6 clases (nulo, letra, medias
parejas altas y bajas) y en 300 000 textos al azar, con todos los topes; armar la foto con un
nombre de 50 MB tarda lo mismo que con uno de 100 KB (0,03 ms), y nada recorre el texto antes de
`clip`.

### 1. Grave, arreglado: `xmin` se repite al restaurar la base, y ahí la versión era otra vez el reloj

**Qué pasaba.** El PR original hacía la versión con `xmin` de la fila más `readAt`, y decía que
"dos refrescos no pueden tener el mismo `xmin`". Pueden: el número de transacción es un contador
de la base, y la base lo devuelve atrás cuando se restaura un respaldo o se vuelve a un punto en
el tiempo. Por lo mismo se repite cuando se promueve una réplica que no alcanzó a recibir lo
último, y cuando el contador de 32 bits da la vuelta; esos dos casos están razonados, no corridos.
El refresco siguiente recibía el mismo número que uno que la restauración deshizo, y lo único que
separaba las dos versiones era `readAt`, el reloj de la app, que es lo que el issue pedía dejar de
suponer. Con la misma hora, la versión se repetía con un catálogo distinto y la instancia que
tenía en memoria el índice deshecho lo seguía sirviendo.

Era muy poco probable (proceso vivo durante la restauración, mismo número, mismo milisegundo, sin
lecturas entre medio) y no perdía nada guardado. Era grave por la regla de `CLAUDE.md`: solo
funcionaba si no se repetían a la vez dos datos que pueden repetirse, y cabía lo robusto.

**Cómo se reprodujo.** Con la app (`refreshCatalog` y `getCatalog`) contra un Postgres de descarte
y el reloj fijo: refresco 1; respaldo en frío; refresco 2, que la app lee y deja en memoria; se
restaura el respaldo con la app viva; refresco 3, con otro catálogo. Antes del arreglo:

```
refresco 1: 739:2026-01-01 00:00:00+00 (2 recursos en la base)
refresco 2: 740:2026-01-01 00:00:00+00 (3 recursos en la base)
  la app muestra: 3 recursos
restaurada: 739:2026-01-01 00:00:00+00 (2 recursos en la base)
refresco 3: 740:2026-01-01 00:00:00+00 (5 recursos en la base)
  la app muestra: 3 recursos; el resumen dice 5
```

Con el arreglo, el mismo guion (la tercera columna es el comienzo de `revision`):

```
refresco 1: 739:2026-01-01 00:00:00+00 7f54e6a6 (2 recursos en la base)
refresco 2: 740:2026-01-01 00:00:00+00 533792bc (3 recursos en la base)
  la app muestra: 3 recursos
restaurada: 739:2026-01-01 00:00:00+00 7f54e6a6 (2 recursos en la base)
refresco 3: 740:2026-01-01 00:00:00+00 0636d7f1 (5 recursos en la base)
  la app muestra: 5 recursos; el resumen dice 5
```

El guion levanta y restaura un Postgres propio, así que no va en la suite: está en otro cambio.

**El arreglo.** La columna `revision` y su disparador (migración 0030), y la versión sale de ahí
(`catalog.ts`, `SUMMARY`). El pedido era una columna con un valor al azar en cada escritura; que
lo ponga un disparador de la base, y no el refresco, es un añadido de la revisión (propuesta): con
el valor puesto por la app, una escritura futura que se olvidara de cambiarlo dejaría otra vez un
índice viejo, y eso es una condición del código, no una garantía de la base.

**Las pruebas, que fallan sin el arreglo.**

- `catalog.test.ts`, "el mismo número de transacción y la misma hora, con otro catálogo, dejan
  ver el segundo". Es el equivalente de la restauración que sí cabe en la suite, no una
  restauración: dos escrituras de la fila dentro de una misma transacción, con la misma hora,
  dejan el mismo `xmin` y el mismo `read_at` (la prueba lo comprueba) con otro contenido, y la app
  lee entre las dos. Con la versión de `xmin` y la hora ve 2 recursos donde hay 3.
- `migration-0030.test.ts`: la migración sobre una base vacía y sobre una con seis fotos escritas
  con el mismo `xmin` y la misma hora, dos veces: cada foto recibe su valor, distinto de los
  demás, nada más cambia y la segunda pasada no toca nada. Después, ocho escrituras de una fila
  (insertar, reemplazar con otro contenido, con el mismo, una sentencia que no cambia nada, un
  valor fijado a mano al actualizar y al insertar, y dos dentro de una misma transacción) dejan
  ocho valores distintos; y vaciar `read_by` al borrar a la persona también lo cambia. Sin el
  disparador en la migración fallan las dos últimas.

**Lo que se probó además.** 60 rondas de tres refrescos a la vez con el reloj fijo, dos memorias y
lectores intercalados, sin ninguna foto vieja (corrido con la versión de `xmin`; la igualdad que
compara no cambió). Si dos lecturas se cruzan puede quedar en memoria el índice más viejo, pero no
se sirve: la lectura siguiente ve que no es el de la base y lo vuelve a cargar.

### Menores

- **Queda para issue.** La prueba de 50 MB pasa en vacío si `clip` deja de usar `replace` y
  `replaceAll`: sin llamadas, `Math.max()` da `-Infinity`. Probado con un `clip` que recorre los
  50 MB con un `for`: la prueba pasa. Falta exigir que haya llamadas, o medir de otra forma.
- **Desaparecieron con el arreglo.** La versión ya no nombra la tabla a mano
  (`"catalog_snapshot"."xmin"`) ni pasa `readAt` a texto, que dependía de la zona horaria de la
  sesión: es la columna `revision`, leída por el esquema.
