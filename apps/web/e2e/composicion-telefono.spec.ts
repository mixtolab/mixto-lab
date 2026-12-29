/**
 * The same walkthrough of the composition and relation widgets on a phone (390×844): besides,
 * nothing widens the screen.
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
