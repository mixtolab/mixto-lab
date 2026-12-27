# 0269. Datasets guardados: una copia que cambia de una vez

Fecha: 2026-12-27. Estado: propuesta. Tarea 3 de F4. Usa el almacén de los ADR
[0033](0033-almacen-de-materializacion.md) y 0064, el motor del ADR 0031 y el acceso a datos del ADR 0032.
Lo marcado **propuesta** no lo pidió el equipo: es una elección de esta tarea.

## Contexto

Hasta aquí un dataset es una consulta que va a la fuente, con caché. El plan pide una segunda forma: guardar su
resultado en el almacén propio y leer la copia. Pide tres cosas de esa copia: que cambie de una vez, que tenga
límites y que declare cada cuánto debería estar al día. Lo que no puede pasar: que un refresco a medias se vea, o que
la copia muestre a alguien una fila que en vivo no vería.

## Decisión

**1. Dos modos, elegidos en el editor del dataset.** En vivo, como siempre, o guardado. Se guarda solo la versión
publicada. Las páginas no se enteran: piden el dataset igual que antes. El refresco es a mano; el programado llega con
la tarea 1 de F4.

**2. Cada refresco escribe una tabla nueva y la pone en una sola transacción.** En esa transacción la tabla queda a la
vista, se anota la copia, se cambia cuál es la del dataset y se retira la anterior. Si algo falla antes (la fuente, un
límite, el almacén, el proceso), nada cambió: se sigue leyendo la de antes y la pestaña dice por qué falló.

**3. Una copia vale solo si salió de lo mismo que se correría hoy.** Se compara una huella de la versión publicada, el
estado de la conexión y las variables del espacio que la consulta usa. Es la regla del ADR 0225. Publicar otra versión
o guardar la conexión (también si solo cambió la clave) deja la copia fuera sin que nadie tenga que acordarse.

**4. Sin copia que valga, decide quien edita el dataset** (**propuesta**): ir a la fuente (valor inicial) o no mostrar
datos hasta refrescar, para una fuente que no puede recibir las consultas de las páginas. En ese caso la página dice que
falta refrescar.

**5. La copia se lee por la misma puerta que todo lo demás** (`runQuery`). El acceso se decide con las políticas de hoy
de la conexión de origen, no con las del día en que se copió, y las filas y columnas se filtran igual. La copia guarda
todas las filas, por eso refrescar pide poder editar el dataset y ver toda la conexión.

Elegir el modo pide lo mismo, como publicar o borrar (ADR 0032): cambia lo que reciben todos. Sin esa regla, quien ve
solo una parte podría volver a en vivo un dataset, perder la copia y no poder rehacerla. Lo decidió Claude con el valor
recomendado; no es una aprobación del equipo.

A quien no recibe todas las filas de un dataset no se le dice cuántas tiene la copia ni cuánto ocupa, y tampoco cuánto
usa el espacio si alguna de sus copias está en ese caso. Se le dice que no se muestra. Es la regla del historial
(ADR 0090). La auditoría anota qué versión se copió, sin esos números.

**6. Lo que cambia por persona no se puede guardar.** Una consulta con parámetros o con variables de quien mira no
entra en modo guardado, y el editor nombra cuáles se lo impiden. Si se publica después una así, no se bloquea la
publicación: la copia deja de valer y rige el punto 4.

**7. Un refresco a la vez por dataset.** Quien refresca toma un turno que vence solo, con el reloj de la base. El turno
se vuelve a comprobar dentro de la transacción del punto 2: uno que se atrasó y perdió el turno termina en
`refresh_superseded` y no pisa al que siguió. El plazo decide cuándo se puede empezar otro, nunca qué copia queda.

En esa misma transacción se vuelve a armar la huella del punto 3, con el espacio, la conexión y el dataset tomados para
que no cambien. Si ya no es la que se copió, el refresco termina en `refresh_outdated` y la copia de antes queda: puede
volver a valer, por ejemplo si publicaron de nuevo su versión.

**8. Límites.** Filas y tamaño por dataset, y tamaño por espacio. La instalación pone el techo (`SAVED_DATASET_MAX_ROWS`,
`SAVED_DATASET_MAX_MB`, `SAVED_DATASETS_WORKSPACE_MAX_MB`) y cada dataset puede pedir menos. El tamaño es el que mide
la base. Pasarse hace fallar el refresco: nunca se guarda una parte. El del espacio se decide al poner la copia, con el
candado del almacén, para que dos refrescos juntos no lo pasen.

El código no pone otro tope: la base solo exige números desde 1.

**9. Frescura esperada.** Cada dataset puede declararla, del largo que quiera. Pasado ese tiempo la copia se sigue leyendo, y el editor y la
página la marcan como atrasada. Vacía, no avisa: no hay un plazo de fábrica. Las alertas de la tarea 9 leerán este dato.

**10. Limpieza.** La copia retirada se borra al terminar el refresco. Si alguien la está leyendo, la quita una tarea que
corre cada cinco minutos, que también borra las de datasets eliminados. Las toma al azar, para que unas que no se
pueden borrar no dejen sin turno a las demás.

## Dónde vive

- `dataset_saved` (lo elegido, el turno y la última falla) y `dataset_copy` (cada copia), migración 0047.
- `apps/web/src/server/saved-datasets.ts` elige y refresca; `saved-copy.ts` dice si una copia vale; el motor lee.
- Todas las copias de un espacio comparten esquema y rol de solo lectura en el almacén, para que la tarea 4 pueda unir
  unas con otras.
- `packages/query/src/stream.ts` lee un resultado por lotes, sin tenerlo entero en memoria.
- `apps/web/src/server/saved-*.ts` entra a la lista de rutas sensibles (**propuesta**): decide qué datos se sirven.

## Límites que se aceptan

- **Lo que se guarda no es idéntico letra por letra en dos casos.** Un valor JSON pierde el orden de sus claves, y una
  hora con más de seis decimales de segundo se redondea. El resto de los tipos da lo mismo, probado con valores raros.
- **Una columna con nombre repetido, vacío o de más de 63 bytes no se guarda:** el refresco falla y lo dice.
- **Si la consulta usa la hora actual, la copia tiene la hora en que se leyó.** Es lo que significa guardar.
- **Al refrescar, la copia nueva y la anterior ocupan disco a la vez.** Está avisado en la guía de instalación.
- **Copiar no obedece el tope de filas por consulta de la conexión,** que es para pantallas: obedece los del punto 8. El
  tope de datos leídos de la fuente sí vale, y también el aviso antes de una lectura grande.
- **Cerrar la página corta el refresco** y deja la copia anterior, como en el ADR 0091. En un armado serverless además
  lo corta el plazo de la plataforma.
- **El tope por espacio es uno para toda la instalación.** Elegir uno distinto por espacio es de los topes de F4.
- **El historial dice qué ejecución fue un refresco,** pero no cuáles leyeron la copia y cuáles la fuente.
- **Borrar un espacio dejaría sus copias en el almacén.** Hoy la app no borra espacios.

## Lo que sigue

- **Tarea 4:** el rol de lectura ve todas las copias del espacio. La tarea tiene que armar ella las referencias entre
  datasets y comprobar el acceso de cada uno; el rol no la protege de una referencia a una copia ajena.
- **El motor del modelo sigue leyendo en vivo,** y la pestaña lo dice al elegir el modo. Que use las copias va antes de
  F5a tarea 7, con el ADR 0272, y ahí se quita ese texto.
- **Tarea 9:** avisar por una copia atrasada y marcarla en la página tienen que ser dos elecciones aparte. Hoy el plazo
  solo la marca.

## Alternativas

- **Vaciar y llenar la misma tabla en una transacción.** Una tabla grande retendría el candado de todos los que leen
  mientras se copia.
- **Marcar la copia como vencida al publicar o al editar la conexión.** Depende de que cada camino se acuerde de marcar.
- **Una copia por persona.** Repite los mismos datos y deja de valer al cambiar una política.
- **Guardar en la caché de resultados.** Puede botar una entrada en cualquier momento y guarda resultados enteros, no millones de filas.
