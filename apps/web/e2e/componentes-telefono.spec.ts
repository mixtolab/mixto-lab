import { ALTO_DE_CAPTURA, recorridosDeComponentes } from "./componentes";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

/** Los mismos recorridos en teléfono (390×844): además, nada ensancha la pantalla. */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridosDeComponentes(
  " en teléfono",
  {
    normal: (page) => page.setViewportSize({ width: 390, height: 844 }),
    // Alta: ninguna sección llega a llenarla, y las barras fijas no caen encima.
    alta: (page) => page.setViewportSize({ width: 390, height: ALTO_DE_CAPTURA }),
  },
  (page) => sinDesbordeHorizontal(page, "componentes"),
);
