# Modelos de datos

Un modelo reúne datasets publicados como tablas, cómo se unen, por qué se cortan y las métricas que
todos calculan igual. Se arma sin escribir código; la fórmula es opcional.

## Qué incluye

- `lista`: los modelos del espacio y el botón para crear uno.
- `datos`: agregar un dataset publicado como tabla y decir su fecha y la columna que identifica cada
  fila.
- `uniones`: las sugeridas (no se agregan solas) y las escritas a mano.
- `cortes`: por qué columnas se separa una métrica.
- `metricas`: resumir una columna o escribir una fórmula, y cómo se muestra. La fórmula se escribe en
  el editor de fórmulas: sugiere métricas, columnas y funciones, explica la función en que va el
  cursor y marca el problema donde está.
- `calendario`: zona horaria, primer día de la semana y mes en que parte el año.
- `publicar`: guardar borrador, publicar, y volver a una versión desde «Versiones».

## Cómo se llega

- Menú lateral, `@nav.models`: `pantalla:/w/[slug]/models`.
- Desde la lista, el nombre de un modelo, o al crearlo: `pantalla:/w/[slug]/models/[modelId]`.

## Cómo se maneja

Antes: un dataset publicado, como el «Pedidos del mes» de [datasets](datasets.md).

- **Crear, agregar datos, una métrica y publicar.** En una sola tanda:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/models + clic rol=button nombre=@models.create.title + llenar etiqueta=@models.create.name valor=Comercial + clic rol=button nombre=@models.create.create + ver rol=heading nombre=Comercial + elegir etiqueta=@models.data.dataset "opcion=Pedidos del mes" + clic rol=button nombre=@models.data.addButton + clic rol=tab nombre=@models.editor.tabMeasures + clic rol=button nombre=@models.measures.add + llenar etiqueta=@models.measures.label "valor=Monto pedido" + elegir etiqueta=@models.measures.column opcion=monto + clic rol=button nombre=@models.measures.save + clic rol=button nombre=@models.editor.publish + ver "texto=@models.editor.publishedNow{number=1}" + recargar + ver "texto=@models.editor.published{number=1}"`
- **Segunda vista.** `V base "select number from data_model_version"` da la versión 1.

## Trampas

- El botón «Publicar» queda apagado mientras el modelo no tenga ninguna métrica.
- Las listas de columnas muestran el título de la columna, o su nombre si no tiene.
- Para sumar o promediar solo se ofrecen columnas de número.
- El editor de fórmulas no es un campo de formulario: `llenar` no lo alcanza por su etiqueta. Se
  escribe con el teclado sobre `.cm-content` (lo hace `e2e/editor-de-formulas.spec.ts`).
- «Guardar métrica» se apaga mientras la fórmula no se entiende; un nombre que no existe se marca,
  pero el botón sigue encendido.
