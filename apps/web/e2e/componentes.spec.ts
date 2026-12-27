import { ALTO_DE_CAPTURA, recorridosDeComponentes } from "./componentes";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

test.beforeEach(async () => {
  await resetInstallation();
});

recorridosDeComponentes(
  "",
  {
    normal: (page) => page.setViewportSize({ width: 1280, height: 720 }),
    // Alta: ninguna sección llega a llenarla, y las barras fijas no caen encima.
    alta: (page) => page.setViewportSize({ width: 1280, height: ALTO_DE_CAPTURA }),
  },
  async () => {},
);
