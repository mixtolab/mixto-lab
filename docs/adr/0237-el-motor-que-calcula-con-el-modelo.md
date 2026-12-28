# 0237. El motor que calcula con el modelo de datos

Fecha: 2026-12-27. Estado: construido y revisado en frío. F5a tarea 2. Aplica los ADR
[0225](0225-contrato-del-modelo-de-datos.md) (contrato, aprobado por el equipo),
[0226](0226-las-tablas-grandes-se-resumen-en-la-fuente.md) y
[0227](0227-esquema-del-modelo-de-datos.md). No cambia ninguna de sus decisiones. Aquí va lo que
quedó abierto. Lo marcado como **propuesta** no estaba pedido.

## Qué hay

`answerModelQuestion` en `packages/query/src/model/`. Recibe el modelo, la pregunta, los datasets ya
resueltos, quién pide y una función que corre una sentencia en su fuente. No abre conexiones ni lee
la base de configuración: eso, las rutas y las pantallas son de las tareas siguientes.

## Cómo calcula

1. **Cada tabla de hechos se agrega sola.** Las medidas de la misma tabla, con el mismo momento de
   foto y la misma moneda, van en las mismas sentencias. Lo demás va aparte y se junta en memoria por
   los cortes. Nunca se une un hecho con otro, así que no se duplican filas.
2. **Se agrupa con `compilePushdown`** (ADR 0226), sobre una consulta que el motor arma alrededor de
   la del dataset: las relaciones van como `LEFT JOIN`, las tasas y las fotos como subconsultas. No
   hay un segundo camino para agrupar.
3. **La llave única se comprueba en la misma sentencia que suma.** Si el lado «uno» repite la llave, o
   dos vigencias se pisan, falla con `relation_key_not_unique` nombrando la relación. Así se rechaza
   también el muchos a muchos que aparece en los datos. El código `many_to_many` no se usa: el esquema
   no deja declararlo.
4. **Antes de calcular solo se pregunta el primer y el último valor** de las columnas de fecha que hay
   que repartir por zona o convertir. Si entre esa consulta y la suma aparecen fechas fuera del rango
   (de la fila, de una vigencia o de su momento), se calcula todo de nuevo una vez; si vuelve a pasar,
   `data_changed`.
5. **Los períodos se escriben sin funciones de fecha de cada motor:** un `CASE` con los límites como
   valores del texto, y `CAST(... AS date)`, que es del estándar. Los límites salen del rango del paso
   4, con un tope de 40.000 períodos.
6. **Las fotos se eligen en una consulta aparte**, una vez por pregunta, y sus fechas van siempre
   escritas en las que siguen: una foto que llegue entremedio no se suma. La fecha es la misma para
   toda la pregunta; los filtros y permisos de filas se aplican después. El día de una foto por hora,
   para su tasa, es el de la zona del modelo.
7. **La conversión va dentro de la sentencia:** una tabla de tasas por día, con la última tasa que vale
   dentro del plazo del modelo. Una tasa repetida el mismo día falla; una que no es positiva cuenta
   como que falta. La política de filas del dataset de tasas vale también ahí.
8. **La moneda y la unidad de la columna cuentan** ([0223](0223-moneda-y-unidad-por-columna.md)). Si la
   medida no dice ninguna, una suma, promedio, mínimo o máximo toma la de la columna del dataset, y se
   convierte como si la dijera el modelo; contar no hereda nada. **Propuesta:** si el modelo y la
   columna nombran cosas distintas (dos monedas, dos unidades, plata y kilos), la cifra no se entrega
   (`mixed_units`, con la columna): no hay cómo saber cuál vale. Una columna de montos que no nombra
   su moneda no contradice a la que declara el modelo, que es más precisa. Las fórmulas que combinen
   medidas tendrán que aplicar la misma regla entre ellas. Lo que dice la columna sale solo junto
   con su cifra: si la cifra no se entrega, tampoco su moneda ni su unidad, para no delatar nada de
   una columna que quien pide no ve.

## Permisos

- Si el modelo tiene alguna política de filas, cada tabla alcanzable desde la de hechos con una
  política que no deje ver todo limita la cifra por el camino por defecto y, además, por el que la
  pregunta usa. Sin camino por defecto, se exigen todos (hasta 16). El calendario cuenta por la fecha.
- Si algo no se puede limitar (un atributo que ninguna política alcanza, sin `openTables`, un dataset
  que falta, demasiados caminos), la medida no sale y se avisa `restricted`.
- El filtro va escrito dentro de la sentencia, con sus valores como parámetros. Cada sentencia lleva
  `access` y `governed` para quien la ejecuta.

## Lo que decidió esta tarea

- **Con qué fecha se toma la tasa** cuando la pregunta pide otra fecha (`relations`): no es una regla
  fija. Es una elección: `default`, la de la tabla (lo que vale sin decir nada), o
  `asked`, la que pide la pregunta. En una foto, siempre la fecha de la foto. Nace de un mensaje de
  el equipo (27-dic-2026). **Propuesta:** guardarla en el modelo como
  elección de quien lo arma. Desde la versión 2 del documento va en `rates.dateUsed`, y el motor la lee
  de ahí ([ADR 0250](0250-el-modelo-de-datos-version-2.md)).
- **Un resultado cortado por un tope es un error** (`truncated_input`), no una cifra parcial. El aviso
  `truncated` del contrato queda sin usar hasta que el orden y el tope se lleven a la fuente.
- **Comparar períodos** quedó para la tarea 4, que también decide cómo lo muestra la respuesta:
  [ADR 0255](0255-comparar-periodos-en-el-modelo.md).
- **Cortar por hora no se puede** (`grain_not_available`): ningún nivel de la pregunta lo pide hoy.

## Lo que le toca a quien lo llame

- Pasar `access` como `appliedAccess` a `executeQuery`, guardar el historial y usar en la llave de
  caché el `accessKey` de **todos** los datasets del modelo (ADR 0225, permisos 7 a 10).
- No mostrar a quien pregunta el texto de las sentencias: los límites de fecha salen de todas las
  filas, también de las que esa persona no ve.
- Con `governed`, no entregar ni guardar el mensaje de error de la fuente.
- Decidir quién puede preguntar, y exigir acceso completo para probar un borrador.

## Supuestos, y qué pasa si fallan

- **Cada sentencia lee la fuente en su momento.** Si los datos cambian entre dos, las cifras de dos
  tablas, la fila del resto o un aviso pueden ser de momentos distintos. No se guarda nada con eso.
  Leer todo sobre una misma foto de la base pide cambiar el contrato del conector.
- **La fuente entiende `LEFT JOIN`, `VALUES`, funciones de ventana y `CAST` del estándar.** Una que no,
  devuelve un error y no hay cifra. El motor se probó solo contra Postgres; los demás conectores y las
  copias guardadas se prueban cuando se conecten a modelos.
- **Los datasets de una sentencia están en el mismo lugar.** Si no, `needs_saved_copy`. Desde el ADR
  [0272](0272-los-modelos-leen-las-copias-guardadas.md) ese lugar también puede ser el de las copias guardadas.
