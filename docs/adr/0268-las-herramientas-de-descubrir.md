# 0268. Las herramientas de descubrir

Fecha: 27-dic-2026. Estado: vigente. Tarea 5 de F2b. Toca rutas sensibles
(`server/agent-door/`, `server/agent-tools/`, `app/api/mcp/`). No suma migraciones ni dependencias y
no cambia el contrato de herramienta. Lo marcado como propuesta no lo pedía el plan.

## Contexto

El plan pide que un agente pueda ver qué conexiones, datasets, widgets, páginas y temas existen,
sin traer datos, y sin ver más que la persona en la app.

## Decisión

**1. Diez herramientas, todas `read_structure`.** Cada una pide el permiso que la app pide para ver
lo mismo, así que quien solo mira recibe cuatro y quien edita, las diez.

| Herramienta          | Qué devuelve                                                    | Pide         |
| -------------------- | --------------------------------------------------------------- | ------------ |
| `describe_workspace` | Nombre, idioma, formato regional, zona, moneda y semana         | `page.view`  |
| `get_theme`          | Los tokens del tema activo                                      | `page.view`  |
| `list_pages`         | Las páginas; sin `page.edit`, solo las publicadas               | `page.view`  |
| `get_page`           | El documento publicado o el último guardado (este, `page.edit`) | `page.view`  |
| `list_connections`   | Nombre y tipo de cada conexión, nada de su configuración        | `query.edit` |
| `list_datasets`      | Los datasets y si están publicados                              | `query.edit` |
| `get_dataset`        | Columnas y parámetros de la versión publicada, sin la consulta  | `query.edit` |
| `list_widget_types`  | Los tipos instalados y para qué sirven                          | `page.edit`  |
| `get_widget_type`    | Ranuras, opciones, tamaños, eventos y un ejemplo                | `page.edit`  |
| `get_page_schema`    | El esquema del documento de página y uno vacío                  | `page.edit`  |

Todas pasan además por `agent.use` (ADR 0258) y sirven con el ámbito más chico.

**2. Son una capa delgada.** Llaman a los servicios que ya usan las pantallas
(`listConnectionChoices`, `findDatasets`, `getVersion`, `findPages`, `getPageVersion`), que vuelven a
comprobar el permiso. Lo que esos servicios no filtran (espacio, tema y tipos de widget) lo cubre el
permiso de la herramienta.

**3. La búsqueda de las listas mira nombres, no la consulta.** La búsqueda del servicio de datasets
mira también el texto de la consulta. Por la puerta, eso dejaría adivinar los valores que la consulta
nombra probando textos. Los servicios suman `findDatasets` y `findPages`, que miran solo nombre,
descripción y carpeta, sin distinguir mayúsculas ni tildes.

El tope se aplica después de buscar. Las listas de la app cortan en 1.000 datasets y 500 páginas; si
la herramienta filtrara lo ya cortado, lo que queda fuera no se podría encontrar y el agente lo daría
por inexistente. Así la búsqueda llega a todo y el total que dice la respuesta es el de verdad.

**4. Los ejemplos salen de lo que cada tipo declara.** `get_widget_type` arma la página de ejemplo
con la misma función que usa la galería del editor, sobre un dataset de mentira con columnas
`your_<tipo>_column`. Ningún widget está nombrado: uno nuevo trae su ejemplo solo. Una prueba
comprueba que el de cada widget instalado pasa la validación de página.

**5. La puerta presta dos cosas más a las herramientas:** el registro de widgets y el de conectores
(`AgentToolServices`).

**Propuestas** (números que el plan no pedía): 200 elementos por lista, 120 llamadas por minuto y
por herramienta, y respuestas de hasta 200 KB (600 KB un dataset o un widget; el máximo del contrato,
una página). La tarea 12 hace ajustes los topes de la puerta; estos van con ellos.

## Lo que se supone

- Buscar lee el nombre, la descripción y la carpeta de todos los datasets o páginas del espacio. Con
  miles es poco; si un espacio llega a cientos de miles, la búsqueda sin tildes tiene que pasar a la
  base.
- Los nombres y las etiquetas que devuelven los escribió una persona: viajan dentro de `data`, que el
  agente trata como contenido (ADR 0258).

## Lo que quedó fuera

- **Los modelos de datos.** El plan deja el modelo semántico para F5a y en F2b el agente trabaja con
  datasets. Una página que pregunta a un modelo se lee, pero el agente no puede listar sus métricas.
- La guía de diseño y las instrucciones propias del espacio (tarea 11).
- Una lista de temas: la app hoy usa solo el activo.
- Filas, perfiles y columnas sensibles (tarea 6). Cerrar antes otro pendiente.
