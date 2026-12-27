import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridoDeLosGraficos } from "./graficos";
import { recorridoDelAvisoAlRefrescar } from "./graficos-aviso";
import { recorridosDeLaLetraDeLosGraficos } from "./graficos-letra";
import { recorridoDeLosNumerosDeLosGraficos } from "./graficos-numeros";

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDeLosGraficos("", async () => {});

recorridosDeLaLetraDeLosGraficos();
recorridoDelAvisoAlRefrescar("");
recorridoDeLosNumerosDeLosGraficos("", async () => {});
