# 0275. Datasets que leen de otros datasets guardados

Fecha: 2026-12-27. Estado: propuesta. Tarea 4 de F4. Sigue al ADR [0269](0269-datasets-guardados.md) y al
acceso a datos del ADR [0032](0032-contrato-de-acceso-a-datos.md). Lo marcado **propuesta** no lo pidió el equipo.

## Contexto

La tarea 3 dejó copias de datasets en el almacén. Ahora un dataset se puede armar sobre ellas, también cruzando
conexiones distintas. Lo que no puede pasar: que así alguien vea filas o columnas que no vería en cada origen,
que alguien llegue a una copia que no le toca, que la cadena se muerda la cola, o que una cifra armada con
datos atrasados parezca al día.

## Decisión

**1. Un dataset sin conexión lee de otros.** Se crea con «Datos guardados de otros datasets». Su definición
(versión 5) nombra cada origen con el nombre de la tabla con que se escribe en la consulta:
`references: [{ name, datasetId }]`. Cada origen tiene que estar publicado y en modo guardado. La consulta se
escribe en el SQL del almacén y se envuelve: `with "ventas" as (select <columnas> from <copia>), … (consulta)`.

**2. Acceso cerrado por defecto, decidido en cada lectura.** Ve el dataset encadenado solo quien ve enteros
todos sus orígenes, directos e indirectos: todas las filas y ninguna columna vacía. Se comprueba al leer, al
probar, al refrescar, al publicar y al cambiar el modo, no solo al refrescar: si después se quita un acceso o
se marca una columna sensible, deja de entregarlo desde la consulta siguiente, aunque la copia sea vieja. El
aviso no nombra los orígenes. La política propia del dataset encadenado se aplica además sobre su resultado.

La columna oculta de un origen no se lee: no entra en la consulta ni en los permisos con que corre. Ocultar una
columna deja vieja la copia del que la usaba.

**3. La base de datos lo hace cumplir.** Cada dataset encadenado corre con su propia credencial de solo
lectura, con permiso de `SELECT` solo sobre las columnas nombradas de las copias que usa. Una consulta que
nombra otra tabla u otra columna la rechaza la base, no la app. La limpieza quita las credenciales de datasets
borrados y las que ya no leen nada.

**4. Una copia atrasada se hereda.** La copia del encadenado anota de qué copias salió
(`dataset_copy.inputs`, migración 0049). Si alguna de ellas pasó su plazo, la que salió de ella está atrasada;
si hay una más nueva de un origen, la copia lo dice. Su «leída» es la más antigua de las que usó.

**Quitar una copia no espera a quien la lee.** Refrescar un encadenado lee la copia de su origen y, con esa
lectura abierta, pide el candado de las copias del espacio para poner la suya. El refresco del origen quita la
copia anterior con ese mismo candado: si esperaba a los lectores, los dos quedaban trabados hasta el plazo, y
la base no lo veía. Ahora el almacén toma la tabla sin esperar (`nowait`); si la están leyendo, no cambia nada
y la limpieza la quita después.

**La huella de una copia sale de lo que esa copia leyó.** Al refrescar un encadenado, de cada origen se anota la
huella guardada de la copia que se eligió y las columnas ocultas que se dejaron fuera, en el mismo paso en que se
eligen. Antes se averiguaba después: si en medio alguien ocultaba una columna o publicaba otra versión del origen,
la copia salía con lo viejo y anotaba lo nuevo, así que pasaba por estar al día. Al poner la copia se compara con
la huella de hoy, con los candados tomados; si algo cambió, el refresco falla con su motivo y queda la copia de
antes. No depende de plazos ni de que dos cosas no pasen a la vez.

**Cada dataset de la cadena se averigua una vez por recorrido.** La huella de hoy recorría cada camino: en una
cadena en capas, el doble de consultas por capa. Ahora se recuerda lo ya averiguado mientras dura ese recorrido, y
el costo crece con la cantidad de datasets. No se guarda entre peticiones: cada lectura vuelve a mirar cómo está
todo hoy.

**5. Sin ciclos.** Guardar una versión y publicar recorren el mapa de dependencias; un ciclo se rechaza con el
camino por sus nombres. Publicar lo que lee de otros toma el candado del espacio, para que dos publicaciones a
la vez no cierren entre las dos un ciclo que ninguna ve.

Cambiar cómo se guarda un encadenado o refrescarlo pide además verlo entero a él, como publicarlo o borrarlo.

El nombre de tabla de un origen lleva las letras de cualquier idioma («año» vale), sin mayúsculas, hasta los 63
bytes que admite la base.

**6. Refrescar la cadena.** En la pestaña «Guardado» se elige qué refrescar: solo este, este y lo que necesita,
o además lo que depende de él (el valor inicial, **propuesta**). La pantalla pide cada uno por su ruta, fuentes
primero, con sus permisos, límites y avisos; una falla detiene solo a los que dependen del que falló. El orden y
lo que se salta salen de `core/dataset-graph.ts`, probado con mapas al azar. El refresco programado de la tarea
1 usará las mismas funciones.

**7. «Resumen de» (propuesta del plan).** Cualquier dataset puede declarar qué dataset resume, por qué columnas
agrupa (una fecha, además, cómo se cortó: hora, día, semana, mes, trimestre o año, con su zona, el día en que
parte la semana y el mes en que parte el año) y qué cuenta trae cada una: suma, mínimo, máximo o conteo. El
promedio no se guarda: se guardan suma y conteo. Publicar comprueba que las columnas del detalle existan y sean
del tipo que se declaró. Aquí solo se declara; lo usa F5a tarea 7.

**8. Para un agente, los orígenes se miran como él los ve.** A un agente una columna sensible le llega vacía
(ADR 0271), así que un origen con una columna sensible no lo ve entero: el encadenado queda cerrado para él
aunque la persona sí lo vea. La columna oculta no se lee para nadie. La política propia del encadenado vale
también para el agente.

El nivel de salida sale de las conexiones de las que viene, directas e indirectas, **como estén hoy** y no como
estaban al hacer la copia: vale **lo más estricto** de todas. Si una no le da nada, tampoco el encadenado; si la
más cerrada da «Solo cifras resumidas», el mínimo de filas es el más alto entre las que lo piden y el menor y el
mayor, lo menos que alguna dé. Si algún origen no se puede determinar (borrado, sin publicar o con su conexión
quitándose), no se entrega nada. Un encadenado no tiene un nivel propio.

El mínimo cuenta las filas del encadenado, igual que en un dataset de una conexión cuenta las de su consulta.
Una consulta que antes junta o repite filas cambia cuántas de la fuente hay detrás de cada una; quien la
escribe ve los orígenes enteros. Contar las filas de la fuente detrás de cada cifra queda como **propuesta**.

**9. La ficha de «Acceso» vale igual.** Las columnas de un encadenado se marcan como las de cualquiera (ADR
0273). Como no tiene conexión, la ficha trae `connection: null` y no ofrece la «primera protección» ni la lista
de datasets abiertos de una conexión.

## Lo que queda fuera

- **Filas recortadas por persona (propuesta pendiente).** Hoy quien ve solo una parte de un origen no ve nada del
  encadenado. Filtrar en cada lectura las filas de cada origen antes de cruzarlas es posible, pero cambia el
  resultado de las cuentas según quién mira; queda para decidirlo aparte.
- **Consultas largas, estimación y caché de resultados** no valen para un dataset encadenado.
- **Los modelos de datos** no lo admiten todavía. Ya leen las copias de los datasets con conexión (ADR 0272); falta
  ajustar cómo leen las de uno que no la tiene (F5a tarea 7), y la pestaña «Guardado» de un encadenado lo dice.
- **Acceso al declarar un resumen.** Publicar compara «Resumen de» con las columnas publicadas del detalle,
  también las ocultas, sin mirar si quien publica las ve: el rechazo deja saber si una existe y su tipo. Hoy
  solo se declara; F5a tarea 7 decide con qué acceso se responde con un resumen.
- **Apagar el modo guardado de un origen** que otros leen no avisa (borrarlo sí pregunta); quedan sin datos, con
  su motivo.

## Supuestos

- **Las tablas de las copias tienen las columnas que dice su registro.** Si el almacén no las tiene, la
  consulta falla; no entrega de más.
- **Una política que no calza con su resultado cierra el acceso** también por aquí. Con un origen publicado sin
  columnas medidas, se comprueba contra las de su copia al leer.

## Alternativas

- **Un rol que lea todas las copias del espacio.** Es el de la tarea 3; bastaría una consulta mal armada para leer
  una copia ajena.
- **Guardar la lista de números de copias en la huella.** Dejaría vieja la copia a cada refresco del origen, y con
  «no mostrar datos hasta refrescar» la apagaría sin que nada haya cambiado.
- **Un solo pedido que refresque toda la cadena en el servidor.** Alarga una petición sin límite y duplica los
  permisos y avisos que ya tiene el refresco de cada uno.
