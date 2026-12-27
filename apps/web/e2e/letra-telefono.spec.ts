import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridosDeLaLetra } from "./letra";

/** Los mismos recorridos en teléfono (390×844). */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridosDeLaLetra(" en teléfono", (page) => sinDesbordeHorizontal(page, "letra"));
