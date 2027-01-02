/**
 * What an empty page proposes when nobody said which columns can be added up (ADR 0369): the first
 * charts say nothing and leave their place, and the table that is left is drawn with its rows.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { startingCharts } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.beforeEach(async () => {
  await resetInstallation();
});

test("the table that is left when no chart says anything is drawn with its rows", async ({
  page,
}) => {
  const dataset = await prepararSeries(page);
  const { pageId } = await crearPagina(page, dataset, "starting-table", []);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const table = startingCharts(page).getByRole("region", { name: "dia y region", exact: true });
  await expect(table.getByText("Norte", { exact: true }).first()).toBeVisible();
  await expect(
    startingCharts(page).getByText(es.dataStates.loading.title, { exact: true }),
  ).toHaveCount(0);
});
