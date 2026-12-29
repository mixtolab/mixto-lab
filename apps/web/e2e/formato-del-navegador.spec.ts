/**
 * The saved regional format was validated by the server, and the browser of whoever looks may not
 * carry data for that language. Neither the pages nor the settings break because of that (ADR
 * 0229). `qaa` is a private-use code: no browser carries it, so the test does not depend on which
 * one runs.
 */
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { crearPagina, fuenteDeDatosDePrueba, prepararDataset, rutaDe, WIDGETS } from "./visor";

test.beforeEach(async () => {
  await resetInstallation();
});

test("un formato que el navegador no trae no rompe las páginas ni los ajustes", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "prueba", WIDGETS);
  await withDatabase((db) => db.execute(sql`update workspace set format_locale = 'qaa-QA'`));

  await fuenteDeDatosDePrueba(page);
  await page.goto(rutaDe("prueba"));
  const listo = page.locator('[data-mx-cell="listo"]');
  await expect(listo).toContainText("Norte");
  await expect(listo).not.toContainText("Este widget falló al dibujarse.");

  // From the same browser one can choose again.
  await page.goto(`/w/${ESPACIO.direccion}/settings/general`);
  await expect(page.getByLabel("Formato de números y fechas")).toHaveValue("qaa-QA");
});
