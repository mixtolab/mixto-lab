import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridosSinParpadeo } from "./tema-sin-parpadeo";

/** The same walkthroughs on a phone (390×844). */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridosSinParpadeo(" en teléfono", (page) => sinDesbordeHorizontal(page, "inicio"));
