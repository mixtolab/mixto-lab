# 0250. El modelo de datos, versión 2: medidas por fórmula y la fecha de la tasa

Fecha: 2026-12-27. Estado: construido, sin revisar. F3 tarea 23. Aplica los ADR
[0225](0225-contrato-del-modelo-de-datos.md) y [0228](0228-contrato-del-lenguaje-de-formulas.md) (contratos,
aprobados por el equipo) y sigue al [0227](0227-esquema-del-modelo-de-datos.md). No cambia ninguna de sus
decisiones. Lo marcado como **propuesta** no estaba pedido.

## Qué cambia en el documento

- **Una medida puede ser una fórmula.** `value: { kind: "formula", formula, currency? }`. La fórmula es la
  estructura del ADR 0228, nunca un texto. La medida no dice su tabla: puede juntar dos de hechos, y desde
  cuál se ve cada resumen sale de las columnas que nombra.
- **`rates.dateUsed`**, optativo: con qué fecha de cada fila se busca su tasa cuando la pregunta corta por otra.
  `default`, la de su tabla, que es lo que vale si no se dice; `asked`, la que pide la pregunta. Es la elección
  que el ADR 0237 dejó para esta versión. El motor la lee del modelo y ya no la recibe aparte.
- **De la 1 a la 2 no cambia nada.** Todo lo nuevo es optativo: la conversión devuelve lo mismo.

La forma congelada (`data-model.v2.json`) dice solo la estructura. Los topes de una fórmula se miran antes del
esquema, sin recorrerla, y después se mira que se pueda escribir y volver a leer igual.

## Lo que se revisa

Con el documento solo (`validateDataModel`): que cada nombre exista, que no haya ciclos, que cada resumen se vea
desde una sola tabla (`many_to_many`, `ambiguous_path`), que una foto diga cómo se junta en el tiempo, y que no
use variables de página.

Con los datasets (`checkDataModelDatasets`): tipos, niveles, monedas y unidades. Cada problema trae la ruta de la
pieza que falla (`/measures/margen/value/formula/args/0`). Una medida que usa a otra con problemas sale como
`broken_measure`: el problema de verdad va una sola vez, donde está.

## Decisiones

1. **La moneda de una fórmula.** Una columna de montos que nombra su moneda (ADR 0223) se queda con ella.
   `value.currency` dice en cuál están las demás: una fija, la del espacio o la que traiga otra columna. Sin
   ella se toma la del espacio y sale el aviso `currency_not_declared`, igual que en una medida que junta una columna.
   Si la dice y ninguna columna la toma, se rechaza (`currency_not_used`): lo normal es que falte marcar la columna como
   monto en su dataset, y sin eso se sumarían varias monedas como si fueran un número.
2. **La moneda que cambia por fila** (ADR 0228, punto 7.5) se sigue como parte de la moneda. Un monto así no se
   suma ni se compara con un número escrito, salvo el cero.
3. **Con tasas en el modelo, un total no se junta con un número escrito**, aunque hoy esté en una moneda fija:
   la pregunta puede pedirlo en otra y el número quedaría en la de antes. Dentro del resumen sí se puede, porque
   se convierte el resultado de la fila. Por lo mismo, dos totales en monedas distintas sí se juntan: llegan
   convertidos. Si la pregunta no pide moneda, quien calcula tiene que rechazarlo (`mixed_units`).
4. **Un corte de `TOTAL` es una dimensión del modelo**, no una columna: `TOTAL([venta], [zona])`. Es por lo que se
   corta una pregunta. Al leer el texto de una fórmula de modelo ese nombre se tomaba por una medida y no había
   cómo escribirlo; quedó corregido.
5. **Propuesta: el formato.** La moneda y la unidad salen de la fórmula y no se repiten en `format`. `unit` le pone
   nombre a lo que no lo tiene (unidades por existencia: `vueltas`), y desde ahí vale para quien la use. Pedir como
   porcentaje un monto, o como monto una cantidad, se rechaza.
6. **Entradas propias**: `@mixto/core/data-model` y `@mixto/query/model`. El modelo trae ahora el lenguaje de fórmulas
   entero, y ni el navegador ni los hilos que dibujan gráficos lo usan. El índice de cada paquete no los carga.
7. **Lo ya guardado** ([ADR 0239](0239-guardar-publicar-y-verificar-el-modelo.md)) se abre, se edita y se publica igual.
   Una versión guardada no se reescribe: sigue en la 1 y se convierte al leerla. Lo que se guarde desde ahora queda en
   la 2. Guardar sin cambios no crea una versión, y una marca de verificada no cae por el cambio de forma. De una
   medida por fórmula depende todo lo de las medidas que usa, y las dimensiones de sus `TOTAL`.

## Lo que todavía no

No hay pantalla para escribir una medida por fórmula. Calcularla es del motor:
[ADR 0251](0251-el-motor-calcula-las-medidas-por-formula.md).

Para quien siga:

- Lo que cada persona puede ver de una medida por fórmula sale de `expandFormula(...).names`, con las medidas de por
  medio, no de las columnas que nombra ella misma.
- Renombrar una medida cambia las fórmulas que la usan (punto 7.8): es del editor, que guarda las dos juntas.

## Supuestos, y qué pasa si fallan

- **Que `workspaceCurrency` llegue a la revisión.** Sin ella, un monto que nadie nombra cuenta como otra moneda y no
  se junta con ninguna: se rechaza de más, nunca de menos.
- **Que las tasas estén para las dos monedas** lo dicen los datos: lo que no se pudo convertir sale en el aviso
  `rate_missing`, como hoy.
