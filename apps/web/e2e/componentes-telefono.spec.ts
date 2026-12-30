import { ALTO_DE_CAPTURA, recorridosDeComponentes } from "./componentes";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

/** The same walkthroughs on a phone (390×844): besides, nothing widens the screen. */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridosDeComponentes(
  " en teléfono",
  {
    normal: (page) => page.setViewportSize({ width: 390, height: 844 }),
    // Height: no section gets to fill it, and the fixed bars do not fall on top.
    alta: (page) => page.setViewportSize({ width: 390, height: ALTO_DE_CAPTURA }),
  },
  (page) => sinDesbordeHorizontal(page, "componentes"),
);
