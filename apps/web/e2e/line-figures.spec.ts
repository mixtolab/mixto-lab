/** Whoever looks at a line chooses what it is compared with and which one is seen (ADR 0339). */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { everyFigureFits, openLine } from "./line-figures";

const t = es.widgets.lineChart;

test.use({ viewport: { width: 1280, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

/** What is painted, once it stops changing. */
async function painted(cell: Locator): Promise<string> {
  let last = "";
  await expect
    .poll(async () => {
      const now = await cell
        .locator("canvas")
        .first()
        .evaluate((one) => (one as HTMLCanvasElement).toDataURL());
      const same = now === last;
      last = now;
      return same;
    })
    .toBe(true);
  return last;
}

test("each day has its figure, and a comparison and a measure are chosen", async ({ page }) => {
  const cell = await openLine(page);
  const row = (name: string) =>
    cell.getByRole("row").filter({ has: page.getByRole("rowheader", { name }) });
  await expect(row("Cost").getByRole("cell")).toHaveCount(12);
  await expect(row("Cost").getByRole("cell").last()).toHaveText("11.500");
  await everyFigureFits(cell);

  const against = (name: string) => cell.getByRole("button", { name, pressed: true });
  const versus = (name: string) =>
    t.drawContrast.replace("{name}", es.widgets.shared.versus.replace("{value}", name));
  await expect(against(versus("Goal"))).toBeVisible();
  // The goal stops on the ninth day: from there on there is nothing to say, and it is said.
  await expect(row(versus("Goal")).getByRole("cell").last()).toHaveText("–");
  const [partial = ""] = es.widgets.figures.partial.split(":");
  await expect(cell.getByText(partial)).toBeVisible();

  const withGoal = await painted(cell);
  await cell.getByRole("button", { name: versus("Other") }).press("Enter");
  await expect(against(versus("Other"))).toBeVisible();
  await expect(against(versus("Goal"))).toHaveCount(0);
  expect(await painted(cell)).not.toBe(withGoal);

  await cell.getByRole("button", { name: /^Margin/ }).click();
  await expect(row("Margin").getByRole("cell").last()).toHaveText("31");
  // What was compared with the other one is not of this one.
  await expect(cell.getByRole("button", { name: versus("Goal") })).toHaveCount(0);
});

test("pointing at a day says it whole, beside its column", async ({ page }) => {
  const cell = await openLine(page);
  await painted(cell);
  const card = cell.locator("[data-plot-card]");
  await expect(card).toHaveCount(0);
  const [plot, column] = await Promise.all([
    cell.locator("canvas").first().boundingBox(),
    cell.getByRole("columnheader").nth(4).boundingBox(),
  ]);
  if (!plot || !column) throw new Error("nothing is drawn");
  const x = column.x + column.width / 2;
  await page.mouse.move(x - 3, plot.y + plot.height / 2);
  await page.mouse.move(x, plot.y + plot.height / 2);
  await expect(card).toContainText("5 de marzo de 2026");
  // It says the same as its column, written the same way.
  const figure = cell.locator('[data-plot-row="values:0"] td').nth(4);
  await expect(card).toContainText((await figure.textContent()) ?? "no figure");
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);
});
