# 0143. El logo va en negro o blanco según el fondo, sin color de marca

Fecha: 2026-11-25. Estado: en main, sin revisar. Arreglo, N2. No toca rutas
sensibles. Cambia dos puntos del [ADR 0126](0126-el-logo-de-la-app.md): el color del logo y de
dónde salen los íconos.

## Decisión

Decisión del equipo (25-nov-2026): el logo no tiene color de marca; va en negro sobre fondo claro y
en blanco sobre fondo oscuro. El índigo `#3d32e0`, que era una propuesta, queda descartado.

- **En la app**, `Logo` pone él mismo el color del texto principal del tema (`text-foreground`).
  No lo hereda: la barra lateral y la superior pintan su texto con otro token. Las pantallas le
  pasan solo tamaño y lugar. Que el texto se lea sobre `background` y sobre `surface` ya lo exige
  `packages/core/src/theme.test.ts`.
- **Dos reglas lo cuidan.** `ui-rules.test.ts` admite una sola forma de importar `Logo` y de
  llamarlo (`variant` y `className` escritos como texto) y una lista de clases de tamaño y lugar;
  todo lo demás da rojo. `components/logo.test.tsx` mira qué clases y atributos dibuja el
  componente. `e2e/logo.spec.ts` compara el color pintado con el del tema, en claro y oscuro, en
  escritorio y teléfono: eso cubre también un estilo que llegue desde un elemento de afuera.
- **Pestaña**: `app/icon.svg`, el símbolo con una hoja propia que lo pinta `#111214` y, con
  `prefers-color-scheme: dark`, blanco. De respaldo, los PNG de 16, 32 y 48 con el símbolo negro
  sobre transparente.
- **Pantalla de inicio** (propuesta: el issue pide el cuadrado negro; la forma es de aquí): un
  cuadrado `#111214` sin esquinas redondeadas, que las recorta el teléfono, con el símbolo en
  blanco. Sale del SVG nuevo `mixto-icono-cuadrado-negro.svg`, que es el cuadrado de antes con
  el fondo negro.
- **`docs/marca/logo/`**: se quitan los SVG y PNG índigo (quedan en la historia de git).
  `node scripts/generar-marca.mjs` genera desde los SVG el resto de los PNG con el Chromium del
  Playwright del repo y copia a `apps/web/src/app/` los de la app. El ícono de app, el perfil, la
  vista previa de enlace y las dos vistas generales pasan a negro y blanco. El perfil y la vista
  previa llevan el símbolo o el logo en blanco sobre `#111214` (propuesta).
- **Variantes vivas** (interpretación del orquestador, 25-nov-2026): el bloque 3D usaba justo el
  índigo de marca, escrito como `rgb(61,50,224)` armado con cuentas, así que pasa a grises, con
  su fondo, y se regenera su PNG. Partículas, holográfico y cristal usan colores de su efecto, no
  el de marca, y quedan como estaban.
- **La prueba de la marca**, `scripts/marca.test.mjs`, va con `node --test` porque turbo no mira
  `docs/` y daría por pasada una corrida vieja. Prohíbe `#3d32e0` en todo `docs/marca/logo/`: en
  hexadecimal, en `rgb()` (también el armado con cuentas) y en píxeles a 8 niveles o menos. Fuera
  de `variantes/`, y en los íconos de la app, no admite ningún color. Los SVG solo usan `#111214`
  y blanco. Compara byte a byte los PNG de la app con los de `docs/marca`, que el ADR 0126
  dejaba sin comprobar. Un archivo de otra clase, un PNG que no sabe leer o un ícono nuevo en la
  app dan rojo.

## Qué se supone y qué pasa si falla

- Se supone que el navegador aplica la hoja del SVG cuando lo dibuja como imagen, aunque la
  respuesta traiga la política de contenido de la app, que no admite estilos en línea. En
  Chromium es así: lo comprueba `e2e/logo.spec.ts` dibujándolo con las cabeceras reales. Abierto
  como página (`/icon.svg` en la barra) la hoja sí se bloquea. La política no se tocó.
- En Firefox y Safari no se probó. Si Firefox bloqueara la hoja, el ícono quedaría negro también
  en oscuro. Un navegador que no usa íconos SVG toma un PNG negro. En los dos casos, en una barra
  oscura el ícono se ve poco; no se pierde nada.
- Qué ícono elige cada navegador no queda en una prueba: el `headless_shell` de los recorridos no
  pide el ícono de la pestaña. Se comprobó a mano una vez (25-nov-2026) con el Chromium completo
  153 de Playwright (`chromium.launch({ channel: "chromium" })`), sirviendo en un puerto libre los
  cinco `<link>` que emite la app con una política sin estilos en línea: en claro y en oscuro
  pidió solo `/icon.svg`. Si una versión futura prefiriera un PNG, la pestaña quedaría negra
  también en oscuro.
- Un tema cuyo texto no se lea sobre `surface` deja el logo poco visible, igual que el texto.
- La regla de las llamadas lee el código como texto. Una forma de usar `Logo` que no reconoce da
  rojo, no verde.

Cada regla se rompió a propósito y su prueba dio rojo: una llamada con `text-primary`
(`ui-rules.test.ts`); `Logo` con `text-primary` o sin clase de color (`logo.test.tsx`); un PNG
índigo en la app, un PNG y un SVG índigo en `docs/marca/logo/`, el bloque 3D de antes (su HTML y
su PNG) y el SVG de la pestaña sin modo oscuro (`scripts/marca.test.mjs`). Con una construcción
que llevaba `Logo` en el color principal, un PNG índigo y el SVG sin modo oscuro, fallaron los
casos de `e2e/logo.spec.ts` (`~/.mixto/e2e-con-turno.sh e2e/logo.spec.ts`).

## Para las tareas que siguen

- Una pantalla nueva escribe `<Logo />` con clases de tamaño y lugar. Si hace falta una clase de
  lugar que la lista no tiene, se suma a `CLASE_DE_TAMANO_O_LUGAR`, nunca una de color.
- Los PNG de la marca no se editan a mano: se cambia el SVG o el generador y se vuelve a correr.
- Posible mejora: un PNG de respaldo con cuadro negro y símbolo blanco
  (`mixto-icono-negro.svg`) se vería en barras claras y oscuras. El issue pidió un PNG negro.
- La nota "Marca" del registro interno todavía nombra el índigo: la corrige el orquestador.
