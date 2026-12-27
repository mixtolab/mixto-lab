# 0252. Cambiar el nombre, duplicar y borrar una página

Fecha: 27-dic-2026. Estado: vigente. Propuesta elegida por la coordinación, no por el equipo.

## Contexto

Una página se podía crear, editar y publicar, pero no cambiarle el nombre ni la carpeta, ni
copiarla (tarea 37 propuesta). El nombre vive en la fila de la página y el título que se lee
en la página, en el documento de cada versión.

## Decisión

- **Renombrar** (`PATCH` de la página, permiso `page.edit`) cambia nombre y carpeta. La dirección
  corta no cambia: los enlaces y marcadores siguen sirviendo.
- **El título sigue al nombre solo si eran iguales.** En ese caso se guarda una versión nueva, sin
  publicar, con la misma revisión y los mismos permisos que al guardar. Lo publicado no cambia y la
  pantalla lo dice. Un título escrito aparte se deja como está.
- **Se cambia lo que se veía.** El pedido lleva el nombre y la carpeta de partida; si la página ya
  tiene otros, se rechaza con `stale_page`, no cambia nada y la pantalla muestra cómo quedó.
- **Duplicar** crea otra página con lo último guardado, sin publicar, por las mismas rutas de leer
  y crear: no hay una ruta nueva y los permisos son los de crear. Si la dirección está ocupada, se
  prueba con `-2`, `-3` y así hasta 50.
- Queda anotado en la auditoría como `page.renamed`; la copia, como `page.created`.

- **Borrar** (`DELETE` de la página, permiso `page.edit`) pide confirmar y marca la fila con
  `deleted_at`: no quita nada. Desde ese momento la página no se abre, no da datos, no deja correr
  sus datasets a quien solo la veía y no aparece en listas, destinos ni usos. Una prueba recorre
  todas sus rutas, también las que se agreguen.
- **Restaurar** vuelve a dejarla como estaba, con versiones y publicación. Se ofrece «Deshacer» al
  borrar y queda en «Borradas», bajo la lista, para quien edita. Si la versión publicada declara
  datasets, pide poder leerlos, como al publicar (ADR 0183, punto 3).
- **La dirección es única entre las no borradas.** Una borrada la deja libre; si al restaurar ya
  está tomada, vuelve con `-2`.

## Consecuencias

No cambia ningún documento guardado. La base suma `page.deleted_at` y el índice único de la
dirección pasa a ser parcial. Toda lectura nueva de la tabla `page` tiene que dejar fuera las
borradas. La copia no lleva el historial de versiones ni lo publicado. Mientras una página está
borrada no retiene sus datasets ni reglas: se pueden borrar, y al restaurarla se ve el aviso de lo
que falta. Los enlaces de otras páginas hacia ella dejan de funcionar mientras esté borrada. No hay
borrado definitivo. Exportar e importar páginas siguen sin decidir.
