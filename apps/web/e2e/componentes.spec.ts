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
    // Height: no section gets to fill it, and the fixed bars do not fall on top.
    alta: (page) => page.setViewportSize({ width: 1280, height: ALTO_DE_CAPTURA }),
  },
  async () => {},
);
