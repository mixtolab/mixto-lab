# 0251. El motor calcula las medidas por fórmula

Fecha: 2026-12-27. Estado: construido, sin revisar. F3 tarea 23. Aplica el contrato del
[ADR 0228](0228-contrato-del-lenguaje-de-formulas.md) (puntos 3, 5 y 7) en el motor del
[ADR 0237](0237-el-motor-que-calcula-con-el-modelo.md), con el documento del
[ADR 0250](0250-el-modelo-de-datos-version-2.md). Lo marcado como **propuesta** no estaba pedido.

## Cómo se calcula

1. **Una fórmula se separa en totales.** Un total es una medida del modelo que junta una columna, o un resumen
   escrito en la fórmula (`SUM([lineas].[unidades] * [lineas].[precio])`). Cada uno se pide como una medida más de su
   tabla: mismos caminos, permisos, fotos, conversión y avisos que ya tenía el motor. El mismo total se pide una vez,
   lo usen las medidas que lo usen.
2. **La cuenta entre totales la hace el servidor**, exacta hasta el final. Un promedio entra como su suma y su
   cuenta, sin redondear.
3. **La cuenta por fila la hace la fuente**, y solo sobre las filas que quedan: los permisos y los filtros de la
   pregunta van en una capa más adentro, detrás de la barrera del conector. Una fila que la persona no puede ver no
   entra en la cuenta ni la hace fallar.
4. **`TOTAL` es otra agrupación** de las mismas filas, con los cortes que conserva. Se piden los permisos de los
   caminos de todas las agrupaciones de esa tabla, para que una parte y su total miren lo mismo.

## Decisiones

- **La moneda.** Se convierte el resultado de cada fila, no cada columna. Lo que va dividido por un monto (unidades
  por peso) se divide por la tasa.
- **Sin moneda pedida, si los montos traen la suya en una columna, la fórmula sale separada por moneda**, y con ella
  todos sus totales: también los conteos, las unidades y cada `TOTAL`. Las filas que no dicen su moneda quedan fuera de
  todos. Si no, la venta en una moneda se dividiría por las boletas de todas. Una cuenta de otra tabla se separa por la
  misma columna si llega a ella; si no llega, `mixed_units`. Pidiendo una moneda no hace falta separar: ahí un conteo sí
  incluye las filas sin moneda, que no suman, y el aviso `currency_missing` dice cuántas son.
- **Una participación separada por moneda no es plata.** Su columna dice de qué moneda son sus filas en
  `splitCurrency`, y `currency` queda para los montos. **Propuesta.**
- **El calendario.** A sus columnas se llega por la fecha de la tabla, la suya o la otra que pide la pregunta. Una tabla
  por mes no puede leer una columna de día (`grain_not_available`), y quien no ve la fecha no recibe la medida. Lo mismo
  al cortar o filtrar por una columna del calendario, que hasta ahora mostraba los días a quien no podía ver la fecha:
  la columna sale vacía, y el filtro se rechaza.
- **Sin moneda pedida, dos montos de monedas distintas no se juntan** (`mixed_units`). Se mira medida por medida, con
  la moneda en que de verdad llega cada total. Tampoco sale una fórmula separada por moneda que usa un monto que viene
  de otra parte, aunque solo lo compare con cero: no hay una columna donde poner el resultado.
- **Fotos.** Cada resumen sobre una tabla de fotos se junta en el tiempo como dice la medida donde está escrito.
  `TOTAL` no puede quitar un corte de tiempo sobre fotos (`not_additive_over_time`), tenga el nombre que tenga.
- **La fila del resto.** Cada total se calcula de nuevo desde el detalle de lo que no se mostró. Un `TOTAL` ahí es el
  de toda la pregunta, también el que conserva un corte: esa fila no tiene región que conservar. **Propuesta.**
- **Una fórmula que solo pide totales** (`TOTAL([venta])`) también pide los suyos con todos los cortes, para saber qué
  filas tiene la respuesta. Si su tabla no llega a ese corte, la medida no se da. **Propuesta**: que no dependa de qué
  otras medidas la acompañen.
- **Los avisos salen con el nombre de la medida que se preguntó**, una vez cada uno. Si dos totales avisan de lo mismo
  queda el que cuenta más filas, y sin monto: lo que faltó en un total no es lo que le falta al resultado.
- **`empty_operands`** dice en cuántas filas faltaba una parte y en qué columnas, o en cuántas filas de la respuesta le
  faltó un total a la cuenta. Se cuenta después de los permisos.
- **`formula_not_available`** cambia de sentido: ahora dice qué parte no se puede calcular (`running`, o una función
  que esa fuente no tiene). Las demás medidas de la pregunta salen igual.
- **`formula_too_large`**, nuevo: los topes del ADR 0228 valen para todas las fórmulas de la pregunta juntas. Si cada
  una cabe y todas juntas no, falla la pregunta entera.

## Lo que cambia para quien llama al motor

`answerModelQuestion` pide tres datos más: `now`, `workspace.timezone` y `workspace.weekStart`. Son para `TODAY()` y
las funciones de fecha cuando el modelo no trae su sección de tiempo; si la trae, valen su zona y su semana.

## Pruebas

En `model-engine.test.ts`, contra Postgres y con una cuenta que solo lee. 150 preguntas al azar con once fórmulas, en
dos zonas y con una política de filas, dan lo mismo que la cuenta hecha a mano sobre las filas. Aparte van monedas,
fotos, permisos, vacíos, la fila del resto y dos tablas de hechos. Al romper a propósito 40 partes del código la suite
lo nota, salvo en una: contar vacíos también en la fila del resto solo gasta de más.

## Lo que todavía no

- `RUNNING`, `COMPARED` y `CHANGE` llegaron después: [ADR 0254](0254-el-acumulado-dentro-de-una-formula.md) y
  [ADR 0255](0255-comparar-periodos-en-el-modelo.md).
- Los conectores que no declaran fórmulas: ahí solo se calculan las cuentas entre medidas que ya existen.
- Medir una fórmula por fila sobre millones de filas: hecho en el
  [ADR 0265](0265-las-tablas-grandes-usan-el-indice-de-la-fecha.md).
- La pantalla para escribirlas (tarea 27).

## Supuestos, y qué pasa si fallan

- **Las sentencias de una pregunta leen la fuente en momentos distintos** (ADR 0237). Si entran filas entre una y otra,
  una participación puede sumar un poco más o menos que uno. No se guarda ni se pierde nada.
- **La barrera del conector detiene a la fuente** de calcular la fórmula antes de filtrar. Si fallara, una fila que no
  se ve podría hacer fallar la consulta, nunca entrar en la cifra. La conformidad del conector lo prueba.
