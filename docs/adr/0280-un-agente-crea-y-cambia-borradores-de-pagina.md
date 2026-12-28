# 0280. Un agente crea y cambia borradores de página

Fecha: 28-dic-2026. Estado: propuesta, sin revisar.

## Contexto

La puerta para agentes (ADR 0258) hoy solo descubre y consulta. La tarea 7 de F2b pide que un agente
cree y modifique páginas, siempre como borrador. El lenguaje de cambios ya existe (ADR 0257) y dejó
dicho cómo lo usa esta tarea: `{ base, operations }`, guardar por la misma puerta que la ruta de
versiones y una prueba de paridad.

## Decisión

Tres herramientas nuevas, cada una en su carpeta de `server/agent-tools/`:

- **`validate_page`** (lectura, `page.edit`): revisa un documento sin guardarlo y dice qué impide
  publicarlo. Con `page`, lo revisa como una versión de esa página.
- **`create_page`** (escribe borrador, `page.edit`): crea la página con el documento como primera
  versión. Sin `slug`, la dirección sale del nombre y, si otra página ya la usa, se prueba con un
  número (hasta 20 veces): un nombre repetido no es un error del agente. Con `slug` dado y ocupado,
  se rechaza con `slug_taken`.
- **`change_page`** (escribe borrador, `page.edit`): recibe `page`, `base` (el número de versión que
  el agente leyó) y `operations`. Aplica `applyPageChange` sobre la última versión y guarda con
  `savePageVersion`, el mismo servicio de la ruta de la app, con sus permisos y su revisión.

Reglas:

1. **Solo borradores.** Guardar es agregar una versión sin publicar. Ninguna herramienta publica,
   borra, renombra ni mueve de carpeta.
2. **Un conflicto no pierde nada.** Si la última versión no es `base`, no se guarda nada y la
   respuesta es `conflict / stale_page` con el número de la última. Si alguien guarda entre la
   lectura y el candado, el servicio lo rechaza con la misma razón. De dos cambios a la vez sobre la
   misma base entra uno.
3. **El cambio entra entero o no entra.** Un cambio inválido se responde como `invalid_change`, con
   cada problema y la ruta `/operations/<n>/…` de la operación que falló.
4. **La respuesta lleva la inversa** cuando cabe (hasta 50.000 bytes): mandarla como cambio con
   `base` nuevo deshace. Si no cabe va `null`; la página siempre se puede leer de nuevo.
5. **Los permisos son los de la persona.** Las herramientas no revisan nada propio: el servicio
   resuelve el rol de la persona en la base, igual que para la app.
6. **Pendiente de la paridad (ADR 0257, punto 8).** Un `dataset.add` de un dataset que quien pide no puede
   leer se rechaza en el servicio (`query.edit`), pero hoy ningún rol de fábrica tiene `page.edit` sin
   `query.edit` y el servicio resuelve el rol en la base: la prueba no se puede armar hasta que lleguen
   los roles a medida (F4). La cubre `pages.test.ts`; esta tarea no la cierra.
7. **Se declara un dataset ajeno o inexistente** como en la app: se guarda y la respuesta dice que no
   se puede publicar, con su ruta.
8. **La entrada de `operations` va como valor abierto** con su descripción en el esquema, y la
   revisión la hace `applyPageChange`. El esquema congelado de ADR 0257 (`oneOf` con dieciséis ramas)
   no se probó con todos los proveedores de modelos; el contrato es la función, no el dibujo.

## Lo que se supone, y qué pasa si falla

- **Que `base` es el número de la última versión.** Si no, se rechaza sin guardar.
- **Que la revisión del grupo de hilos puede no tener lugar.** Es el comportamiento de guardar: la
  versión queda guardada y `check` dice que no se puede publicar (`review_incomplete`).
- **Que si la escritura se corta a medias el agente no sabe si entró.** Pasa por el aviso de
  `runTool` («lee la página antes de repetir»), y repetir con la misma `base` se rechaza como
  `stale_page` si ya entró: no se duplica.

## Pruebas

`agent-door/draft-pages.test.ts`: guion fijo (revisar, crear, cambiar, deshacer), conflicto simple y
simultáneo, cambio inválido, paridad con el servicio y permisos. La suite de contrato de cada
herramienta. Casos en `leaks.test.ts`. Su arnés (`testing/world.ts`) cuenta como borrador la ficha de
la página y su nota de auditoría, y sigue vigilando que nada se publique o se borre.
