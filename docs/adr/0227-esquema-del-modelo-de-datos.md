# 0227. El esquema del modelo de datos en código

Fecha: 2026-12-26. Estado: construido, sin revisar. F5a tarea 1. Pone en código los puntos 1 y 2 del
[ADR 0225](0225-contrato-del-modelo-de-datos.md), que el equipo aprobó. Aquí va solo lo que ese ADR deja
abierto y cómo quedó resuelto; no cambia ninguna de sus decisiones. Lo marcado como **propuesta** no
estaba pedido.

## Qué hay

| Archivo de `packages/core/src` | Qué hace                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------- |
| `data-model.ts`                | El documento `data-model` versión 1 y sus dos revisiones, y `dataModelPaths`                    |
| `data-model-question.ts`       | La pregunta y su revisión contra el modelo; los tipos de la respuesta, sus avisos y sus errores |

- `validateDataModel(raw)` mira el documento solo. Lo llama quien guarda.
- `checkDataModelDatasets(modelo, datasets)` lo mira contra los datasets que nombra: columnas, tipos y
  parámetros. Se corre al guardar **y antes de calcular**, porque un dataset cambia sin que cambie el
  modelo. La ruta de cada problema dice qué pieza no se puede entregar.
- `validateDataModelQuestion(raw, modelo)` lee una pregunta y revisa que todo lo que nombra exista.

Los problemas salen con ruta y razón, como en una página (ADR 0151). No hay tablas en la base, rutas
ni pantallas: son de las tareas 2, 3 y 5.

## Decisiones

1. **Las piezas van en mapas por nombre.** Dos no pueden llamarse igual y la ruta de un problema las
   nombra (`/relations/venta_sucursal/cardinality`). Medidas, dimensiones y la fecha común comparten
   nombres, porque se ordena por cualquiera; relaciones y otras fechas también, porque se piden en el
   mismo lugar.
2. **La fecha común es `time.dimension`.** Cortar por ella usa el `date` de cada tabla, y así la venta y
   una meta mensual caen en el mismo mes. Una columna de fecha cualquiera (la apertura de una
   sucursal) es una dimensión con `date`, y también acepta niveles.
3. **Zona, comienzo de la semana y del año son obligatorios en `time`,** y no se toman del espacio al
   preguntar: cambiar el espacio movería cifras de un modelo publicado. El editor los propone. La
   moneda sí puede ser la del espacio, porque el ADR 0225 lo dice.
4. **Qué camino vale.** `dataModelPaths` escribe la regla 3 del ADR 0225. Con un solo camino entre dos
   tablas, ese. Con varios, el que va entero por relaciones marcadas; un tramo que está en todos los
   caminos no necesita marca. Si no queda uno, `ambiguous`, con dos caminos para nombrarlos. No
   enumera caminos: en un modelo con 99 pasos de tres relaciones cada uno no terminaría.
5. **La duda se rechaza al guardar solo donde la pregunta no puede resolverla:** la columna de otra tabla
   que usa una medida, o la moneda de la sucursal. En una dimensión se resuelve al preguntar, con
   `relations`, así que el modelo se guarda.
6. **Una suma solo usa columnas de su propia tabla.** Sumar una de otra tabla (el flete del encabezado
   desde las líneas) la repetiría por cada fila. `count_distinct`, `min` y `max` no cambian si un valor
   se repite, y sí pueden usar otra tabla (`columnTable`).
7. **La moneda de una fila** sale de una lista de hasta tres columnas, en orden, y un respaldo fijo
   opcional: la de la fila y, si falta, la de su sucursal. Sin nada, la fila queda sin moneda y se avisa.
8. **No se une por un número aproximado (`float`) ni un texto con un número.** Dos cuentas de lo mismo
   difieren en el último dígito y la fila quedaría «sin dato». Entero con decimal sí.
9. **«Cambia de tipo» significa que el tipo nuevo ya no sirve para ese uso.** De entero a decimal una
   suma sigue saliendo; a texto, no.
10. **Una columna de la respuesta tiene una sola moneda.** Sin moneda elegida, una medida con tres
    monedas llega en tres columnas del mismo nombre. Nadie puede sumarlas sin querer.
11. **Toda columna de fecha dice cómo se lee,** también las de una vigencia (`validity.kind`, para sus
    dos extremos) y la de las tasas (`rates.dateKind`). La misma columna no puede ser `local` en un
    lugar e `instant` en otro, y no se une una de cada una: no calzaría casi ninguna fila. Una
    columna `datetime` que se usa como fecha sin que nadie lo diga se rechaza (`date_kind_required`)
    en una dimensión, un mínimo o un máximo, un nivel del calendario, o en una relación cuyo otro
    lado sí lo dice.
12. **La zona va por su nombre, nunca como desfase.** `+05:30` no sabe de cambios de hora, y Postgres
    le lee el signo al revés: las filas caerían en otro día.
13. **A una foto se llega con su fecha, desde cualquier lado.** Una relación `one_to_one` se recorre en
    los dos sentidos, así que pide la fecha de la foto también cuando la foto es el origen.
14. **Los filtros llevan `value`,** como en la forma de un widget. El ejemplo del ADR 0225 escribe
    `values`, pero su texto manda usar los nombres del widget. `compare` también es el del widget, que
    incluye nombrar una regla del espacio.

**Propuestas.** Un calendario puede traer niveles propios (una temporada), y una tabla puede tener ese
detalle. El aviso `currency_not_declared`: la columna es un monto y la medida no dice su moneda.
Etiqueta y descripción en cada pieza, que después lee el agente. Los topes (100 tablas, 300
relaciones, 1.000 dimensiones, 1.000 medidas).

## La fórmula

Queda fuera de la versión 1 (F3 tarea 23). `value.kind` hoy solo vale `aggregate`; la versión 2 suma
`formula` con una conversión que no toca nada de lo guardado. Una prueba lo hace con una versión 2
inventada: abre un documento de hoy sin cambiar ninguna medida.

## Supuestos, y qué pasa si fallan

- **Que un `instant` traiga su zona** no se ve en el tipo de la columna, que es `datetime` en los dos
  casos. Lo mira el compilador con los valores (`date_type_mismatch`): no se entrega.
- **La zona horaria** se revisa contra las que conoce el equipo que guarda. Si otro no la conoce,
  leerla falla con `invalid_timezone`; no usa otra.

## Para las tareas que siguen

- **Tarea 2 (compilador).** Usa `dataModelPaths` para el camino por defecto; el que pide `relations` lo
  arma el compilador. Los permisos cuentan todas las relaciones, con o sin marca (ADR 0225, punto 4),
  así que ahí `dataModelPaths` **no alcanza**. También cuentan el enlace con el calendario, que va por
  la fecha y no por una relación, y la búsqueda de tasas. Corre `checkDataModelDatasets` antes de calcular.
  Comprueba con los datos lo que aquí no se ve: llaves únicas, vigencias que no se pisan, niveles de
  calendario que se contienen. Le queda por decidir: con qué fecha se toma la tasa cuando la pregunta
  pide otra fecha (`relations`), y cómo distingue la respuesta la cifra del período comparado y su
  variación, que hoy no tienen lugar en `DataModelAnswerColumn`. Un `min` o `max` sobre sí/no es
  válido, y Postgres no tiene `max(boolean)`.
- **Tarea 3 (métricas) y 5 (editor).** Un modelo publicado es inmutable y se guarda con
  `serializeDataModel`. Que un dataset use variables de la persona se mira en el texto de su consulta.
  Cambiar `openTables` pide `data_access.manage` y queda en la auditoría. Una tabla abierta se nombra
  por su nombre en el modelo: cambiarle el `datasetId`, o quitarle el único camino que la limitaba,
  deja la excepción puesta sobre otra cosa y tiene que pedir el mismo permiso.
- **Versión 2 (fórmulas).** Una fórmula puede juntar dos tablas de hechos (ADR 0228), así que su medida no
  lleva `table`. La prueba de la versión 2 inventada ya va así.
- **Moneda y unidad por columna (ADR 0223).** Cuando esté en main, avisar si la de la medida no calza con
  la de su columna.
- **Tarea 6 (widgets).** La pregunta tiene valores por defecto, así que no puede ir tal cual dentro del
  documento de página (ADR 0005): ahí se guarda ya leída.
- **Una tabla de hechos sin fecha propia** (líneas cuya fecha está en el encabezado) no se corta por la
  fecha común: su dataset tiene que traerla. Una foto no admite `otherDates`.
