import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorridosSinParpadeo } from "./tema-sin-parpadeo";

test.beforeEach(async () => {
  await resetInstallation();
});

recorridosSinParpadeo("", async () => {});
