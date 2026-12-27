import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridoDelCatalogo } from "./tokens";

test.beforeEach(async () => {
  await resetInstallation();
});

recorridoDelCatalogo("", async () => {});
