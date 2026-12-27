# 0255. Comparar períodos en el modelo de datos

Fecha: 2026-12-27. Estado: construido, sin revisar. F5a tarea 4, la parte del motor, y F3 tarea 23. Lleva la
comparación del [ADR 0162](0162-comparacion-de-periodo.md) al motor del
[ADR 0237](0237-el-motor-que-calcula-con-el-modelo.md), y con ella `COMPARED` y `CHANGE` del
[ADR 0228](0228-contrato-del-lenguaje-de-formulas.md).

Lo aprobado es qué se compara con qué, la cuenta de la variación y que la regla la elige la persona. El contrato no
decía cómo se muestra en la respuesta del modelo ni qué pasa con un corte por semana o por un calendario propio: lo
que se resolvió aquí va marcado como **propuesta**.

## Qué se compara con qué

- **La regla es la de la pregunta**: el período anterior, un año antes, tantos días, semanas, meses o años atrás, o una
  regla guardada del espacio. Ninguna está fija en el código. Las guardadas las lee quien llama al motor
  (`comparisonRule`), con los permisos de quien pide.
- **El rango sale de los filtros de la fecha común**, y tiene que tener principio y fin (`range_not_chosen`). Una lista
  de días sueltos, o un momento con su hora, no es un período que se pueda mover (`date_filter_not_comparable`).
- **Cada día se compara con el que dice la regla** (ADR 0162). Las filas del otro período se leen como si hubieran
  pasado el día con que se comparan, así caen en su fila de la respuesta. **Propuesta**: vale para todo corte por
  tiempo, también una semana, un período del calendario propio o cualquier dato del calendario. Por eso una semana
  contra el año pasado compara siete días con siete días, aunque no empiecen el mismo día de la semana.
- **Los días que no calzan.** Un mes se compara entero: septiembre contra los 31 días de agosto. Cortado por mes,
  trimestre o año, el 31 cuenta en su mes. Cortado por día, por semana o por el calendario propio no va en ninguna
  fila, y la suma de las filas puede no dar el total. La respuesta dice qué fechas quedaron sin pareja en cada período.
- **Un filtro del calendario mira el día con que se compara** (propuesta). «Solo los feriados» de este mes se
  compara con esas mismas fechas de antes. Para comparar un feriado móvil con el del año pasado está la regla de
  calendario propio, que dice qué día va con cuál.
- **Todo lo demás es del día verdadero de la fila**: su permiso, la vigencia de una relación, la tasa de cambio y las
  condiciones escritas dentro de una fórmula.
- **Una tabla con un dato por mes** se compara por meses. Contra siete días atrás no se puede: su cifra sale igual, y la
  de antes va vacía con su aviso (`grain_not_available`).
- **Fotos**: cada período toma la suya. La de fin de mes se compara con la de fin del otro mes.

## Cómo sale en la respuesta (propuesta)

- Cada medida trae tres columnas más con su mismo nombre y `part`: `comparison` (la cifra de antes), `difference` y
  `change` (`diferencia / |comparación|`). Lo que no es un número trae solo la primera.
- `comparison` dice los dos rangos, si el período todavía no termina y qué fechas quedaron sin pareja.
- **Lo que solo hubo antes también tiene su fila**: una tienda que dejó de vender se ve, y su cifra de ahora va vacía. El
  ADR 0162 las entrega aparte; aquí van juntas para que el orden, los N primeros y la fila del resto las cuenten.
- **Una moneda que solo hubo antes no impide ordenar** ni pedir los N primeros por la cifra de ahora o por una
  medida con `CHANGE`, cuando la de ahora viene en una sola moneda: la otra tiene su columna, y nada más. Si las dos están en el período pedido, ordenar
  sigue pidiendo elegir una (`mixed_units`).
- Un aviso que habla del otro período lleva `compared: true`. No se puede ordenar por la variación con esas columnas:
  para eso se pide una medida con `CHANGE`.
- Donde no hubo filas, contar da cero. Donde no hay con qué comparar (el 29 de febrero contra un año sin él) va vacío.

## `COMPARED` y `CHANGE`

- Usan el período de la pregunta. Si la pregunta no compara, la medida va vacía con el aviso `comparison_required`.
- Una medida que ya los usa no se compara otra vez: trae solo su columna.
- `COMPARED` no acepta una participación (`TOTAL` adentro), como dice el ADR 0228. Su comparación sale sola al
  preguntar: la parte de antes sobre el total de antes.

## Cómo se escribe para la fuente

Lo primero que se hizo fue una condición por cada día del otro período, repetida en cada lugar que usa la fecha. Una
fuente que compila sus consultas tardaba más en prepararla que en sumar: un año por día, 28 segundos con 280.000 filas.
Ahora la consulta no crece con los días que se piden:

- **Por día se escribe cuántos días se corre la fecha**, y los días seguidos que se corren lo mismo van en un solo tramo.
  «Un año antes» cambia solo en cada 29 de febrero. Lo escriben las plantillas de fechas que el conector declara para las
  fórmulas; con uno que no las declara se vuelve a una condición por día, con las mismas cifras.
- **Por semana, mes u otro período**, una condición por período.
- **Un momento con hora** necesita el borde de cada día en la zona del modelo, una condición por día, igual que al cortar
  por día sin comparar.
- **Solo se escriben los días que tienen filas.** Si mientras se calcula llega una fila de un día que no había, la
  pregunta se calcula de nuevo, como ya hacía el motor.
- Los días sin pareja se quitan solo si los hay, y se escriben solo esos.

Medido en Postgres con 280.000 líneas (con fecha) y 155.000 ventas (con hora) de dos años, contra un año antes:

| Rango y corte               | Fecha, sin comparar | Fecha, comparando | Con hora, sin comparar | Con hora, comparando |
| --------------------------- | ------------------- | ----------------- | ---------------------- | -------------------- |
| Un año por día              | 0,3 s               | 1,0 s             | 2,7 s                  | 5,1 s                |
| Un año por semana           | 0,7 s               | 1,7 s             | 2,0 s                  | 2,8 s                |
| Dos años por día            | 0,3 s               | 1,0 s             | 4,5 s                  | 6,6 s                |
| Dos años por semana         | 1,3 s               | 1,8 s             | 3,1 s                  | 4,6 s                |
| 77 años pedidos, por día    | 0,3 s               | 1,3 s             | 3,4 s                  | 6,1 s                |
| 77 años pedidos, por semana | 1,3 s               | 2,5 s             | 2,4 s                  | 5,3 s                |

Se descartó unir la consulta con una tabla de días: la fuente no sabe cuántas filas quedan y puede recorrerla entera
por cada una (dos años por día, 14 segundos).

## Permisos

El otro período usa los mismos caminos y las mismas políticas. Lo que se lee del calendario del día con que se compara
una fila exige poder ver los dos días, el suyo y ese: si no, el nombre de un día que la persona no ve saldría en un
corte. Quien no ve la fecha de una tabla no puede comparar, porque tampoco puede filtrar por ella.

## Supuestos, y qué pasa si fallan

- **Las dos consultas leen la fuente en momentos distintos** (ADR 0237). Si entran filas entre una y otra, la variación
  las cuenta en un lado. No se guarda ni se pierde nada.
- **El rango cabe en 40.000 días.** Uno más largo se rechaza (`date_span_too_long`), no se corta.
- **Un calendario propio que junta los días sin ningún orden** se escribe con una condición por cada día con filas, y
  será lento con varios años. Los que corren semanas o meses enteros quedan en pocos tramos. La cifra es la misma.
- Comparar hace a lo más el doble de consultas. Sobre cinco millones de filas, 18 meses contra el
  año anterior tardan unos 3 segundos ([ADR 0265](0265-las-tablas-grandes-usan-el-indice-de-la-fecha.md)).

## Pruebas

En `model-engine.test.ts`, contra Postgres. 120 preguntas al azar (cinco reglas, cuatro rangos, diez clases de corte y
dos configuraciones de zona, semana y año) dan lo mismo que la cuenta a mano. Doce medidas de todas las clases, en cinco
situaciones de moneda, fotos y permisos, dan lo que da el otro período al preguntarlo solo, con sus mismos avisos. Al
romper a propósito 54 partes del código, la suite nota 52: las otras dos solo alargan el texto de la consulta. Una prueba cuenta las condiciones que agrega comparar,
de un día a 77 años y por cada clase de corte, y otra mete una venta de un día nuevo a mitad del cálculo.

## Lo que falta de la tarea 4

- Leer las reglas y los calendarios guardados del espacio desde la app (lo conecta F5a tarea 6).
- Los textos de los avisos y las columnas nuevas en pantalla.
