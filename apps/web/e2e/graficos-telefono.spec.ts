import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridoDeLosGraficos } from "./graficos";
import { recorridoDelAvisoAlRefrescar } from "./graficos-aviso";
import { recorridoDeLosNumerosDeLosGraficos } from "./graficos-numeros";

/** The same walkthrough on a phone (390×844): besides, nothing widens the screen. */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDeLosGraficos(" en teléfono", (page) => sinDesbordeHorizontal(page, "gráficos"));
recorridoDelAvisoAlRefrescar(" en teléfono");
recorridoDeLosNumerosDeLosGraficos(" en teléfono", (page) =>
  sinDesbordeHorizontal(page, "gráficos"),
);
