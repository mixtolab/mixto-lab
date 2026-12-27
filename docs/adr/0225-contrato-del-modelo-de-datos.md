# 0225. Contrato del modelo de datos

Fecha: 2026-12-26. Estado: **aprobado por el equipo** (26-dic-2026), sin construir. Es un contrato de
una sola vez (F5a tarea 1). Lo marcado como **propuesta** no estaba pedido. Las reglas de cálculo
pedidas están en el registro interno, "Reglas de cálculo del modelo".

El equipo aprobó las cinco recomendaciones de su resumen: agrupar donde están los datos; el permiso
sigue las uniones y lo que no se puede limitar no se muestra; una misma fecha de foto para todos;
tasa anterior hasta 7 días; y uniones con vigencia en la versión 1. El cambio al contrato del
conector que nombra el punto 5 no entra en esta aprobación.

Una revisión en frío (26-dic-2026) sumó reglas que faltaban y cerró dos caminos de fuga. No cambia
ninguna de las cinco recomendaciones.

## Contexto

Un modelo dice una vez cómo se relacionan las tablas y qué significa cada medida. Con él, una
persona, el editor visual y un agente piden lo mismo ("venta y presupuesto por cadena y mes") y
reciben la misma cifra, con los permisos de quien pregunta. Nada viene fijo: ni rubro, ni moneda,
ni idioma, ni zona horaria, ni calendario. El motor puede sugerir; solo vale lo que una persona
guarda en el modelo.

## Decisión

### 1. El documento del modelo (`data-model`, versión 1)

Es un documento guardado, con versión de esquema y conversión probada (ADR 0005). Tiene versiones
publicadas e inmutables, como un dataset (ADR 0028).

| Pieza                        | Qué declara                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tables`                     | Qué datasets entran. De cada uno: su llave (`key`; en una foto es obligatoria y va sin la fecha), si es de movimientos o de fotos (`kind: rows \| snapshot`), su fecha por defecto (`date`) y otras con nombre (`otherDates`), cada una con su columna, su tipo (`local` o `instant`) y su detalle (día, mes u otro), los valores fijos de sus parámetros (`params`) y, en una foto, `gaps: none \| carry` |
| `relations`                  | De muchos a uno o uno a uno (`cardinality`): pares de columnas (`on`), nombre, si es la de por defecto (punto 3) y vigencia (`desde` y `hasta` contra una fecha del origen)                                                                                                                                                                                                                                |
| `dimensions` y `hierarchies` | Columnas por las que se puede cortar, y sus niveles en orden                                                                                                                                                                                                                                                                                                                                               |
| `measures`                   | Qué se calcula (abajo), formato, moneda o unidad y, en tablas de fotos, cómo se junta en el tiempo (`overTime: last \| first \| average`, obligatorio; el editor propone `last`)                                                                                                                                                                                                                           |
| `time`                       | Zona, primer día de la semana, mes en que parte el año y, si el negocio lo tiene, su tabla de calendario                                                                                                                                                                                                                                                                                                   |
| `rates`                      | Tabla de tasas (fecha, moneda, valor en la moneda base), moneda base y cuántos días atrás se puede buscar una tasa                                                                                                                                                                                                                                                                                         |
| `openTables`                 | Tablas que quien administra el acceso declaró sin restricción para un atributo (punto 4)                                                                                                                                                                                                                                                                                                                   |

Las columnas se nombran como en el dataset (ADR 0038). Si una columna que el modelo usa
desaparece o cambia de tipo, lo que depende de ella no se entrega. Un dataset de una tabla del
modelo no puede usar variables de la persona ni pedir parámetros sin valor fijo.

Una tabla con varias fechas (venta y despacho) usa la de por defecto; otra se pide por su nombre en
`relations`, haya o no calendario, y comparte los nombres con las relaciones. Un calendario es una
tabla del modelo con su columna de día y sus niveles en orden; se llega a él por la fecha de cada
tabla, nunca por una relación. Las equivalencias («quorva » es Quorva) no van escritas dentro
del modelo: son un dataset más, que escribe una persona, con dos relaciones (del texto a la
equivalencia y de ahí a la cadena).

Una medida se escribe con el lenguaje de fórmulas de F3 tarea 23, que todavía no existe. Por eso en
la versión 1 del documento una medida es una agregación de la lista del ADR 0151 sobre una columna;
la fórmula entra en la versión 2, con su conversión probada.

### 2. La pregunta y la respuesta

La misma forma para la pantalla, la API y las herramientas de un agente:

```json
{
  "model": "…",
  "measures": ["venta", "presupuesto"],
  "by": [{ "dimension": "cadena" }, { "dimension": "fecha", "level": "month" }],
  "filters": [{ "field": "region", "op": "in", "values": ["…"] }],
  "relations": [],
  "currency": null,
  "compare": null,
  "sort": [],
  "limit": null
}
```

Filtros, orden, límite y agregaciones usan los mismos nombres y reglas que la forma de un widget
(ADR 0151 y 0160). `compare` nombra una regla de comparación que ya existe (ADR 0162).

La respuesta trae columnas (tipo, moneda, unidad), filas y **avisos** con código estable:
`photo_date` (de qué día es la foto), `photo_missing` (llaves sin foto ese día), `unmatched_rows`
(cuánto quedó «sin dato»), `rate_fallback`, `rate_missing` (cuántas filas y cuánto, por moneda de
origen), `currency_missing` (filas sin moneda), `measure_not_available` (y por qué), `restricted`,
`truncated`, `source_freshness`. Los avisos se calculan **después** de los permisos: ninguno nombra
llaves ni montos que la persona no puede ver.

Errores, también con código: `unknown_name`, `ambiguous_path` (nombra los caminos),
`many_to_many`, `relation_key_not_unique`, `grain_not_available`, `not_additive_over_time`,
`date_type_mismatch`, `mixed_units`, `needs_saved_copy`, `access_policy_not_applicable`.

### 3. Reglas del compilador

1. **Cada tabla de hechos se agrega sola**, con sus filtros y permisos, y después se juntan los
   resultados por las columnas del corte. Nunca se unen dos tablas de hechos fila a fila.
2. **Lo que no encuentra pareja** va a un grupo nulo («sin dato»). El total con corte es el total.
3. **Relaciones.** Si entre dos tablas hay un solo camino, vale, con marca o sin ella. Si hay
   varios, vale el de por defecto; otro se pide por nombre. Si ninguno es por defecto, se rechaza
   nombrándolos. Muchos a muchos se rechaza.
4. **Sin repetidos.** La llave de destino de una relación es única y las vigencias no se pisan.
   Tampoco se repite (fecha, moneda) en `rates`, la fecha en el calendario ni (llave, fecha) en una
   foto. Se comprueba al publicar, en cada refresco y en cada ejecución (dentro de la misma
   sentencia o de la misma foto de la base, no en una consulta previa); si no se cumple, lo que
   depende de eso no se entrega. Una sola fila de producto repetida en el ensayo infló la venta
   total en 180.381,74.
5. **Detalle y filtros.** Una tabla no se corta más fino que su fecha, ni por un período que no
   contenga períodos enteros suyos (una semanal no se corta por mes), ni por una dimensión a la que
   no llega. Con los filtros pasa lo mismo: si uno no la alcanza (por región, y no tiene región; o
   de fechas que parten su mes), su medida sale vacía, no entera. En los dos casos va con su aviso;
   si era la única medida, es error. Nada se reparte.
6. **Lo que no se suma** (distintos, razones, porcentajes) se calcula desde el detalle en cada
   corte, en el total y en la fila del resto, nunca sumando filas ya agregadas. El resultado del
   modelo no se vuelve a agrupar.
7. **Fotos por fecha.** La fecha de la foto es, para todos, la última del período en que la tabla
   tiene alguna fila; los filtros y permisos se aplican después de elegirla. Siempre se calcula primero
   cada fecha: `last` toma esa, `first` la primera del período que tiene filas y `average` promedia
   las fechas que tienen filas. Con `gaps: carry` (saldos que se anotan solo cuando cambian) vale,
   por llave, la última conocida hasta el fin del período, aunque sea anterior al rango pedido.
   Sobre una foto no hay acumulado ni participación a lo largo del tiempo, porque sumarían días
   (`not_additive_over_time`).
8. **Fechas.** Una columna de fecha es `local` (un día, o fecha y hora sin zona: se usa tal cual,
   ADR 0160) o `instant` (se convierte con la zona del modelo). Lo declara una persona, porque el
   tipo del dataset puede ser el mismo para los dos; si los valores no calzan (traen zona o no la
   traen), lo que usa esa fecha no se entrega (`date_type_mismatch`). «Hoy», «este mes» y las
   comparaciones usan la zona del modelo. Una vigencia incluye sus dos extremos. Una zona distinta
   por fila queda fuera de la versión 1.
9. **Monedas y unidades.** La moneda de una columna es fija, sale de otra columna (con un respaldo
   que declara el usuario, por ejemplo la de la sucursal) o es la del espacio. No se suman monedas
   distintas: sin moneda elegida las cifras salen separadas, con totales, participaciones y orden
   por moneda; las filas sin moneda no se suman ni entre sí (`currency_missing`), y una fórmula no
   junta monedas distintas. Con moneda elegida se convierte fila por fila con la tasa de su fecha o
   la anterior dentro del plazo del modelo. Lo que ya está en esa moneda no necesita tasa; lo que
   está en otra que no es la base necesita la suya y la de la pedida. Lo que no tenga tasa queda
   fuera del total **y se informa**. Unidades distintas no se suman; no hay conversión de unidades.
10. **Textos.** En uniones, grupos, distintos y llaves únicas un texto es igual letra por letra,
    como en los permisos, por los dos caminos del punto 5.
11. **Orden y cortes.** Se aplican donde se agrupa. Si algo se cortó, va el aviso `truncated`, y no
    hay totales ni N primeros calculados sobre un resultado cortado.

### 4. Permisos

Se apoya en el ADR 0032; no crea permisos por fila nuevos.

1. Las políticas de fila de cada dataset valen dentro del modelo **y siguen las relaciones**: la
   política sobre tiendas limita también las ventas de esas tiendas, se corte o no por tienda.
2. **Cerrado por defecto.** Para cada atributo que usa alguna política del modelo, toda tabla de la
   pregunta que entrega cifras o valores (también contar clientes o tiendas desde su propia tabla)
   tiene que quedar limitada, por su propia política o por una tabla a la que llega. Si no puede,
   su medida no se entrega a quien no tiene el comodín de ese atributo, salvo que esté en
   `openTables`.
3. La política viaja por la relación que vale por defecto. Si la pregunta usa otra hacia una tabla
   con política, se exigen **las dos a la vez**: elegir otra relación nunca muestra más. Para los
   permisos cuentan todas las relaciones, con o sin marca: sin una por defecto, se exigen todas.
   Así no se pierde una política ni `openTables` abre una tabla que sí tiene camino.
4. Una fila sin pareja no pasa un filtro de permiso.
5. **`openTables`** la declara quien administra el acceso (`data_access.manage`) y queda en la
   auditoría. Nunca quita una política que la tabla tiene o a la que llega: solo cubre el caso sin
   camino. Una fórmula que mezcla una tabla limitada con una abierta lo dice en `restricted`.
6. Una columna oculta no sirve de medida, corte ni filtro. Una sensible, solo con el permiso. Las
   columnas de una relación toman, al cortar o filtrar, la clase más estricta de sus dos puntas
   (usarlas solo para unir sigue permitido).
7. **Quién puede preguntar** (**propuesta**, igual que hoy): quien tiene `query.edit` en cada
   dataset que participa, o quien lee una página publicada que hace esa pregunta, lo que no le abre
   el resto del modelo. Explorar libre es F3 tarea 33.
8. El camino del modelo cumple el ADR 0032 entero: sin una decisión por dataset no corre, queda en
   el historial y, si hay política, el mensaje de la fuente no sale ni se guarda.
9. La llave de caché lleva la versión del modelo, la pregunta, lo que se toma del espacio (zona,
   moneda, idioma), lo que pide el ADR 0041 de cada dataset que participa (conexión y su estado,
   versión o copia, límites y generaciones) y el `accessKey` de **todos los datasets del modelo**,
   participen o no: la regla 2 niega según las políticas de todo el modelo.
10. Publicar un modelo que toca datasets con política pide acceso completo a sus conexiones, igual
    que publicar un dataset. **Correr o previsualizar un borrador** de ese modelo, y pedir
    sugerencias que miran filas, también: una relación falsa mostraría filas ajenas.
11. Un dataset sin política sigue abierto fuera del modelo (límite que ya tiene el ADR 0032). El
    editor lo avisa.

### 5. Dónde se calcula

**Siempre agrupando donde están los datos. Nunca se traen filas sueltas a la app para agruparlas.**

| Caso                                                          | Dónde                                                                                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Todas las tablas de la pregunta son de una misma conexión SQL | En la fuente: una sola sentencia en su dialecto, con la consulta de cada dataset como subconsulta. Sin copia y sin tope de filas de entrada |
| Cruza conexiones, o alguna es archivo o API                   | En el almacén de Mixto Lab, sobre copias guardadas (F4 tareas 3 y 4). Sin copia: `needs_saved_copy`                                         |

- Es **el mismo camino** que el agrupado de widgets sobre tablas grandes (ADR 0226, en
  construcción en tarea aparte). Ese trabajo propone que el conector declare
  `SqlDialect.grouping = { exactText }` (cómo comparar un texto letra por letra); un dialecto que
  no lo declara no agrupa en la fuente. Cambia el contrato del conector (ADR 0022) y el equipo todavía
  no lo aprueba. El emisor recibe la consulta de origen como parámetro, sin suponer una sola
  tabla; las uniones y la suma por tabla de hechos son del modelo.
- Forma probada en Postgres: `select … from (\n<consulta sin el ; final>\n) as datos group by …`,
  con parámetros ligados. El salto antes del paréntesis evita que un comentario `--` final se lo
  trague. No todo dialecto admite `order by` o `with` dentro de una subconsulta (**supuesto**, no
  probado): donde no, se usa la copia.
- Con política de fila, el filtro va dentro de la sentencia. La comparación tiene que ser la del
  ADR 0032 (texto exacto, número por valor, nulo no pasa). Una intercalación que ignore
  mayúsculas abriría de más: hasta que un dialecto pase la prueba de comparación exacta, sus
  datasets con política se calculan sobre la copia, o se niegan.
- La copia se escribe por tandas. Tiene un tope configurable (hoy `MATERIALIZATION_MAX_ROWS`,
  5 millones de fábrica para archivos); pasarlo hace fallar el refresco, nunca deja media copia.
- El almacén es Postgres hoy. Otro motor detrás del mismo contrato es la tarea 60 (**propuesta**):
  tiene que pasar la misma batería.

- Una copia vale solo si salió de la versión publicada vigente del dataset y del estado actual de
  su conexión; si no, `needs_saved_copy`. En el almacén nunca va como subconsulta el texto de un
  dataset, y el rol solo lee copias de su espacio.
- Agrupar por semana o mes en la fuente pide además que el dialecto sepa cortar fechas por período
  y zona. Mientras no lo declare, esa pregunta usa la copia.
- El emisor de SQL es uno solo (F3 tarea 23 y ADR 0226): es lo que la tarea 2 del plan llama
  traducir a la definición de consulta de F3. Una tabla de resumen (F5a tarea 7) solo se usa si da
  lo mismo con los permisos puestos.

La comparación de resultados entre los dos caminos es parte de la batería del compilador.

## Cómo se prueba al construir

- Cada fila de "Reglas de cálculo del modelo" (F5a), con dos configuraciones distintas.
- Preguntas al azar contra un cálculo hecho aparte, con y sin permisos, por los dos caminos.
- El banco tiene que caer al estropear a propósito cada regla.
- Fugas: dos personas, políticas en una dimensión, tablas sin camino, relaciones alternativas, una
  política nueva sobre una tabla que la pregunta no usa (con caché) y un borrador con una relación
  falsa.

## Qué se midió (26-dic-2026, ensayo desechable)

Datos inventados del generador, Postgres 16 local, 4 núcleos. El ensayo es un
compilador de juguete en Python; el cálculo aparte usa pandas sobre los CSV. Los escribió la
misma sesión, así que no reemplaza la batería del compilador de verdad.

| Prueba                                                                                           | Resultado                                                                                                                                 |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 300 preguntas al azar (venta, unidades, boletas, clientes, presupuesto, stock), 104 con permiso  | 20.167 cifras, 0 diferencias                                                                                                              |
| Sumar las fotos entre días / descartar filas sin pareja / ignorar el permiso donde no hay camino | 95, 225 y 15 de 300 preguntas fallan                                                                                                      |
| Dos caminos de venta a marca                                                                     | Rechazado, nombrando ambos                                                                                                                |
| Venta vista por alguien de una sola región                                                       | 1.596.754,87 de 22.278.692,49. El presupuesto (sin región) se niega: eran 14.920.007,97                                                   |
| Foto de abril 2025: misma fecha / última de cada tienda / sumar días                             | 573 / 638 / 18.559 (la segunda arrastra una tienda cerrada)                                                                               |
| Foto de junio 2024, mismas tres                                                                  | 498 / 573 / 18.550 (una tienda dejó de informar el día 22)                                                                                |
| Pedidos del exterior sin tasa el día exacto                                                      | 6.791 de 22.936. Solo tasa exacta suma 6.915.626,64; con la anterior, 9.942.059,24 (30 % más). 79 pedidos no tienen moneda ni de respaldo |
| Sumar sin convertir                                                                              | 543.191.688,11 (cifra sin sentido)                                                                                                        |
| Pedidos del exterior: día local contra día UTC                                                   | 5.261 cambian de día y 184 de mes                                                                                                         |
| Tiendas propias: zona del modelo contra fecha del negocio                                        | Coinciden las 65.568                                                                                                                      |
| Presupuesto unido por el texto del nombre (escrito distinto)                                     | 100 % queda «sin dato»; con una tabla de equivalencias escrita a mano, calza                                                              |
| Venta agrupada sobre 117.791 filas, por el conector de verdad                                    | Hoy: se cortan en 100.000 y la forma falla (`truncated_input`). Agrupando en la fuente: 5 filas, iguales al cálculo aparte                |
| Lo mismo con 4,1 millones                                                                        | 7,9 s con `order by` del autor y conteo de distintos; 0,4 s una suma sin ellos                                                            |
| Preguntas del modelo sobre copias, 4,1 millones de líneas                                        | Entre 0,2 y 2,1 s, sin tablas de resumen                                                                                                  |

## Supuestos y lo no probado

- Solo se probó Postgres. Los demás dialectos, no.
- No se midió traer los datos de una fuente a la copia por un conector, ni memoria ni
  concurrencia, ni el tamaño `completo`.
- Las fórmulas son las de F3 tarea 23, que todavía no existe (entran en la versión 2 del
  documento); el ensayo usó sumas y conteos.
- La relación con vigencia se probó solo con la cadena de una tienda.
- Las reglas que sumó la revisión en frío no se probaron en el ensayo.

## Fuera de la versión 1

Muchos a muchos, zona distinta por fila, conversión de unidades, modelos que leen de otros
modelos, relaciones que se aplican solas.

## Contratos que toca

ADR 0005 (documentos), 0022 (conector: capacidad de agrupar en la fuente), 0032 (acceso: se suma
la herencia por relaciones y el filtro dentro de la sentencia), 0033 y 0064 (almacén: las
consultas del modelo leen copias de varias conexiones con un rol propio que solo corre SQL armado
por Mixto Lab, nunca texto de una persona), 0041 (caché), 0151 y 0160 (forma), 0162 (comparación)
y el ADR de moneda y
unidad por columna, que todavía no está en main.
