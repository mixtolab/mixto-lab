/**
 * A line with its figures over its points (ADR 0335), for the walks of a computer and of a phone:
 * what it is, and what has to be true at any width. The data is made up.
 */
import type { Locator } from "@playwright/test";
import { expect, type Page } from "./fixtures";
import { prepararSeries } from "./series";
import { celda, crearPagina, rutaDe } from "./visor";

const SLUG = "line-figures";
export const TITLE = "By day";
const sum = (name: string) => ({ name, agg: "sum", field: name });
const values = ["costo", "venta", "proyeccion", "margen"];

/** Two lines to look at one at a time; the first, against a goal and against another. */
export async function openLine(page: Page): Promise<Locator> {
  const dataset = await prepararSeries(page);
  const box = { x: 0, y: 0, w: 12, h: 6 };
  await crearPagina(page, dataset, SLUG, [
    {
      id: "line",
      type: "line-chart",
      typeVersion: 6,
      title: TITLE,
      layout: { phone: box, tablet: box, desktop: box },
      options: {
        measures: "single",
        goodWhen: "up",
        names: ["Cost", "Goal", "Other", "Margin"],
        styles: ["solid", "target", "muted", "solid"],
      },
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["dia"],
          measures: values.map(sum),
          sort: [{ field: "dia", direction: "asc" }],
        },
        slots: { axis: ["dia"], values },
      },
    },
  ]);
  await page.goto(rutaDe(SLUG));
  const cell = celda(page, TITLE);
  await expect(cell.getByRole("rowheader", { name: "Cost" })).toBeVisible();
  return cell;
}

/** No figure is cut or goes over the one beside it. */
export async function everyFigureFits(cell: Locator): Promise<void> {
  const cut = await cell.locator("[data-plot-row] td").evaluateAll((all) =>
    all
      // What has no room is only said to a screen reader.
      .filter((one) => one.querySelector(".sr-only") === null)
      .filter((one) => {
        const text = document.createRange();
        text.selectNodeContents(one);
        return text.getBoundingClientRect().width > one.getBoundingClientRect().width;
      })
      .map((one) => one.textContent),
  );
  expect(cut).toEqual([]);
}
