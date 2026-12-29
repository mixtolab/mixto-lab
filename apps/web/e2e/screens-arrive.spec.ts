/**
 * The screens of the app arrive and the interface answers (ADR 0305): the blocks of a screen and the
 * lines of its lists come once on opening it, never on searching in it; the mark of what is chosen
 * slides; and a menu is born from its button. Nothing of that for whoever asked for less motion.
 *
 * As in `entrance.spec.ts`, the page itself notes what moves, from before it loads.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

interface Move {
  /** Its mark, or the piece of itself that moves (`::before`). */
  readonly what: string;
  readonly ends: number;
}

async function note(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const moves: Move[] = [];
    Reflect.set(window, "__moves", moves);
    const { animate } = Element.prototype;
    Element.prototype.animate = function (frames, options) {
      if (typeof options === "object") {
        moves.push({
          what: options.pseudoElement ?? this.getAttribute("data-enter") ?? "other",
          ends: Number(options.duration) + (options.delay ?? 0),
        });
      }
      return animate.call(this, frames, options);
    };
  });
}

const movesOf = (page: Page) => page.evaluate(() => Reflect.get(window, "__moves") as Move[]);
const forget = (page: Page) =>
  page.evaluate(() => {
    (Reflect.get(window, "__moves") as Move[]).length = 0;
  });
const go = (page: Page, name: string) =>
  page.locator("aside nav").getByRole("link", { name, exact: true }).click();

async function open(page: Page): Promise<void> {
  const dataset = await prepararSeries(page);
  await crearPagina(page, dataset, "one", [], true);
  await crearPagina(page, dataset, "two", [], true);
  await note(page);
}

test.use({ viewport: { width: 1280, height: 800 } });
test.beforeEach(async () => {
  await resetInstallation();
});

test("a screen arrives once on opening it, and searching in it moves nothing", async ({ page }) => {
  await open(page);
  await page.goto(`/w/${ESPACIO.direccion}`);
  await go(page, es.nav.pages);
  await expect(page.locator('main tr[data-enter="row"]')).toHaveCount(2);
  await expect.poll(async () => (await movesOf(page)).length).toBeGreaterThan(0);
  const moves = await movesOf(page);
  expect(moves.filter(({ what }) => what === "row")).toHaveLength(2);
  expect(moves.filter(({ what }) => what === "panel").length).toBeGreaterThan(1);
  expect(Math.max(...moves.map(({ ends }) => ends))).toBeLessThan(1000);

  await forget(page);
  await page.getByRole("searchbox").first().fill("two");
  await expect(page.locator('main tr[data-enter="row"]')).toHaveCount(1);
  expect(await movesOf(page)).toEqual([]);
  expect(await page.locator("main [data-enter][style]").count()).toBe(0);
});

test("the mark of the chosen section slides from the one before", async ({ page }) => {
  await open(page);
  await page.goto(`/w/${ESPACIO.direccion}`);
  await go(page, es.nav.pages);
  await expect(page).toHaveURL(/pages$/);
  await expect
    .poll(async () => (await movesOf(page)).filter(({ what }) => what === "::before").length)
    .toBe(1);
});

test("with reduced motion nothing slides and a screen only fades in", async ({ page }) => {
  await open(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/w/${ESPACIO.direccion}`);
  await go(page, es.nav.pages);
  await expect(page.locator('main tr[data-enter="row"]')).toHaveCount(2);
  const moves = await movesOf(page);
  expect(moves.filter(({ what }) => what !== "panel")).toEqual([]);
  expect(moves.filter(({ ends }) => ends > 150)).toEqual([]);
});
