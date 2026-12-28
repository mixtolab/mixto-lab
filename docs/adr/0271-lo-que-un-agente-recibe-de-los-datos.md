# 0271. Lo que un agente recibe de los datos

Fecha: 27-dic-2026. Estado: vigente. Tarea 6 de F2b. Toca rutas sensibles (`packages/db/src/schema.ts`,
`server/query-run.ts`, `server/data-access.ts`, `server/connections.ts`, `server/agent-door/`,
`server/agent-tools/`) y suma a la lista `server/agent-data.ts` y `packages/core/src/agent-output`.
Suma una migración. Lo marcado como propuesta no lo pedía el plan.

## Contexto

Lo que devuelve una herramienta viaja al proveedor del agente de la persona. El plan pide tres
herramientas (consultar un dataset, su perfil y los datos de un widget), un nivel de salida por
conexión y que las columnas sensibles no salgan. El contrato de herramienta (ADR 0258) ya fija hasta
200 filas por llamada, la procedencia y los topes.

## Decisión

**1. El nivel lo elige quien administra la conexión, en su pantalla.** Son tres: «Filas», «Solo
cifras resumidas» y «Ningún dato». Se guarda en `connection.agent_output`. Vacío quiere decir «lo que
diga la instalación», y sigue a `AGENT_DATA_OUTPUT_DEFAULT` si esa cambia. La instalación parte en
«Filas», como respondió el plan (pregunta 2). El cambio pide `connection.manage`, vale desde la llamada
siguiente y queda en la auditoría con su antes y su después.

**2. Lo aplica el motor, no cada herramienta.** `runQuery` con `origin: "agent"` mira el nivel en la
conexión que esa misma ejecución resolvió, antes de leer la caché y antes de llegar a la fuente. Quien
llama dice qué va a entregar (`agentAnswer`), y sin decirlo cuenta como filas. Una herramienta que se
olvide queda en lo más cerrado. Un juego de servicios sin nivel de instalación vale «Ningún dato».

**3. A un agente una columna sensible le llega siempre vacía**, también si la persona la ve en la app.
No hay permiso que lo cambie. Se decide donde se decide el acceso (`data-access.ts`, con
`reader: "agent"`), así que la huella de la caché ya es otra: lo que la persona dejó guardado no le
sirve a su agente. Agrupar u ordenar por ella ve vacíos, y filtrar por ella se rechaza
(`field_masked`). Vale igual para el modelo de datos.
Vale también al leer la copia guardada de un dataset (ADR 0269): la copia guarda las filas enteras y las
dos reglas se aplican al leerla, así que cambiar el nivel no pide volver a guardar. Las herramientas dicen
de cuándo es la copia y si está atrasada.
Una consulta suelta o un borrador no corren para un agente en una conexión con columnas protegidas: ahí
el motor no sabe cuál columna es cuál.

**4. Con «Solo cifras resumidas», quien administra elige qué cuenta como resumida.** Son dos opciones
más en la misma pantalla, que la revisión pidió no dejar fijas:

- **Filas mínimas detrás de cada cifra** (`connection.agent_min_rows`). Parte en 2. Con 1, sale también
  la cifra de una sola fila.
- **Menor y mayor de una columna** (`connection.agent_extremes`): ninguno, solo de números, fechas y
  horas, o de cualquier columna. Parte en el segundo. Va aparte porque el mínimo de filas no los
  protege: son el valor exacto de una fila aunque el grupo tenga miles.

`agent-data.ts`, por donde pasan las herramientas que resumen, cuenta cuántas filas hay detrás de cada
cifra. Un grupo con menos que el mínimo no se entrega, y se dice cuántos faltan; una cifra cuya columna
tiene menos valores que el mínimo va en nulo. Quien llama le dice al motor con qué regla armó la
respuesta, y si la conexión pide ahora una más estricta, la consulta no corre.

**Una respuesta no cambia con lo que no entregó.** El mínimo es parte de la forma que se pide
(`ShapeMinimum`), y se aplica apenas están las medidas, antes de ordenar y de cortar:

- Un grupo que no sale no ocupa lugar en el orden ni bajo el límite: los diez primeros son los diez
  primeros de los que sí salen. Una cifra en nulo va al final, como todo nulo; sin orden pedido, también
  (sin orden pedido, desde el ADR 0282, los grupos van por sus claves).
- La fila del resto no se entrega si juntaría un grupo que falta (`restWithheld`), y su cifra va en nulo
  si a algún grupo le falta esa.
- Cada operación de un calculado declara de qué grupos sale: del suyo, de los anteriores o de todos. Si
  mezcla grupos y falta alguno, se rechaza, también si quedaría bajo el límite. Una operación nueva no
  compila hasta declararlo.

Cuando corta la fuente (ADR 0226), el mínimo va en la misma consulta que ordena y corta, y otra cuenta
lo que falta. Las pruebas comparan espacios iguales salvo por el valor que no se entrega, menor, entre
medio y mayor que los demás: ninguna respuesta los distingue, calcule quien calcule. En MySQL y MariaDB
se compara con el motor, también con formas al azar.

**5. Tres herramientas.** `query_dataset` entrega filas de un dataset publicado, sin ordenar ni
filtrar. `profile_dataset` describe sus columnas sobre todas las filas: vacíos, distintos, rango y
valores más repetidos. `preview_widget_data` calcula lo que recibiría un widget de una página que el
agente manda entera, sin guardarla, con el mismo camino que la app; por ahí salen los totales y los
grupos. Piden `query.edit`, y la última también `page.edit`: son los permisos que la app pide para lo
mismo. `get_dataset` dice de antemano qué recibe un agente de ese dataset.

**6. Los errores no llevan datos.** El agente recibe el motivo y qué hacer; el texto que mandó la
fuente, nunca, porque puede repetir un valor.

## Lo que se supone, y qué pasa si falla

- **La deducción entre respuestas no se evita.** El total de todo menos el total de todo salvo una fila
  es esa fila, y cada pregunta por separado junta muchas. Acotar un filtro de a poco llega a lo mismo.
  Subir el mínimo no lo cierra. Cerrarlo pide recordar lo que se le respondió a cada agente, o agregar
  ruido a las cifras: lo primero no resiste dos llaves, y lo segundo entrega números falsos. Por eso la
  pantalla lo dice donde se elige el nivel, y una prueba lo deja a la vista. Quien no lo acepte elige
  «Ningún dato».
- **Con el menor, el mayor y el total de un grupo de tres filas se saben las tres.** Se evita con
  «No los recibe» o con un mínimo más alto.
- **Si todas las filas de un grupo valen lo mismo, su promedio es el valor de cada una.** El mínimo
  cuenta filas, no valores distintos.
- **El conteo de lo que falta sí se dice**: cuántos grupos no salieron y cuántas filas tiene un grupo con
  una cifra en nulo. Eso no dice cuánto valen.
- **Sin orden pedido, los grupos salen como los entrega la consulta del dataset.** Si quien la escribió
  ordenó por un valor, se ve el orden de los grupos que sí salen.
  > **Nota (ADR 0282).** Ya no rige: sin orden pedido, los grupos van por sus claves.
- **Un parámetro del dataset puede filtrar por una columna sensible**, si quien escribió la consulta lo
  puso. Es así también en la app para quien no la ve.
- **Una columna que nadie marcó como sensible sale.** Se marca en la pestaña «Acceso» de la ficha del dataset
  (ADR 0273).

## Lo que queda fuera

Los widgets enlazados a un modelo de datos y las comparaciones no se previsualizan todavía. Una
respuesta de un modelo cuenta como filas, porque no pasa por la regla de los grupos de una fila.

## Alternativas descartadas

- **Un permiso para que el agente vea lo sensible.** El plan pide que no salga, y un permiso heredado
  de la persona lo abriría sin que nadie lo elija.
- **Aplicarlo en cada herramienta.** Una que se olvide es una fuga.
- **Una conexión nueva cerrada por defecto.** El plan respondió «Filas». La instalación que quiera lo
  contrario lo fija una vez.
