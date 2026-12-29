# 0265. Las cuentas sobre tablas grandes usan el índice de la fecha

Fecha: 2026-12-27. Estado: propuesta. Tarea 23 de F3. Sigue al [ADR 0226](0226-large-tables-are-summarized-at-the-source.md)
(resumir en la fuente) y al [ADR 0237](0237-the-engine-that-computes-with-the-model.md) (motor del modelo).

## Contexto

Con cinco millones de filas, una pregunta al modelo tardaba entre 2 y 10 segundos, y la misma cuenta escrita a mano,
medio. Un índice en la fecha no ayudaba: siempre se leía la tabla entera. Las causas, medidas una por una:

1. Cada filtro se escribía como `CASE WHEN ... THEN 1 ELSE 0 END = 1`. La fuente no sabe cuántas filas deja pasar eso:
   esperaba 127 donde había 2,7 millones, y ordenaba en disco lo que se junta en memoria.
2. La fecha se comparaba envuelta en otra expresión, y así ningún índice sirve.
3. Antes de cortar por mes se recorría la tabla para saber entre qué días hay datos, aunque la pregunta ya lo dijera.
4. Cada columna se leía dos veces «como la entrega el conector», una en la consulta de origen y otra al agrupar. La
   fuente copia una expresión en cada lugar que la nombra, así que una fórmula se calculaba tres veces por fila.

## Decisión

1. **Una comparación se escribe tal cual en el `WHERE`**, donde nulo es lo mismo que falso. Solo dentro de un `not` se
   vuelve cierta o falsa antes de darla vuelta.
2. **Una fecha se compara sin envolverla.** Lo que el conector entrega vacío (una fecha sin fin, o fuera de los años 0001
   a 9999) queda afuera con una segunda condición, que también usa el índice. «Después de un día» se escribe como
   «desde el siguiente», y no como «no hasta ese».
3. **En el modelo, lo que se le compara a la fecha de la tabla va junto a la tabla**, no afuera de las uniones. De una foto,
   solo por la fecha de la foto: por cualquier otra columna, buscar llaves repetidas miraría menos filas. Una fecha
   ya comparada se lee sin volver a mirar sus límites.
4. **Los días salen de la pregunta si los dice**, son pocos tramos (hasta 400) y están entre los años 100 y 9899: en los
   bordes del calendario un período puede empezar o terminar en un día que no se escribe. Si no, se pregunta a los
   datos, como antes, con una consulta que saca el primero y el último del índice. De un momento siempre se pregunta,
   porque hay que ver un valor para saber si trae zona.
5. **Una columna ya leída se nombra y nada más** (`SourceColumnRef.clean`). El resultado de una fórmula por fila queda detrás
   de una segunda barrera del dialecto, para que se calcule una vez y se nombre en todos lados.
6. **Un número aproximado se escribe y se vuelve a leer una vez, no tres.** Si es finito se mira en el número.

Vale para todo lo que se resume en la fuente, también los widgets sin modelo (los puntos 1, 2 y 6). El contrato del
conector no cambia, y una fuente que no declara fórmulas tampoco nota nada.

## Cuánto tarda

Postgres 16 local, 5.065.200 filas (579 MB) y 18 meses de ellas (2,7 millones), de punta a punta:

| Pregunta                                   | Antes       | Ahora       |
| ------------------------------------------ | ----------- | ----------- |
| Venta por mes                              | 5,1 s       | 1,2 a 1,3 s |
| Venta por día                              | 2,4 s       | 0,9 s       |
| Unidades por precio, por mes               | 3,7 s       | 1,7 a 2,4 s |
| Una fórmula con condiciones, por mes       | 5,2 s       | 2,0 s       |
| Una división por fila, por mes             | 9,6 s       | 1,6 a 2,9 s |
| Texto dentro de la fórmula, por mes        | 7,0 s       | 2,8 a 4,3 s |
| Fechas dentro de la fórmula, por mes       | 9,9 s       | 3,3 s       |
| Acumulado por mes                          | 3,3 s       | 1,0 a 1,2 s |
| Contra el año anterior, por mes            | 7,1 s       | 2,8 a 3,7 s |
| Una semana por día, sin índice en la fecha | 0,7 s       | 0,4 a 0,6 s |
| Una semana por día, con índice en la fecha | 0,7 a 1,0 s | 0,02 s      |

La máquina es compartida: entre una corrida y otra hay hasta un tercio de diferencia.

A mano, la venta por mes tarda 0,5 s porque Postgres la reparte entre varios procesos. Con uno solo tarda cerca de lo
mismo que ahora el motor.

## Lo que queda, y no se hace aquí

**El conector lee con un cursor, y Postgres no reparte entre procesos lo que se lee así.** Es lo que falta para llegar al
medio segundo. El cursor existe para que un resultado grande no se cargue entero en memoria y para cortar a tiempo.
Un resumen devuelve pocas filas y podría ir sin él, pero hay que decidir cómo se corta uno que no resultó chico.
Queda propuesto como una tarea del conector.

## Supuestos, y qué pasa si fallan

- **Una barrera no cambia el resultado.** Es la que ya prueba la conformidad del conector. Si una fuente la ignorara, la
  fórmula se calcularía de más, con la misma cifra. La primera barrera, la de los permisos, no se tocó.
- **Comparar fechas no falla nunca**, así que hacerlo antes de mirar los permisos no delata ninguna fila. Solo las
  fechas se llevan junto a la tabla.
- **Las sumas de números aproximados pueden cambiar en el último dígito**, porque la fuente junta las filas en otro orden
  (ya lo decía el ADR 0226).
- **Si la pregunta dice los días y llegan filas nuevas de otro día**, no cuentan, igual que antes. Si no los dice, la marca de
  «los datos cambiaron» sigue como estaba.

## Pruebas

- `query-pushdown.test.ts`: los filtros dan lo mismo en la fuente que en la app, ahora también con fechas vacías, sin fin y
  de antes del año 1, y con 18 filtros más.
- `model-engine.test.ts`, «tablas grandes»: el plan de la fuente busca por el índice (por cada nivel, con permisos, en otra
  moneda, comparando y con fotos); una fórmula se calcula exactamente una vez por fila; las fechas raras no cuentan en
  ningún rango. No depende de cuánto tarda nada.
