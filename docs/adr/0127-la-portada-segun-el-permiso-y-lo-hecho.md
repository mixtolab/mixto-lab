# 0127. La portada del espacio: pasos con enlace, según el permiso y lo ya hecho

Fecha: 2026-11-23. Estado: en main, sin revisar. Arreglo, N2, de F1. No toca rutas
sensibles.

## Decisión

- **Los pasos que ya existen llevan a su pantalla.** "Conectar una fuente de datos" va a
  `/connections/new` y "Hacer una consulta" a `/datasets/new`. "Crear una página" sigue con
  "Próximamente" y sin enlace hasta F2.
- **El permiso decide si hay enlace**, con el mismo que pide la pantalla de destino:
  `connection.manage` para conexiones y `query.edit` para datasets (`ctx.allowed`). Quien no lo
  tiene ve el paso sin enlace y la línea `home.restricted` ("lo hace quien administra"). Nunca un
  enlace que termina en "sin permiso".
- **Lo ya hecho.** Si el espacio tiene al menos una conexión (que no se esté quitando, ADR 0056),
  el paso 1 dice "Hecho" y su enlace lleva a la lista de conexiones; igual el paso 2 con los
  datasets. Se calcula en `server/home.ts` con una consulta `exists` por cosa: no trae filas.
- **Se cuenta solo lo que la persona puede ver.** Sin el permiso del paso, `getHomeProgress`
  devuelve `null` y no consulta nada: quien lee no ve "Hecho" ni se entera de cuántas cosas hay.
- **El encabezado sirve para los dos casos**: "Estos son los pasos para dejar este espacio
  listo." Ya no dice que el espacio está vacío.
- **Propuesta (no pedida):** `data-step` y `data-done` en cada paso, para que el recorrido lo
  encuentre sin depender del texto.

## Qué se supone y qué pasa si falla

- Se supone que el permiso del espacio completo decide el acceso a las listas (hoy no hay permisos
  por conexión ni por dataset). Si un día los hay, "Hecho" podría contar algo que la persona no ve
  en la lista; solo cambia una marca, no se expone ningún dato más que un sí o un no.
- Si dos personas crean la primera conexión a la vez, la portada se calcula en cada petición: no
  guarda nada, así que no hay nada que se pierda o se corrompa.

## Para las tareas que siguen

- F2: "Crear una página" pasa a enlace y a "Hecho" con el mismo patrón (permiso `page.edit`, una
  consulta `exists` más en `getHomeProgress`).
- Si aparecen permisos por objeto, `getHomeProgress` tiene que contar solo los objetos a los que
  la persona tiene acceso.
