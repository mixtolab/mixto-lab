/**
 * The content of a cell arrives (ADR 0302): the figures count, the line is uncovered, the bars grow
 * and the rows come one after the other. Once on opening, in part when the data change, never for
 * whoever asked for less motion, and without leaving anything behind.
 *
 * What the page does is noted by the page itself, from before it loads: looking at it from outside,
 * in the middle of a movement, would depend on how fast the machine is.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { prepararSeries } from "./series";
import { celda, crearPagina, rutaDe } from "./visor";

const SLUG = "arrives";
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const sum = (name: string) => ({ name, agg: "sum", field: name });
const filters = [{ field: "costo", op: "gte", value: { kind: "variable", name: "least" } }];

const widget = (
  id: string,
  type: string,
  title: string,
  at: ReturnType<typeof box>,
  options: object,
  shape: object,
  slots: object,
) => ({
  id,
  type,
  typeVersion: 1,
  title,
  // On a phone, what goes on the right goes below.
  layout: { phone: box(0, at.x > 0 ? at.y + at.h : at.y, 12, at.h), tablet: at, desktop: at },
  options,
  data: { dataset: "ventas", params: {}, shape: { ...shape, filters }, slots },
});

const total = (id: string, title: string, y: number) =>
  widget(
    id,
    "kpi-card",
    title,
    box(0, y, 12, 2),
    {},
    { measures: [sum("costo")] },
    {
      value: ["costo"],
    },
  );

const WIDGETS = [
  widget(
    "totals",
    "kpi-row",
    "Totals",
    box(0, 0, 12, 1),
    { indicators: [{ label: "Sales" }, { label: "Cost" }] },
    { measures: [sum("venta"), sum("costo")] },
    { values: ["venta", "costo"] },
  ),
  widget(
    "line",
    "line-chart",
    "By day",
    box(0, 1, 6, 3),
    { names: ["Cost"] },
    {
      groupBy: ["dia"],
      measures: [sum("costo")],
      sort: [{ field: "dia", direction: "asc" }],
    },
    { axis: ["dia"], values: ["costo"] },
  ),
  widget(
    "best",
    "ranking-list",
    "By region",
    box(6, 1, 6, 3),
    {},
    {
      groupBy: ["region"],
      measures: [sum("costo")],
      sort: [{ field: "costo", direction: "desc" }],
    },
    { label: ["region"], value: ["costo"] },
  ),
  total("middle", "Further down", 7),
  total("far", "At the end", 20),
];

/** The charts that are drawn as they arrive: standing columns and a heat map. */
const OPENING = [
  widget(
    "columns",
    "bar-chart",
    "Columns",
    box(0, 0, 6, 3),
    { names: ["Cost"] },
    { groupBy: ["dia"], measures: [sum("costo")], sort: [{ field: "dia", direction: "asc" }] },
    { axis: ["dia"], values: ["costo"] },
  ),
  widget(
    "map",
    "heatmap",
    "Map",
    box(6, 0, 6, 3),
    { showValues: true },
    { groupBy: ["dia", "region"], measures: [sum("costo")] },
    { x: ["dia"], y: ["region"], value: ["costo"] },
  ),
];

interface Noted {
  /** Each movement that was asked for: in which cell, of what and for how long. */
  readonly moves: { cell: string; what: string; ms: number }[];
  /** What each figure said on its way, with what the page had written in it at that moment. */
  readonly said: { cell: string; text: string; written: string }[];
}

/** The page notes what moves. */
async function note(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const noted: Noted = { moves: [], said: [] };
    Reflect.set(window, "__noted", noted);
    const cellOf = (one: Element) =>
      one.closest("[data-mx-cell]")?.getAttribute("data-mx-cell") ?? "";
    const { animate } = Element.prototype;
    Element.prototype.animate = function (frames, options) {
      const cell = cellOf(this);
      if (cell !== "" && typeof options === "object") {
        const what = this.getAttribute("data-enter") ?? "content";
        noted.moves.push({ cell, what, ms: Number(options.duration) });
      }
      return animate.call(this, frames, options);
    };
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const text = (target as HTMLElement).dataset.counting;
        if (text === undefined) continue;
        noted.said.push({
          cell: cellOf(target as Element),
          text,
          written: target.textContent ?? "",
        });
      }
    }).observe(document, { subtree: true, attributeFilter: ["data-counting"] });
  });
}

const noted = (page: Page) => page.evaluate(() => Reflect.get(window, "__noted") as Noted);

const forget = (page: Page) =>
  page.evaluate(() => {
    const all = Reflect.get(window, "__noted") as Noted;
    all.moves.length = 0;
    all.said.length = 0;
  });

/** Nothing moves any more, and nothing is left of having moved. */
async function atRest(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const moving = document
          .getAnimations()
          .filter(({ effect }) => {
            const { target } = effect as KeyframeEffect;
            return target?.closest("[data-mx-cell]") && !target.closest("[role=status]");
          })
          .filter(({ playState }) => playState === "running").length;
        return moving + document.querySelectorAll("[data-counting]").length;
      }),
    )
    .toBe(0);
  expect(await page.locator("[data-mx-cell] [data-enter][style]").count()).toBe(0);
}

/**
 * These cells have arrived: they had something to move, and nothing of theirs is moving or waiting to be
 * seen. Before it starts an entrance does not move either, so on a slow machine `atRest` alone would
 * take one that has not begun for finished.
 */
async function arrived(page: Page, ...cells: string[]): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((names) => {
        const { moves } = Reflect.get(window, "__noted") as Noted;
        const left = document.getAnimations().filter(({ playState }) => playState !== "finished");
        return names.filter((name) => {
          const cell = `[data-mx-cell="${name}"]`;
          const waiting = left.some(({ effect }) =>
            (effect as KeyframeEffect).target?.closest(cell),
          );
          const counting = document.querySelector(`${cell} [data-counting]`) !== null;
          return waiting || counting || !moves.some((one) => one.cell === name);
        });
      }, cells),
    )
    .toEqual([]);
  await atRest(page);
}

/**
 * What is painted in the chart, once it stops changing: its canvas or, without one, where each part
 * is and how it looks. Not its picture: two of the same page differ in a dot of a letter.
 */
async function painted(page: Page, title: string): Promise<string> {
  const canvas = celda(page, title).locator("canvas").first();
  const map = celda(page, title).locator("[data-heat-map]");
  await expect(canvas.or(map).first()).toBeVisible();
  const look = async () =>
    (await map.count()) > 0
      ? map.evaluate((drawn) => {
          const from = drawn.getBoundingClientRect();
          const around: Element[] = [];
          for (let one = drawn.parentElement; one !== null; one = one.parentElement)
            around.push(one);
          const looks = (one: Element) => {
            const { opacity, transform, visibility, clipPath, filter } = getComputedStyle(one);
            return [opacity, transform, visibility, clipPath, filter];
          };
          const parts = [drawn, ...drawn.querySelectorAll("*")].map((one) => {
            const { x, y, width, height } = one.getBoundingClientRect();
            const { fill, stroke, color, backgroundColor } = getComputedStyle(one);
            const place = [x - from.x, y - from.y, width, height].map((side) => side.toFixed(1));
            const text = one.childElementCount === 0 ? one.textContent : "";
            return [one.tagName, place, fill, stroke, color, backgroundColor, looks(one), text];
          });
          return JSON.stringify([parts, around.map(looks)]);
        })
      : canvas.evaluate((one) => (one as HTMLCanvasElement).toDataURL());
  let last = "";
  await expect
    .poll(async () => {
      const now = await look();
      const same = now === last;
      last = now;
      return same;
    })
    .toBe(true);
  return last;
}

const whats = ({ moves }: Noted, cell: string) =>
  [...new Set(moves.filter((one) => one.cell === cell).map(({ what }) => what))].sort();

async function publish(page: Page, widgets: readonly object[] = WIDGETS): Promise<void> {
  const dataset = await prepararSeries(page);
  await crearPagina(page, dataset, SLUG, widgets, true, {
    least: { type: "number", label: "Least", default: 0 },
  });
}

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("the figures that wait for their columns to be measured arrive with the line", async ({
  page,
}) => {
  const line = WIDGETS.filter(({ id }) => id === "line");
  await publish(
    page,
    line.map((one) => ({ ...one, typeVersion: 6 })),
  );
  await note(page);
  await page.goto(rutaDe(SLUG));
  await expect(celda(page, "By day").getByRole("rowheader", { name: "Cost" })).toBeVisible();
  await arrived(page, "line");
  expect(whats(await noted(page), "line")).toContain("column");
});

test("on opening, each piece arrives once and nothing is left behind", async ({ page }) => {
  await publish(page);
  await note(page);
  await page.goto(rutaDe(SLUG));
  await expect(celda(page, "By region").getByRole("listitem")).toHaveCount(3);
  await arrived(page, "totals", "best", "line");

  const first = await noted(page);
  expect(whats(first, "totals")).toEqual(["column"]);
  expect(whats(first, "best")).toEqual(["bar", "row"]);
  expect(first.moves.filter(({ cell, what }) => cell === "best" && what === "row")).toHaveLength(3);
  expect(whats(first, "line")).toEqual(["content"]);

  // The figures go up, and while they do the page already has the whole value written.
  const sales = first.said.filter(({ cell }) => cell === "totals");
  expect(sales.length).toBeGreaterThan(4);
  const final = await celda(page, "Totals").getByRole("definition").allTextContents();
  for (const { written } of sales) expect(final.join(" ")).toContain(written);
  expect(new Set(sales.map(({ text }) => text)).size).toBeGreaterThan(2);

  // Drawing again with the same data repeats nothing.
  await forget(page);
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await noted(page)).toEqual({ moves: [], said: [] });
});

test("a piece whose top is all that is seen arrives too, if nobody goes on", async ({ page }) => {
  await publish(page);
  await page.goto(rutaDe(SLUG));
  const best = celda(page, "By region");
  await expect(best.getByRole("listitem")).toHaveCount(3);
  const top = await best.evaluate((one) => one.getBoundingClientRect().top);
  await page.setViewportSize({ width: 1280, height: Math.ceil(top) + 40 });
  await note(page);
  await page.reload();
  await expect(best.getByRole("listitem")).toHaveCount(3);
  await arrived(page, "best");
});

for (const [widgets, titles] of [
  [WIDGETS, ["By day"]],
  [OPENING, ["Columns", "Map"]],
] as const) {
  test(`with and without motion it ends up the same: ${titles.join(", ")}`, async ({ page }) => {
    await publish(page, widgets);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(rutaDe(SLUG));
    const still = new Map<string, string>();
    for (const title of titles) still.set(title, await painted(page, title));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.reload();
    // Halfway through, two looks in a row may see the same: what counts is where it ends.
    for (const title of titles) {
      await expect.poll(async () => (await painted(page, title)) === still.get(title)).toBe(true);
    }
  });
}

test("when the data change, the figures are there at once and only the drawings are redone", async ({
  page,
}) => {
  await publish(page);
  await note(page);
  await page.goto(`${rutaDe(SLUG)}?v.least=9000`);
  await expect(celda(page, "By region").getByRole("listitem")).toHaveCount(3);
  await arrived(page, "totals", "best");
  const before = await celda(page, "Totals").textContent();
  await forget(page);

  await page.getByRole("button", { name: es.viewer.variables.reset, exact: true }).click();
  await expect.poll(() => celda(page, "Totals").textContent()).not.toBe(before);
  await expect(celda(page, "By region").getByRole("listitem")).toHaveCount(3);
  await arrived(page, "best");
  const change = await noted(page);
  // Only of what had already been seen: what comes into view now arrives as on opening.
  expect(change.said.filter(({ cell }) => cell === "totals")).toEqual([]);
  expect(whats(change, "totals")).toEqual([]);
  expect(whats(change, "line")).toEqual([]);
  expect(whats(change, "best")).toEqual(["bar", "row"]);
});

test("a cell further down waits to be seen", async ({ page }) => {
  await publish(page);
  await note(page);
  await page.goto(rutaDe(SLUG));
  await expect(celda(page, "By region").getByRole("listitem")).toHaveCount(3);
  await arrived(page, "totals", "best");
  const far = celda(page, "At the end");
  expect((await noted(page)).said.filter(({ cell }) => cell === "far")).toEqual([]);
  await far.scrollIntoViewIfNeeded();
  await expect
    .poll(async () => (await noted(page)).said.filter(({ cell }) => cell === "far").length)
    .toBeGreaterThan(2);
  await atRest(page);

  // Going back up and down does not play it again.
  await forget(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await far.scrollIntoViewIfNeeded();
  await expect(far.getByText("105")).toBeVisible();
  expect(await noted(page)).toEqual({ moves: [], said: [] });
});

test("with reduced motion nothing travels, grows or counts", async ({ page }) => {
  await publish(page);
  await note(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(rutaDe(SLUG));
  await expect(celda(page, "By region").getByRole("listitem")).toHaveCount(3);
  await arrived(page, "best");
  const { moves, said } = await noted(page);
  expect(said).toEqual([]);
  expect(moves.length).toBeGreaterThan(0);
  expect(moves.filter(({ ms }) => ms > 150)).toEqual([]);
});

test("on printing, everything is in its place, also what was not seen yet", async ({ page }) => {
  await publish(page);
  await note(page);
  await page.goto(rutaDe(SLUG));
  // Their data are in and their entrance is ready: without this there would be nothing to put in place.
  const below = ["line", "middle", "far"];
  await expect
    .poll(async () => {
      const { moves } = await noted(page);
      return below.filter((name) => !moves.some(({ cell }) => cell === name));
    })
    .toEqual([]);
  const { before, after } = await page.evaluate(() => {
    /** The cells with something left to arrive. The shape of one still loading is not an entrance. */
    const left = () => {
      const moving = document
        .getAnimations()
        .filter(({ playState }) => playState !== "finished")
        .map(({ effect }) => (effect as KeyframeEffect).target)
        .filter((target) => target && !target.closest("[role=status]"));
      const names = [...moving, ...document.querySelectorAll("[data-counting]")].map((one) =>
        one?.closest("[data-mx-cell]")?.getAttribute("data-mx-cell"),
      );
      return [...new Set(names.filter((name) => name))];
    };
    const before = left();
    window.dispatchEvent(new Event("beforeprint"));
    return { before, after: left() };
  });
  expect(before).toContain("far");
  expect(after).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("what is below arrives when it is reached", async ({ page }) => {
    await publish(page);
    await note(page);
    await page.goto(rutaDe(SLUG));
    await expect(celda(page, "Totals").getByRole("definition").first()).toBeVisible();
    await arrived(page, "totals");
    expect((await noted(page)).said.some(({ cell }) => cell === "totals")).toBe(true);
    expect((await noted(page)).said.some(({ cell }) => cell === "far")).toBe(false);
    await celda(page, "At the end").scrollIntoViewIfNeeded();
    await expect
      .poll(async () => (await noted(page)).said.some(({ cell }) => cell === "far"))
      .toBe(true);
    await atRest(page);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide).toBe(390);
  });
});
