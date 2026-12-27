# 0176. La fecha que filtra el rango la dice el dataset

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo (grave de la fase, de la revisión
propia de la tarea 7). Lo marcado como propuesta no lo pedía el issue.

## Contexto

La comparación de período (ADR 0162) desplaza la dimensión de fecha de la forma como si fuera la
fecha que filtra el rango. Nada lo probaba: si el rango filtra la fecha de compra y la forma agrupa
por la fecha de alta de quien compra, y las altas caen dentro de cada rango, la comparación
emparejaba el alta del 2 de marzo con el alta del 2 de febrero y mostraba una variación falsa, sin
aviso. Con la definición v2 no se podía negar: ni el parámetro `date_range`, ni la variable de la
página, ni el texto de la consulta dicen qué columna filtra el rango (ADR 0162, «El primer
abierto»).

## Decisión

**1. `dataset-definition` pasa a la versión 3.** El parámetro `date_range` suma
`column: string | null`: el nombre de la columna del resultado que trae la fecha que el rango
filtra, o el tramo que sale de ella (la semana, el mes). Va en el dataset, no en la página: lo sabe
quien escribe la consulta y lo heredan todas las páginas. Los demás tipos de parámetro y las
columnas no cambian.

**2. La conversión de la 2 a la 3 pone `column: null` en cada rango.** No adivina por el tipo ni
por el nombre: adivinar es justo lo que este cambio viene a no hacer. La 1 pasa por la 2 y llega a
la 3. Las copias congeladas (`packages/core/schemas/dataset-definition.v3.json`) y los pares de
ejemplos (`packages/core/fixtures/dataset-definition/v3-*.json`) los exige la regla de versiones
(ADR 0005); hay uno nuevo con la columna elegida (`v3-range-column.json`).

**3. Qué compara la comparación de período** (`assertRangeColumn` en
`packages/query/src/compare.ts`):

| La forma                                  | `column: null`             | `column: "x"`                               |
| ----------------------------------------- | -------------------------- | ------------------------------------------- |
| Sin dimensión de fecha (un total, grupos) | Compara                    | Compara                                     |
| Con una dimensión de fecha `x`            | `date_dimension_unproven`  | Compara (y sigue la revisión de las fechas) |
| Con una dimensión de fecha `y`            | `date_dimension_unproven`  | `date_dimension_not_range`                  |
| Con dos dimensiones de fecha              | `date_dimension_ambiguous` | `date_dimension_ambiguous` (como antes)     |

Las dos razones nuevas van con la ruta de `compare`, como las demás del ADR 0162:
`date_dimension_unproven` con `{ name }`; `date_dimension_not_range` con `{ name, column }`. Un
total sí se compara con `null`: la guarda de `range_param_not_applied` ya prueba que el rango llega
a la fuente, y un total no desplaza ninguna fecha. La comparación contra otra medida del mismo
resultado no desplaza nada y no mira la columna. La revisión de que las fechas caen en el rango
(`assertDatesOfRange`) se queda: prueba que la consulta filtra de verdad por esa columna.

**4. El motor lee el parámetro sin la columna** (propuesta). `queryParameterSchema` (tipo
`QueryParameter`) es el parámetro de las versiones 1 y 2, el que el motor necesita para resolver
valores y compilar. `datasetParameterSchema` (tipo `DatasetParameter`) es el de la definición v3.
`queryParameterOf` quita la columna, y `runQuery` la quita al resolver un dataset. Así no cambian
las formas guardadas que llevan parámetros (la consulta larga, `query_job`, sigue en su versión 4) ni
el cuerpo de una consulta suelta, y no hacía falta otra conversión. `checkQueryParameters` es la
revisión de parámetros que corre el motor; `checkDatasetDefinition` la llama y suma la columna.

**5. Guardar una versión revisa la columna** (`checkDatasetDefinition`): tiene que estar una sola
vez entre las columnas medidas y ser `date` o `datetime`. Si no, `range_column_missing`,
`range_column_ambiguous` o `range_column_not_date` en `parameters[i].column`. Sin resultado medido
también es `range_column_missing` (propuesta): no hay de dónde elegirla. El borrador se guarda igual
con el problema a la vista, como los demás de la definición.

**6. La pantalla del dataset deja elegirla.** En la pestaña de parámetros, cada rango tiene «Columna
con la fecha que filtra el rango», con las fechas del último resultado medido y «Sin elegir». Si la
elegida ya no está en el resultado, sigue en la lista y su problema sale junto al parámetro. La
comparación entre versiones nombra el cambio («la columna de la fecha»). Textos en es y en.

## Lo que se supone

- **El nombre de la columna de la forma es el de la columna del resultado.** Hoy la forma no
  renombra columnas de agrupación ni saca fechas de un cálculo (todos los calculados son números).
  Si un día la forma agrupa por un tramo calculado (`mes de fecha_compra`), esa columna tendrá otro
  nombre y la comparación la negará con `date_dimension_not_range`: niega de más, nunca empareja
  mal.
- **Quien elige la columna dice la verdad.** Si elige `fecha_alta` para un rango que filtra la
  compra, la comparación por alta pasa esta guarda. La revisión de fechas en el rango la sigue
  mirando, con el mismo límite que tenía (ADR 0162, «Supuestos»). Lo que se cierra es el caso en que
  nadie lo dijo.
- **Una versión publicada cuya consulta cambia de columnas** conserva la columna que nombraba. Si la
  columna se va del resultado, ninguna dimensión de fecha calza y la serie se niega; los totales se
  siguen comparando. No se pierden ni se cambian datos.

## Lo que no se eligió

- **`compare.dateField` en el documento de página v2.** Deja la respuesta a cada página y la repite
  en cada una; quien arma la página no sabe por qué columna filtra la consulta.
- **Llenar la columna en la conversión cuando el resultado trae una sola fecha.** Es la suposición
  que el issue cierra: con una sola fecha que no es la del rango (el alta, con la compra fuera del
  resultado), daría el número falso de antes.
- **Subir la consulta larga a una versión 5** para guardar la columna. El motor no la usa; guardarla
  pedía otra conversión sin ganancia.

## Para las tareas que siguen

- **El formato `duration` por columna (ADR 0164)** va en la versión 4 de `dataset-definition`, con su
  conversión desde la 3. No se agrega a la 3.
- **Tareas 9, 12 a 15 y 21.** `date_dimension_unproven` y `date_dimension_not_range` todavía no
  tienen texto que vea quien mira una página, como las demás razones del ADR 0162. El de
  `date_dimension_unproven` tiene que decir dónde se arregla: en el dataset, eligiendo la columna.
- **Un total contra un calendario con parejas salteadas** (hoy `calendar_not_contiguous`, ADR 0162)
  podría filtrar las filas de origen por la columna del rango aunque la forma no agrupe por ella:
  ahora se sabe cuál es.
- **Dos dimensiones de fecha** (hoy `date_dimension_ambiguous`) se podrían comparar desplazando solo
  la del rango y emparejando la otra por igualdad. No se hizo: no lo pedía el issue.
- **Tarea 26 (contexto para agentes).** La columna del rango es parte de lo que un agente necesita
  para proponer una comparación.

## Cambios de la revisión

Revisión propia (26-nov-2026). Sin graves: no cambia el código.

- **Lo que se comprobó.** La conversión de la 2 a la 3 con todos los tipos de parámetro, con y sin
  rango y con dos rangos: todo abre, se vuelve a guardar igual y solo suma `column: null`. La
  comparación con la columna en `null`, con otro nombre, con otras mayúsculas, sin forma (la fecha
  en una ranura), con un grupo de texto al lado, con el máximo de una fecha como medida y con la
  fecha marcada como medida en el dataset: ninguna serie se empareja por una fecha que no sea la
  columna dicha. Un nombre en otras mayúsculas es otra columna: la forma busca el nombre exacto. Los
  totales se siguen comparando. Si se quita `assertRangeColumn`, 2 de 58 pruebas de
  `compare.test.ts` dan rojo, como dice el PR.
- **En la app**, con `verificar-mixto`: la columna se elige en es y en, en escritorio y teléfono;
  sin medir solo ofrece «Sin elegir»; una columna que la consulta deja de traer sale como problema
  y no deja guardar la versión mientras el resultado medido esté en pantalla.
- **Queda abierto (menor).** Las columnas medidas viven en la pantalla hasta que se guarda el
  borrador. Si se ejecuta la consulta nueva y se sale sin guardar, el borrador queda con la consulta
  nueva y las columnas de antes; al volver, guardar la versión pasa la revisión de la columna contra
  esas columnas viejas y la versión nombra una columna que su consulta ya no trae. La comparación
  niega la serie (`date_dimension_not_range`): niega de más, nunca empareja mal. La causa es que las
  columnas medidas no dicen de qué texto salieron; no es de este arreglo.
- **Los plazos de 5 s que vio el constructor no son de este cambio.** Ni `compare-dates.ts`,
  `dates.ts` ni `packages/platform` cambian en este PR. Solas, «toda pareja cae dentro del rango»
  tarda 340 ms y «el que calcula con `keep` en falso» 45 ms, con la máquina cargada.
