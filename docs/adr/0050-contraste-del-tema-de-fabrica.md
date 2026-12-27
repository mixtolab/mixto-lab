# 0050. Contraste del tema de fábrica

Fecha: 2026-11-19. Estado: aceptada, revisada (frontera F1-1). Arreglo (hallazgo 1 del
registro interno). Lo marcado como propuesta no estaba pedido por el plan.

## Qué pasaba

La medición al cierre de F0 (el registro interno) encontró tres pares del tema de
fábrica (`defaultThemeTokensV1` en `packages/core/src/theme.ts`) por debajo de la razón de contraste
mínima 4,5 (WCAG AA para texto normal):

- Claro, `mutedForeground` (`#71717a`) sobre `muted` (`#f4f4f5`): **4,40**.
- Oscuro, `primaryForeground` (`#ffffff`) sobre `primary` (`#3b82f6`): **3,68**.
- Oscuro, `dangerForeground` (`#ffffff`) sobre `danger` (`#ef4444`): **3,76**.

Al revisar dónde usa la app cada color del tema como texto en `apps/web/src/`, aparecieron más pares
bajo 4,5:

- `text-warning` y `text-success` se usan como texto sobre `background` y `surface` (por ejemplo en
  `connection-form.tsx`, `cache-policy-form.tsx`, `catalog-explorer.tsx`, `loaded-tables.tsx`,
  `query-limits-form.tsx`, `general-form.tsx`, `files-panel.tsx`, `test-result.tsx` y
  `connections/[id]/page.tsx`). En modo claro quedaban entre **3,05 y 3,30**.
- En `apps/web/src/app/w/[slug]/connections/page.tsx` (líneas 54 y 67), el enlace de cada conexión
  aplica `hover:bg-accent` y contiene `text-success`, `text-danger` y `text-muted-foreground`. Con
  los valores originales, `danger` sobre `accent` quedaba en **4,39** en claro y **3,96** en oscuro
  (y `success` sobre `accent` en **3,00** en claro).
- En cambio, `text-primary` solo se usa sobre `background` y `surface` (`datasets/page.tsx:128` en
  el cuerpo de la tabla y `nav-links.tsx:57` en la barra inferior de teléfono): en ninguna pantalla
  va sobre `bg-muted` ni sobre `bg-accent`.

Además, no había ninguna prueba automática que midiera el contraste de los pares del tema de
fábrica, así que un cambio de color podía volver a romper el umbral sin que el control lo notara.

## Decisión

1. **Corregir todos los pares de texto sin tocar el color principal (`primary`).** El principal
   (`#2563eb` en claro, `#3b82f6` en oscuro) es el color de marca y no se cambia sin decisión de
   el equipo. Todos los pares que usa la app llegan con margen por encima de 4,5 ajustando el texto de
   `mutedForeground`, `primaryForeground` y `dangerForeground`, más los colores de estado `danger`,
   `warning` y `success` dentro de la misma paleta:
   - Claro, `mutedForeground`: `#71717a` → `#52525b` (7,03 sobre `muted`/`accent`, 7,41 sobre
     `surface`, 7,73 sobre `background`).
   - Claro, `danger`: `#dc2626` → `#b91c1c` (6,47 sobre `background` y con `dangerForeground`, 6,20
     sobre `surface`, 5,89 sobre `accent`).
   - Claro, `warning`: `#d97706` → `#b45309` (5,02 sobre `background`, 4,81 sobre `surface`; el
     borde `border-warning` mantiene un ámbar oscuro visible contra ambos fondos).
   - Claro, `success`: `#16a34a` → `#15803d` (5,02 sobre `background`, 4,81 sobre `surface`, 4,56
     sobre `accent`).
   - Oscuro, `primaryForeground`: `#ffffff` → `#09090b` (5,41 sobre `primary` `#3b82f6`, sin tocar
     `primary`).
   - Oscuro, `danger`: `#ef4444` → `#f87171`, y `dangerForeground`: `#ffffff` → `#09090b` (7,19
     con `dangerForeground` y sobre `background`, 6,40 sobre `surface`, 5,38 sobre `accent`).

   | Modo   | Par                              | Antes     | Después  |
   | ------ | -------------------------------- | --------- | -------- |
   | Claro  | `foreground` sobre `background`  | 17,72     | 17,72    |
   | Claro  | `foreground` sobre `surface`     | 16,97     | 16,97    |
   | Claro  | `foreground` sobre `muted`       | 16,12     | 16,12    |
   | Claro  | `surfaceForeground` / `surface`  | 16,97     | 16,97    |
   | Claro  | `mutedForeground` / `background` | 4,83      | 7,73     |
   | Claro  | `mutedForeground` / `surface`    | 4,63      | 7,41     |
   | Claro  | `mutedForeground` / `muted`      | 4,40 (no) | **7,03** |
   | Claro  | `mutedForeground` / `accent`     | 4,40 (no) | **7,03** |
   | Claro  | `primaryForeground` / `primary`  | 5,17      | 5,17     |
   | Claro  | `accentForeground` / `accent`    | 16,12     | 16,12    |
   | Claro  | `dangerForeground` / `danger`    | 4,83      | 6,47     |
   | Claro  | `primary` sobre `background`     | 5,17      | 5,17     |
   | Claro  | `primary` sobre `surface`        | 4,95      | 4,95     |
   | Claro  | `danger` sobre `background`      | 4,83      | 6,47     |
   | Claro  | `danger` sobre `surface`         | 4,63      | 6,20     |
   | Claro  | `danger` sobre `accent`          | 4,39 (no) | **5,89** |
   | Claro  | `warning` sobre `background`     | 3,19 (no) | **5,02** |
   | Claro  | `warning` sobre `surface`        | 3,05 (no) | **4,81** |
   | Claro  | `success` sobre `background`     | 3,30 (no) | **5,02** |
   | Claro  | `success` sobre `surface`        | 3,16 (no) | **4,81** |
   | Claro  | `success` sobre `accent`         | 3,00 (no) | **4,56** |
   | Oscuro | `foreground` sobre `background`  | 19,06     | 19,06    |
   | Oscuro | `foreground` sobre `surface`     | 16,97     | 16,97    |
   | Oscuro | `foreground` sobre `muted`       | 14,27     | 14,27    |
   | Oscuro | `surfaceForeground` / `surface`  | 16,97     | 16,97    |
   | Oscuro | `mutedForeground` / `background` | 7,76      | 7,76     |
   | Oscuro | `mutedForeground` / `surface`    | 6,91      | 6,91     |
   | Oscuro | `mutedForeground` / `muted`      | 5,81      | 5,81     |
   | Oscuro | `mutedForeground` / `accent`     | 5,81      | 5,81     |
   | Oscuro | `primaryForeground` / `primary`  | 3,68 (no) | **5,41** |
   | Oscuro | `accentForeground` / `accent`    | 14,27     | 14,27    |
   | Oscuro | `dangerForeground` / `danger`    | 3,76 (no) | **7,19** |
   | Oscuro | `primary` sobre `background`     | 5,41      | 5,41     |
   | Oscuro | `primary` sobre `surface`        | 4,82      | 4,82     |
   | Oscuro | `danger` sobre `background`      | 5,29      | 7,19     |
   | Oscuro | `danger` sobre `surface`         | 4,71      | 6,40     |
   | Oscuro | `danger` sobre `accent`          | 3,96 (no) | **5,38** |
   | Oscuro | `warning` sobre `background`     | 9,26      | 9,26     |
   | Oscuro | `warning` sobre `surface`        | 8,25      | 8,25     |
   | Oscuro | `success` sobre `background`     | 8,73      | 8,73     |
   | Oscuro | `success` sobre `surface`        | 7,78      | 7,78     |
   | Oscuro | `success` sobre `accent`         | 6,54      | 6,54     |

2. **Prueba de contraste en `@mixto/core` sin dependencias nuevas.** `packages/core/src/theme.test.ts`
   implementa la fórmula de luminancia relativa sRGB (WCAG 2.1, umbral `0,04045`) y de razón de
   contraste, la valida contra pares de razón conocida (negro/blanco = 21, igual = 1, `#767676` y
   `#777777` sobre blanco, rojo y azul puros, y rechazo de colores translúcidos o no hexadecimales),
   comprueba que cada token `*Foreground` de `THEME_COLOR_TOKENS` esté cubierto sobre su fondo `X`
   (**propuesta**), y falla si cualquiera de los 42 pares (21 en claro, 21 en oscuro) baja de 4,5.

3. **Sin cambio de versión de esquema ni migración de datos para temas guardados.** El esquema del
   documento `theme` (`v1`) no cambia; solo cambian los valores por defecto en código.
   - Al completar el primer arranque (`apps/web/src/server/setup.ts`), la app llama a
     `ensureDefaultTheme` (`packages/db/src/seed.ts`), que guarda en la tabla `theme` una copia
     serializada de `defaultThemeTokensV1` para el espacio. Al servir pantallas,
     `apps/web/src/server/theme.ts` lee esa fila de la base y solo cae a `defaultThemeTokensV1` si
     no hay fila o no se puede leer.
   - Por lo tanto, **una instalación que ya hubiera guardado el tema de fábrica anterior en su base
     conservaría los colores viejos**, porque la app no distingue todavía si esa fila sigue igual al
     tema de fábrica o si el administrador la personalizó, y sobrescribirla a ciegas pisaría cambios
     del cliente.
   - Hoy no hay instalaciones fuera de las pruebas (cada prueba crea una base limpia que siembra el
     tema nuevo), así que no hace falta una migración de datos ahora.

## Para las tareas que siguen

- Cuando existan instalaciones reales y llegue la paleta definitiva de marca y diseño (D1/D2), o
  antes de cambiar de nuevo el tema de fábrica sobre espacios ya desplegados, definir cómo detectar
  un tema de fábrica sin modificar (o ofrecer una acción para restablecerlo) para poder actualizarlo
  sin pisar temas personalizados.
- Si una pantalla nueva pone `text-primary` sobre `bg-muted` o `bg-accent` en modo oscuro (donde
  `#3b82f6` sobre `#27272a` da 4,05), deberá usar `bg-surface`/`bg-background` o someter el ajuste
  del color principal a decisión del equipo, y sumar el par a `TEXT_BACKGROUND_PAIRS` en
  `packages/core/src/theme.test.ts`.

## Nota del 25-nov-2026

Desde la versión 2 del tema, un espacio guarda solo lo que cambia respecto del de fábrica y se
siembra sin diferencias, así que un cambio del de fábrica llega a los temas que no lo pisaron. El
de fábrica es ahora `factoryTheme`; `defaultThemeTokensV1` quedó como la foto fija de la versión 1.
Los pares medidos incluyen los de gráficos. Los colores de este ADR no cambiaron: ADR 0141.

## Nota del 25-nov-2026

Los colores del tema de fábrica de este ADR ya no son los vigentes: son los de Tinta, en los que
`primary` es la tinta del texto. La regla de 4,5 y su prueba siguen igual. El par que aquí quedaba
en 4,05 (`primary` sobre `muted` en oscuro) cambió con ellos. Ver el
[ADR 0149](0149-tema-de-fabrica-tinta.md).
