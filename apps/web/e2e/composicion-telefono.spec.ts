/**
 * El mismo recorrido de los widgets de composición y de relación en teléfono (390×844): además,
 * nada ensancha la pantalla.
 */
import { recorridoDeComposicion } from "./composicion";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDeComposicion(" en teléfono", (page) => sinDesbordeHorizontal(page, "composición"));
