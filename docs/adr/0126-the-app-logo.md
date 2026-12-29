# 0126. El logo de la app: un solo componente y los íconos de la pestaña

Fecha: 2026-11-23. Estado: en main, sin revisar. Arreglo, N2, fuera del plan de F1
por decisión del equipo (23-nov-2026). No toca rutas sensibles.

> **Nota (2026-11-25, [ADR 0143](0143-logo-without-a-brand-color.md)):** ya no vale que quien
> usa el logo le dé el color (`text-primary`): `Logo` pone el color del texto del tema. Los
> íconos ya no son índigo, se suma `app/icon.svg`, y `scripts/brand.test.mjs` compara los PNG
> copiados con los de `docs/brand/logo/png/`.

> **Nota (2026-12-26, [ADR 0230](0230-the-product-is-called-mixto-lab.md)):** el logo completo pasa a la variante
> `mixtolab-logo-*`, en un lienzo de 821 × 160.

## Decisión

- **Un solo componente dibuja el logo**: `apps/web/src/components/logo.tsx`. Las pantallas piden
  `<Logo />` (nombre y símbolo) o `<Logo variant="symbol" />` y no saben cómo es. Los trazos
  viven en `logo-paths.ts`, tomados de `docs/brand/logo/svg/mixto-logo-negro.svg` (el logo sólido,
  el de todos los días) con los decimales a tres cifras.
- **Sin color propio**: el SVG se pinta con `currentColor`. Quien lo usa le da una clase del tema
  (`text-primary`), así que en claro y en oscuro sigue al tema guardado y ningún componente
  escribe un color. La prueba de contraste del tema ya exige `primary` legible sobre `surface` y
  `background`.
- **El texto alternativo** sale de la clave `app.name` (`role="img"` y `aria-label`). No se
  sumaron claves.
- **Dónde va**: el `layout` común de las pantallas públicas (entrar, primer arranque, invitación,
  recuperar la contraseña), la barra lateral del armazón (símbolo en tableta y plegada, logo
  completo en escritorio desplegada) y la barra superior del teléfono (símbolo).
- **Los íconos** son archivos del directorio `app/`, como Next los espera: `icon1.png`,
  `icon2.png`, `icon3.png` (16, 32 y 48) y `apple-icon.png` (180), copiados de
  `docs/brand/logo/png/`. Next declara cada uno en la página con su `sizes`. Se copian porque
  `docs/brand` no es parte de la construcción de la app.
- **Propuesta (no pedida)**: en la barra superior del teléfono va el símbolo solo, y el logo
  completo queda para la barra lateral y las pantallas públicas.

## Qué se supone y qué pasa si falla

- Se supone que `primary` del tema da contraste suficiente sobre `surface` (lo exige la prueba
  del tema). Si una instalación pone un tema que no, el logo se ve mal, pero el nombre sigue
  accesible y no se pierde nada.
- Los PNG copiados pueden quedar distintos de los de `docs/brand/logo/png/` si alguien cambia uno
  y no el otro. El recorrido `logo.spec.ts` comprueba que la página los declara y los sirve, no que
  sean idénticos.

## Para las tareas que siguen

- Cuando el editor de tema (M8, el registro interno) deje poner el logo de la
  instalación, el cambio es solo dentro de `Logo`: leer el logo guardado y dibujarlo; las pantallas
  no se tocan. El logo propio traerá su propio texto alternativo.
- Todo logo nuevo en una pantalla va con `<Logo />`, nunca con un `<svg>` ni un `<img>` aparte.
- El ícono de la pestaña de una instalación con logo propio (hoy fijo, de Mixto Lab) queda para esa misma tarea.
