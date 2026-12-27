# 0008. Idiomas, tema desde la base y armazón que se adapta

Fecha: 2026-11-17. Estado: aceptada. Tareas 8 y D3 de F0.

## Decisión

- **Idiomas con next-intl, sin el idioma en la ruta.** Las direcciones son las del plan
  (`/w/[slug]`, `/setup`, ...). El idioma se elige en cada petición con `pickLocale`
  (`apps/web/src/i18n/locales.ts`), en este orden: el idioma guardado en la cuenta, la cookie
  `mixto-locale` de este navegador, el idioma del espacio, la cabecera `Accept-Language` y, al
  final, el primero de `LOCALES` (`es`, `en`). Los textos viven en `apps/web/messages/es.json`
  y `en.json`; el español es la referencia de claves y los tipos de next-intl comprueban cada
  clave al compilar. El idioma del espacio cuenta solo dentro de sus pantallas y solo para quien
  es miembro: el paso previo a cada ruta (`proxy.ts`) anota la ruta pedida y la elección del
  idioma lee de ahí el espacio. A quien no es miembro el idioma no le dice si el espacio existe.
- **El tema guardado se escribe como variables CSS en cada petición.** El servidor lee el tema
  por defecto del espacio (sin caché) y lo emite en una etiqueta `<style>` como `--mx-*`
  (`apps/web/src/lib/theme-css.ts`). Tailwind 4 mapea sus clases de color a esas variables y su
  paleta propia queda borrada (`--color-*: initial`), así que un componente no tiene cómo usar
  un color que no salga del tema. Cambiar un color en la base se ve en la petición siguiente,
  sin recompilar.
- **Claro, oscuro o según el sistema.** La cookie `mixto-mode` guarda la elección; el servidor
  pone `data-mode` en `<html>` para que la primera pintura ya salga bien. Con `system`, una regla
  `prefers-color-scheme` elige la variante.
- **Armazón en tres tamaños (D3).** Escritorio (1024 px o más): barra lateral con texto que se
  puede plegar a íconos (cookie `mixto-sidebar`). Tableta (768 a 1023 px): riel de íconos.
  Teléfono: barra superior con el espacio y la cuenta, y barra inferior con las secciones. Las
  secciones son una lista de datos (`apps/web/src/lib/nav.ts`) con el permiso que pide cada una;
  el servidor manda al armazón solo las que el rol permite.
- **Piezas propias sobre Radix.** Los menús usan las primitivas de Radix directamente, con
  clases que salen del tema. No se usa un generador de componentes: las piezas base llegan con
  D1 y se cambian aquí sin tocar las pantallas.
- **Reglas comprobadas por pruebas** (`apps/web/src/ui-rules.test.ts`): los dos idiomas tienen
  las mismas claves y ninguna vacía; ningún archivo de la app escribe un color (hexadecimal,
  `rgb()`, `oklch()` u otra función, ni clases de la paleta de Tailwind); ningún componente
  escribe texto visible fuera de las claves de idioma.

## Propuestas (no pedidas en el plan)

- Las pantallas que están fuera de un espacio (primer arranque, entrar, aceptar una invitación)
  usan el tema del primer espacio de la instalación; si no hay ninguno, el de fábrica.
- Si el tema guardado no se puede abrir (dañado o de una versión desconocida), la pantalla usa
  el de fábrica y el registro anota `theme.unreadable`. Así un tema roto no deja la app sin
  colores.
- El valor de un color se vuelve a revisar antes de escribirlo en la hoja, aunque el esquema ya
  lo validó, y una tipografía con símbolos que podrían cerrar la etiqueta se cambia por la de
  fábrica.
- En tableta la barra lateral queda siempre como riel de íconos, para dar el ancho al contenido.

## Ajuste en `@mixto/db`

- `MIGRATIONS_DIR` se arma con `join(dirname(fileURLToPath(import.meta.url)), "..", "drizzle")`.
  La forma anterior, `new URL("../drizzle", import.meta.url)`, hace que el empaquetador de la
  app intente incluir la carpeta como un archivo y el build falla en cuanto la app importa
  `@mixto/db`.
- `@mixto/db/testing` expone `createTestDatabase` para las pruebas de la app.

## Nota del 25-nov-2026

El tema se sigue leyendo en cada petición, pero compilarlo ya tiene caché por versión, y los
tamaños, pesos, radios y movimiento también salen del tema: ADR 0141.
