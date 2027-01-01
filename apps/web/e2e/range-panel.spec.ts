/**
 * A figure in its range is set up on screen (ADR 0376): from where each zone goes, what it is called
 * and what it means to be in it; what is said of it is seen at once, and stays. One made before keeps
 * its bullet, with its ranges as zones that are changed there too.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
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
const w = es.widgets.bulletChart;

const ZONES = [
  { name: "Normal", is: "good" },
  { name: "Alto", from: 8000, is: "watch" },
  { name: "Crítico", from: 10_000, is: "bad" },
];

/** What each of twelve days cost: from 6,000 to 11,500, 500 more each day. */
async function openEditor(
  page: Page,
  {
    by = "dia",
    options = {},
    typeVersion = 2,
  }: { by?: string | null; options?: object; typeVersion?: number },
) {
  const dataset = await prepararSeries(page);
  const box = { x: 0, y: 0, w: 12, h: 6 };
  const { pageId } = await crearPagina(page, dataset, "range", [
    {
      id: "range",
      type: "bullet-chart",
      typeVersion,
      title: "Cost",
      layout: { phone: box, tablet: { ...box, w: 8 }, desktop: box },
      options,
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          ...(by === null ? {} : { groupBy: [by], sort: [{ field: by, direction: "asc" }] }),
          measures: [{ name: "costo", agg: "sum", field: "costo" }],
        },
        slots: {
          value: ["costo"],
          ...(by === "dia" ? { axis: [by] } : by === null ? {} : { label: [by] }),
        },
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const range = page
    .getByRole("region", { name: editor.previewLabel })
    .getByRole("region", { name: "Cost" });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Cost") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  const panel = page.getByRole("region", { name: t.label.replace("{name}", "En su rango") });
  await expect(panel).toBeVisible();
  // Nothing of it is left in the code.
  await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
  return { range, panel };
}

async function openSection(panel: Locator, name: string) {
  const section = panel.getByRole("button", { name, exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
}

test("its zones are written on the page, and what they say of the figure is seen at once and stays", async ({
  page,
}) => {
  const { range, panel } = await openEditor(page, {});
  await expect(range.getByText(w.noRange, { exact: true })).toBeVisible();

  const zones = panel.getByRole("group", { name: "Los tramos, del más bajo al más alto" });
  const section = panel.getByRole("button", { name: "Tramos", exact: true });
  if ((await section.getAttribute("aria-expanded")) === "false") await section.click();
  const add = async (at: number, name: string, from: string | null, is: string) => {
    await panel.getByRole("button", { name: "Agregar un tramo", exact: true }).click();
    const zone = zones.nth(at);
    await zone.getByRole("textbox", { name: "Nombre", exact: true }).fill(name);
    if (from !== null) await zone.getByRole("textbox", { name: "Desde", exact: true }).fill(from);
    await zone
      .getByRole("combobox", { name: "Estar ahí", exact: true })
      .selectOption({ label: is });
  };
  await add(0, "Normal", null, "Está bien");
  await add(1, "Alto", "8000", "Hay que mirarlo");
  await add(2, "Crítico", "10000", "Está mal");

  // 11,500 on the last day: 3,500 over what is normal, since eight days ago.
  await expect(range.getByText(w.noRange, { exact: true })).toHaveCount(0);
  await expect(range.getByText("11.500: Crítico.")).toBeAttached();
  await expect(range.getByText("Bajar 3500", { exact: true })).toBeVisible();
  await expect(range.getByText("fuera hace 8 días", { exact: true })).toBeVisible();
  await expect(range.getByText("8 de 12", { exact: true })).toBeVisible();

  await openSection(panel, "Dibujo");
  await panel
    .getByRole("combobox", { name: "Forma", exact: true })
    .selectOption({ label: "En una escala, con el último valor" });
  await expect(range.getByText("8 de 12 fuera", { exact: true })).toBeVisible();
  await expect(range.getByRole("table")).toHaveCount(0);

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(range.getByText("8 de 12 fuera", { exact: true })).toBeVisible();
  await expect(range.getByText("Bajar 3500", { exact: true })).toBeVisible();
});

test("those out of it are marked, and pointing at a date says how far it was, inside its card", async ({
  page,
}) => {
  const { range } = await openEditor(page, { options: { zones: ZONES } });
  const out = range.getByRole("button", { name: /8 de 12/ });
  await out.click();
  await expect(out).toHaveAttribute("aria-pressed", "true");

  const drawing = range.locator("[data-plot-drawing]");
  const box = await drawing.boundingBox();
  await drawing.hover({ position: { x: (box?.width ?? 0) - 30, y: (box?.height ?? 0) / 2 } });
  const over = range.getByText(w.overLimit, { exact: true });
  await expect(over).toBeVisible();
  const [said, around] = [await over.boundingBox(), await range.boundingBox()];
  expect((said?.x ?? 0) + (said?.width ?? 0)).toBeLessThanOrEqual(
    (around?.x ?? 0) + (around?.width ?? 0),
  );
});

test("with a name per row each one goes on its line, and only those out of it if asked", async ({
  page,
}) => {
  const { range, panel } = await openEditor(page, {
    by: "region",
    options: {
      zones: [
        { name: "Normal", is: "good" },
        { name: "Alto", from: 34_000, is: "watch" },
      ],
    },
  });
  const names = range.locator("tbody").getByRole("rowheader");
  // 37,000 and 35,000 are out of it; 33,000 is not.
  await expect(names).toHaveText(["Centro", "Sur", "Norte"]);
  await expect(range.getByText("2 de 3", { exact: true })).toBeVisible();
  await names.first().hover();
  await expect(range.locator("[data-range-card]")).toContainText(w.overLimit);

  await openSection(panel, "Si hay varios nombres");
  await panel
    .getByRole("combobox", { name: "Se ven", exact: true })
    .selectOption({ label: "Solo los que están fuera" });
  await expect(names).toHaveText(["Centro", "Sur"]);
});

test("one made before keeps its bullet, and its ranges are zones that are changed on the page", async ({
  page,
}) => {
  const { range, panel } = await openEditor(page, {
    by: null,
    options: { ranges: [80_000, 100_000, 120_000], goal: 110_000 },
    typeVersion: 1,
  });
  // 105,000 of the whole: the same words and the same scale it had.
  await expect(range.getByRole("img")).toHaveAccessibleName(
    /en una escala de 0 a 120\.000\. Meta: 110\.000\. Rangos hasta 80\.000, 100\.000 y 120\.000\.$/,
  );
  const from = panel.getByRole("textbox", { name: "Desde", exact: true });
  const section = panel.getByRole("button", { name: "Tramos", exact: true });
  if ((await section.getAttribute("aria-expanded")) === "false") await section.click();
  await expect(from).toHaveCount(3);
  await from.nth(1).fill("90000");
  await expect(range.getByRole("img")).toHaveAccessibleName(/Rangos hasta 90\.000/);

  await openSection(panel, "Dibujo");
  await panel
    .getByRole("combobox", { name: "Forma", exact: true })
    .selectOption({ label: "Según los datos y el ancho" });
  await expect(range.getByText(`105.000: ${w.good}.`)).toBeAttached();
});
