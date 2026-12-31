/** On a phone, a line puts days together or goes back to its axis: no figure is cut (ADR 0339). */
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { everyFigureFits, openLine } from "./line-figures";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.beforeEach(async () => {
  await resetInstallation();
});

test("the days go together so that their figures fit", async ({ page }) => {
  const cell = await openLine(page);
  const figures = cell.locator('[data-plot-row="values:0"] td');
  expect(await figures.count()).toBeLessThan(12);
  // All the days are in some column: 6.000 + 500 each day, twelve days.
  const added = await figures.evaluateAll((all) =>
    all.reduce((sum, one) => sum + Number((one.textContent ?? "").replace(/\D/g, "")), 0),
  );
  expect(added).toBe(105_000);
  await everyFigureFits(cell);
  await sinDesbordeHorizontal(page, "line figures");
});
