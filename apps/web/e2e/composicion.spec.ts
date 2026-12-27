/**
 * Los widgets de composición y de relación en el visor, en escritorio (tarea 15 de F2, ADR 0193 y
 * 0204): la dona, el árbol de rectángulos, las barras al 100 %, la dispersión y el mapa de calor.
 */
import { recorridoDeComposicion } from "./composicion";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDeComposicion("", async () => {});
