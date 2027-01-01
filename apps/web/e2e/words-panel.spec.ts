/**
 * The highlighted number and the findings are configured on the page (ADR 0380): the text under the
 * figure keeps its lines, the findings change how they are said and how a name looks, and all of it
 * stays when it is saved.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { openTool } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
const editor = es.pages.editor;

const box = (x: number) => ({ x, y: 0, w: 6, h: 4 });
const widget = (id: string, type: string, title: string, x: number, data: object) => ({
  id,
  type,
  typeVersion: 1,
  title,
  layout: { phone: box(x), tablet: box(x), desktop: box(x) },
  options: {},
  data: { dataset: "ventas", params: {}, ...data },
});
const sum = (field: string) => ({ name: field, agg: "sum", field });

test("the text of a figure and what the findings say are written on the page", async ({ page }) => {
  const dataset = await prepararSeries(page);
  const { pageId } = await crearPagina(page, dataset, "words", [
    widget("figure", "highlight-number", "Sales", 0, {
      shape: { measures: [sum("venta")] },
      slots: { value: ["venta"] },
    }),
    widget("facts", "findings", "Places", 6, {
      shape: {
        groupBy: ["region", "dia"],
        measures: [sum("venta"), sum("costo")],
        sort: [{ field: "dia", direction: "asc" }],
      },
      slots: { member: ["region"], axis: ["dia"], value: ["venta"], goal: ["costo"] },
    }),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const preview = page.getByRole("region", { name: editor.previewLabel });
  const chart = (title: string) => preview.getByRole("region", { name: title, exact: true });
  const configure = async (title: string, type: string) => {
    await page
      .getByRole("button", { name: es.viewer.configure.replace("{name}", title) })
      .press("Enter");
    await openTool(page, es.pages.strip.look);
    const panel = page.getByRole("region", { name: t.label.replace("{name}", type) });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
    return panel;
  };

  let panel = await configure("Sales", "Número destacado con texto");
  await panel.getByRole("button", { name: "Texto", exact: true }).click();
  const text = panel.getByRole("textbox", { name: "Bajo la cifra", exact: true });
  await expect(text).toHaveAttribute("placeholder", "Solo la cifra");
  await text.fill("Ventas del mes");
  await text.press("Enter");
  await text.pressSequentially("en tres lugares");
  await expect(text).toHaveValue("Ventas del mes\nen tres lugares");
  // Both lines are seen as two, and not joined in one.
  const under = chart("Sales").getByText("Ventas del mes");
  await expect(under).toHaveText("Ventas del mes\nen tres lugares", { useInnerText: true });
  await page.screenshot({ path: test.info().outputPath("figure.png") });

  const facts = chart("Places");
  await expect(facts.getByRole("listitem").first()).toBeVisible();
  panel = await configure("Places", "Lo que pasó");
  await panel.getByRole("button", { name: "Ícono y color de un nombre", exact: true }).click();
  await panel.getByRole("button", { name: "Agregar un nombre", exact: true }).click();
  await panel.getByRole("textbox", { name: "Nombre, como viene" }).fill("Centro");
  await panel.getByRole("combobox", { name: "Ícono", exact: true }).selectOption({ label: "Sol" });
  await expect(
    facts.getByRole("listitem").filter({ hasText: "Centro" }).locator("svg"),
  ).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("facts.png") });

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(chart("Sales").getByText("Ventas del mes")).toHaveText(
    "Ventas del mes\nen tres lugares",
    { useInnerText: true },
  );
  await expect(
    chart("Places").getByRole("listitem").filter({ hasText: "Centro" }).locator("svg"),
  ).toHaveCount(1);

  // One sentence about all draws no list, and offers what only it uses.
  panel = await configure("Places", "Lo que pasó");
  await panel.getByRole("button", { name: "Qué se dice", exact: true }).click();
  await expect(panel.getByRole("combobox", { name: "Abreviar", exact: true })).toHaveCount(0);
  await panel
    .getByRole("combobox", { name: "Cómo se dice", exact: true })
    .selectOption({ label: "Una frase sobre todos" });
  await expect(panel.getByRole("combobox", { name: "Abreviar", exact: true })).toHaveCount(1);
  await expect(panel.getByRole("combobox", { name: "Líneas, como máximo" })).toHaveCount(0);
  await expect(chart("Places").getByRole("listitem")).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Ícono y color de un nombre", exact: true }),
  ).toHaveCount(0);
});
