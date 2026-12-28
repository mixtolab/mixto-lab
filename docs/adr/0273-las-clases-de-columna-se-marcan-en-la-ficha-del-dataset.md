# 0273. Las clases de columna se marcan en la ficha del dataset

Fecha: 2026-12-27. Estado: propuesta. Tarea 38 de F4, que sale de las tareas 17 y 18 y se adelanta. Usa el
[ADR 0032](0032-contrato-de-acceso-a-datos.md) (el contrato de acceso a datos, aprobado por el equipo), que no cambia.

## Contexto

Desde F1 una columna puede ser normal, sensible u oculta: la clase se guarda por dataset y el motor la aplica a quien
lee. Lo que faltaba era por dónde marcarla. No había ruta ni pantalla: solo escribiendo en la base. La tarea 13 de F2b
le abre la puerta a los agentes externos, y lo que un agente recibe de una columna depende de esa marca. Quien
administra una instalación tiene que poder marcar sus columnas antes de conectar uno.

## Decisión

1. **Una ruta, `/api/w/[slug]/datasets/[datasetId]/access`.** Pide `data_access.manage` y nada más: la clase la decide
   quien administra el acceso, no quien edita la consulta. `GET` devuelve la ficha: las clases guardadas, las columnas
   que guardó la versión publicada, si la conexión ya tiene alguna política y qué otros datasets publicados de esa
   conexión siguen sin ninguna. No trae ningún valor de los datos. `PATCH` cambia las clases.
2. **Dos cambios a la vez no se pisan.** La ficha trae una huella de la política guardada, y el cambio dice cuál vio.
   Si otra persona guardó entre medio, responde 409 (`stale_access`) y no escribe nada. Con "gana el último", quien
   guarda con una lista vieja le quitaría la marca a una columna que otro recién marcó, y un dato sensible quedaría a
   la vista sin que nadie lo decida.
3. **Las políticas de fila no se tocan.** El cambio de clases las lee dentro de la misma transacción, con el candado
   del dataset, y las deja como están. La huella las incluye: un cambio de filas también vence una ficha vieja.
4. **La pantalla es una pestaña de la ficha del dataset, "Acceso".** La ve solo quien tiene `data_access.manage`. Lista
   las columnas de la versión publicada, que es la que leen las páginas, y cada una tiene su clase. Suma las que solo
   están en el borrador de quien mira, las que tienen clase guardada y ya no están, y deja agregar una por su nombre.
5. **Avisa antes de guardar, en dos casos.**
   - La primera protección de una conexión, como pedía el ADR 0032: desde ahí el SQL libre sobre ella y publicar,
     mover o borrar sus datasets queda para quien ve todo lo protegido. Dice si quien guarda lo va a seguir pudiendo
     y nombra los demás datasets publicados de la conexión que siguen sin política. Esa lista va por páginas y se
     puede leer entera.
   - Una columna que no se puede confirmar que la versión publicada traiga con ese nombre. Si no la trae, esa versión
     deja de entregar datos a todos (ADR 0032, regla 6).
6. **Las tablas del acceso siguen teniendo una sola puerta.** La consulta de los datasets sin política vive en
   `server/data-access.ts`; el archivo de la ruta (`server/data-access-api.ts`) solo arma la ficha.
7. **Sin migración.** Las tablas son las de F1.
8. **Lo elegido sin guardar lo lleva el editor, no la pestaña.** El editor guarda la última ficha leída, lo
   elegido y si hay un guardado en camino. Cambiar de pestaña, o que ejecutar lleve a Resultados, no lo pierde.
   Mientras haya algo pendiente lo dicen la pestaña «Acceso», se mire la pestaña que se mire, y la cabecera, al lado
   del estado del borrador y aparte de él, porque las clases se guardan en su pestaña. Salir de la página pregunta
   antes, con el mismo aviso que ya usa el borrador. Al volver a la pestaña la ficha se lee de nuevo
   y lo elegido se muestra encima. Un guardado que sigue en camino al salir de la pestaña termina igual, y mientras
   tanto no se puede elegir ni guardar otra vez. Una lectura de la ficha que partió antes de que un guardado
   terminara no pisa la ficha que ese guardado deja: pudo salir del servidor antes de que el guardado entrara.

## Lo que se supone, y qué pasa si falla

- **El aviso de la primera protección se decide con la ficha que la pantalla leyó.** Si entre leer y guardar otra
  persona puso o quitó la única política de la conexión, el aviso puede sobrar o faltar. El guardado entra igual, porque
  la huella es del dataset y no de la conexión. No se pierde ni se corrompe nada: la ficha que vuelve trae el estado
  real de la conexión y la pantalla lo muestra siempre, con o sin aviso previo. Cerrarlo pediría un candado por
  conexión en todo cambio de política, que se cruza con los candados de publicar y mover un dataset. No se hace para un
  aviso.
- **Lo que la pantalla dice de un guardado lo ve quien sigue en la pestaña.** Si la persona salió antes de que
  terminara y el guardado falló, al volver no encuentra el porqué: encuentra lo elegido todavía sin guardar, con la
  pestaña avisándolo, y al guardar de nuevo la pantalla se lo dice. Si el guardado nunca responde, la pestaña queda
  en «Guardando…» hasta recargar la página, y salir pregunta antes. El servidor escribe todo el cambio o nada.
- **Las columnas "de la versión publicada" son las que esa versión guardó al medirse.** El motor aplica la política en
  cada ejecución sobre lo que entrega la fuente. Si la fuente cambió, la clase puede no calzar: el motor no entrega
  nada, nunca la columna sin proteger.

## Lo que queda abierto

- **Una columna que la fuente entrega sin nombre no se puede proteger.** El dataset la guarda con un nombre propio
  (`column_3`) y la política busca el de la fuente, que está vacío y no se puede nombrar. Pasa igual con un nombre de
  más de 300 caracteres. La pantalla marca esas filas y avisa antes de guardar; marcarlas falla cerrado (hay prueba).
  Hoy se arregla con un alias en la consulta. El arreglo de fondo es que el motor nombre las columnas igual que el
  dataset antes de aplicar la política: cambia el contrato 0032, así que es del equipo.
- **Quién puede desmarcar.** Basta `data_access.manage`, como en el ADR 0032 ("es el permiso de decidir quién ve
  qué"). Hoy ese permiso y el de ver datos sensibles van juntos en los dos roles que los tienen. Con roles a medida
  (F4, tarea 16) pueden separarse: esa tarea decide si desmarcar una columna sensible pide además poder verla.
- **Lo que no se adelantó.** Atributos de usuario, políticas de fila y "ver como otro usuario" (tarea 17); máscaras
  parciales y permiso de exportar (tarea 18).
- **La pantalla no dice qué recibe un agente.** Eso lo fija el ADR 0271 (F2b, tarea 6), que todavía no está en main.
  El que entre segundo suma esa frase a la explicación de cada clase.

## Para las tareas que siguen

- **F4, tarea 17.** Las políticas de fila van en la misma pestaña. `PATCH` hoy acepta solo `columns` y rechaza
  cualquier otro campo; la tarea decide si lo amplía o usa otra ruta. `setDatasetAccess` sigue reemplazando la política
  entera y no pide huella: si la pantalla de filas lo usa, tiene que pedirla. La revisión de este PR dejó una
  propuesta, sin decidir: hoy desmarcar no pide confirmar y la primera protección sí, y desmarcar es lo que deja un
  dato a la vista.
- **F4, tarea 16 (roles a medida).** La pestaña vive en el editor del dataset, que pide poder editarlo. Un rol que
  administre el acceso sin editar consultas pasa por las rutas, pero no llega a la pestaña por pantalla: la tarea decide
  por dónde entra. Lo anotó la revisión de este PR.
- **F2b, tarea 13.** La pantalla que conecta un agente puede enlazar a esta pestaña.
- **F4, tarea 19 (revisión de accesos).** `listOpenDatasets` ya da, por conexión, los datasets publicados sin política.
