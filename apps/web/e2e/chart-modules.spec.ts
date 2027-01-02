/**
 * The chart library is downloaded by parts (ADR 0350): a page with one line chart does not bring the
 * code of the other chart types, and what it brings in all stays under a budget.
 */
import { gzipSync } from "node:zlib";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { crearPagina, prepararDataset, rutaDe } from "./visor";

test.beforeEach(async () => {
  await resetInstallation();
});

/**
 * All the script of the page, compressed, in kB. On the day it was set the page took 461 kB, 526 kB
 * with the checks of the documents, and some 50 kB more with the whole chart library: the margin is
 * for the rest of the app to grow.
 */
const BUDGET_KB = 485;

/** The name each series type registers in the library, which survives minification. */
const OF_OTHER_TYPES = [
  "series.boxplot",
  "series.funnel",
  "series.heatmap",
  "series.pie",
  "series.radar",
  "series.sankey",
  "series.tree",
  "series.treemap",
];

/** What only who writes or saves a document needs: a name of the library of the checks (ADR 0475). */
const OF_THE_CHECKS = "ZodISODateTime";

async function publishedLine(page: Page) {
  const dataset = await prepararDataset(page);
  const box = { x: 0, y: 0, w: 12, h: 3 };
  await crearPagina(page, dataset, "one-line", [
    {
      id: "line",
      type: "line-chart",
      typeVersion: 6,
      title: "Sales by store",
      layout: { phone: box, tablet: box, desktop: box },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["tienda"],
          measures: [{ name: "venta", agg: "sum", field: "venta" }],
          sort: [{ field: "tienda", direction: "asc" }],
        },
        slots: { axis: ["tienda"], values: ["venta"] },
      },
    },
  ]);
}

test("a page with one line chart downloads only what a line takes", async ({ page }) => {
  await publishedLine(page);
  const scripts: string[] = [];
  const bodies: Promise<void>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() !== "script") return;
    bodies.push(response.body().then((body) => void scripts.push(body.toString("utf8"))));
  });
  await page.goto(rutaDe("one-line"));
  const chart = page.getByRole("region", { name: "Sales by store" });
  await expect(chart.locator("canvas").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await Promise.all(bodies);

  // What is looked at is the right thing: the line did arrive.
  const all = scripts.join("\n");
  expect(all).toContain("series.line");
  expect(OF_OTHER_TYPES.filter((name) => all.includes(`"${name}"`))).toEqual([]);
  expect(all).not.toContain(OF_THE_CHECKS);
  const compressed = scripts.reduce((sum, script) => sum + gzipSync(script).length, 0);
  console.log(
    `script of the page: ${(compressed / 1000).toFixed(1)} kB in ${scripts.length} files`,
  );
  expect(compressed / 1000).toBeLessThan(BUDGET_KB);
});
