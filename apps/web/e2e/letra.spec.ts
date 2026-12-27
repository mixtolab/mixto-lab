import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridosDeLaLetra } from "./letra";

test.beforeEach(async () => {
  await resetInstallation();
});

recorridosDeLaLetra("", async () => {});
