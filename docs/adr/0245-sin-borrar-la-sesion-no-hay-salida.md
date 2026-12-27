# 0245. Si la sesión no se puede borrar, la persona no salió

Fecha: 2026-12-27. Estado: construida y revisada. Arreglo (mantenimiento). Toca
rutas sensibles: `apps/web/src/server/auth/` (`session-lifecycle.ts`, `service.ts`, `paths.ts`) y
`apps/web/src/app/api/auth/sign-out/route.ts`.

## El problema

La librería de entrada atrapa el error de su borrado al salir: vence la cookie y responde que
salió. Con la base sin poder borrar (caída, de solo lectura), la persona veía la pantalla de
entrada y la fila de su sesión seguía viva: quien tuviera una copia de la cookie podía usarla
cuando la base volviera. El [ADR 0122](0122-registro-de-seguridad.md) ya evitaba anotar esa salida
como hecha, pero la persona no se enteraba.

## Decisión

- **La app borra la fila antes que la librería**, en un paso previo de `/sign-out`. Si el borrado
  falla, el error sale entero: no hay respuesta de la librería y por lo tanto no se vence la
  cookie.
- **La persona ve que no salió** (propuesta): la ruta redirige a `/sign-out-failed`, que dice que
  la sesión sigue abierta en este navegador y deja intentarlo de nuevo. No se manda
  `Clear-Site-Data`.
- **La cookie se conserva a propósito.** Borrarla solo del navegador dejaría la sesión viva y
  sin forma de cerrarla desde ahí.
- **La pantalla se dibuja con la base caída:** el idioma de esa ruta no lee la sesión.
- Queda en el registro `auth.sign_out_failed`, sin el token.

## Lo que se supone, y qué pasa si falla

- **Que un borrado que responde bien borró.** Si la base contesta que sí y después pierde el
  cambio, la sesión revive: es la misma promesa que cualquier otra escritura.
- **Que la pantalla de entrada no hace falta.** Mientras la base esté caída no se puede salir ni
  usar la app. En un equipo compartido la persona tiene que volver a intentarlo, o borrar las
  cookies del navegador, que cierra ese navegador pero no la sesión en la base.

## Lo que no cubre

Cerrar las demás sesiones desde la cuenta o desde administración ya borra filas por otro camino, y
ahí un error de la base llega a la pantalla como error.
