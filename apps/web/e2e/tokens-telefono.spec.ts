import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridoDelCatalogo } from "./tokens";

/** El mismo recorrido en teléfono (390×844): además, nada ensancha la pantalla. */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDelCatalogo(" en teléfono", (page) => sinDesbordeHorizontal(page, "catálogo"));
