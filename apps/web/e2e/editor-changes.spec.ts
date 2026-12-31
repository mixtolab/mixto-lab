/**
 * Before publishing, the editor says what would change against the published page (ADR 0353).
 * Everything is made up.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { publicarVentas } from "./modelos";

const FUENTE = { nombre: "recorrido_changes", clave: "clave-inventada-changes-4" };

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

const label = (text: string, name: string) => text.replace("{name}", name);

test("what would be published is listed against the published page", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  const api = `/api/w/${ESPACIO.direccion}`;
  const list = await page.request.get(`${api}/datasets`);
  const sales = ((await list.json()) as { id: string; name: string }[]).find(
    (one) => one.name === "Ventas",
  );
  if (sales === undefined) throw new Error("no dataset");
  const box = { x: 0, y: 0, w: 12, h: 3 };
  const created = await page.request.post(`${api}/pages`, {
    data: {
      name: "Changes",
      slug: "changes",
      document: {
        schemaVersion: 3,
        title: "Changes",
        datasets: { sales: { id: sales.id } },
        models: {},
        variables: {},
        widgets: [
          {
            id: "first",
            type: "table",
            typeVersion: 1,
            title: "First",
            layout: { phone: box, tablet: box, desktop: box },
            options: {},
            data: {
              dataset: "sales",
              params: {},
              shape: {
                groupBy: ["tienda"],
                measures: [{ name: "total", agg: "sum", field: "monto" }],
              },
              slots: { columns: ["tienda", "total"] },
            },
          },
        ],
      },
    },
  });
  const body = (await created.json()) as { page: { id: string } };
  expect(created.status(), JSON.stringify(body)).toBe(201);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${body.page.id}`);

  const changes = page.getByRole("button", { name: es.pages.changes.button, exact: true });
  const panel = page.getByRole("region", {
    name: es.pages.changes.title.replace("{number}", "1"),
  });
  const publish = page.getByRole("button", { name: es.pages.editor.publish, exact: true });
  // Never published: there is nothing to compare with.
  await expect(publish).toBeEnabled();
  await expect(changes).toBeHidden();
  await publish.click();
  await expect(page.getByText(es.pages.editor.published)).toBeVisible();
  await expect(changes).toBeHidden();

  await page.getByRole("button", { name: label(es.viewer.configure, "First") }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: label(es.pages.arrange.resize, "First") }).focus();
  await page.keyboard.press("ArrowLeft");
  await changes.click();
  const moved = es.pages.changes.widget.changed
    .replace("{name}", "First")
    .replace("{parts}", es.pages.changes.parts.place);
  await expect(panel.getByText(moved)).toBeVisible();
  await expect(panel.getByText(es.pages.changes.unsaved)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("changes.png"), scale: "css" });

  // Saved, it is still what publishing would change; published, there is nothing left.
  await page.getByRole("button", { name: es.pages.editor.save, exact: true }).click();
  await expect(page.getByText(es.pages.editor.saved)).toBeVisible();
  await expect(panel.getByText(moved)).toBeVisible();
  await expect(panel.getByText(es.pages.changes.unsaved)).toBeHidden();
  await publish.click();
  await expect(page.getByText(es.pages.editor.published)).toBeVisible();
  await expect(changes).toBeHidden();
  await expect(panel).toBeHidden();
});
