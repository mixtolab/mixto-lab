/**
 * The composition and relation widgets in the viewer, on desktop (task 15 of F2, ADR 0193 and
 * 0204): the donut, the treemap, the 100 % bars, the scatter and the heatmap.
 */
import { recorridoDeComposicion } from "./composicion";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDeComposicion("", async () => {});
