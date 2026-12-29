import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridoDelCatalogo } from "./tokens";

/** The same walkthrough on a phone (390×844): besides, nothing widens the screen. */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDelCatalogo(" en teléfono", (page) => sinDesbordeHorizontal(page, "catálogo"));
