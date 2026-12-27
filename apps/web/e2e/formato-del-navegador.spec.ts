/**
 * El formato regional guardado lo validó el servidor, y el navegador de quien mira puede no traer
 * datos de ese idioma. Ni las páginas ni los ajustes se caen por eso (ADR 0229). `qaa` es un código
 * de uso privado: ningún navegador lo trae, así que la prueba no depende de cuál corre.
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

  // Desde el mismo navegador se puede volver a elegir.
  await page.goto(`/w/${ESPACIO.direccion}/settings/general`);
  await expect(page.getByLabel("Formato de números y fechas")).toHaveValue("qaa-QA");
});
