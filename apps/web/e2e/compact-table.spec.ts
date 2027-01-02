/**
 * The compact table in the viewer (ADR 0450): many low rows, whole names, and everything that is done
 * with the mouse is also done with the keyboard. With 100,000 rows only those in sight are drawn, so
 * the focus has to get to rows that are not there yet, and stay when the one that has it goes.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararVentas } from "./indicadores";
import {
  ALIGNED_TABLES,
  COMPARED_TABLE,
  FILAS_GRANDE,
  fuenteDeTablas,
  WIDGETS_TABLAS,
  zona,
} from "./tablas";
import { celda, crearPagina } from "./visor";

const facts = es.widgets.table.facts;

test.beforeEach(async () => {
  await resetInstallation();
});

/** The tables of the other walkthroughs, as a new one is. */
async function openPage(page: Page) {
  const dataset = await prepararVentas(page);
  const big = WIDGETS_TABLAS.find(({ id }) => id === "grande");
  await crearPagina(page, dataset, "compact", [
    {
      ...COMPARED_TABLE,
      typeVersion: 9,
      options: { columns: [{ label: "Día" }, { label: "Venta" }] },
    },
    { ...big, typeVersion: 9 },
  ]);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/compact`);
  await expect(celda(page, "Cien mil filas").locator("tr[data-row]").first()).toBeVisible();
}

const rowHeight = (page: Page, title: string) =>
  celda(page, title)
    .locator("tr[data-row]")
    .first()
    .evaluate((row) => row.getBoundingClientRect().height);

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("says of a figure what it was and its place, and sorts by how much it changed", async ({
    page,
  }) => {
    await openPage(page);
    expect(await rowHeight(page, "Venta comparada")).toBeCloseTo(28, 1);
    const table = celda(page, "Venta comparada");
    const card = page.locator("[data-table-card]");
    await table.locator('tr[data-row="1"] [data-at="1"]').first().hover();
    for (const fact of [facts.before, facts.change, facts.rank, facts.median]) {
      await expect(card).toContainText(fact);
    }
    // It leaves with the pointer.
    await table.getByRole("heading").hover();
    await expect(card).toHaveCount(0);

    const byChange = table.locator('button[data-sort="change"]');
    await byChange.click();
    const sorted = table.locator('th[aria-sort="descending"], th[aria-sort="ascending"]');
    await expect(sorted).toHaveAttribute("aria-sort", "descending");
    await expect(table.locator("tr[data-row]").first()).toHaveAttribute("data-row", "4");
    await byChange.click();
    await expect(table.locator("tr[data-row]").first()).toHaveAttribute("data-row", "0");
    // The third one gives back the order of the page.
    await byChange.click();
    await expect(sorted).toHaveCount(0);
  });

  test("a row opens and closes with the keyboard, and the keys get to the last of 100,000", async ({
    page,
  }) => {
    await openPage(page);
    const area = zona(page, "Cien mil filas");
    const focused = (place: number) =>
      area.locator(`tr[data-row="${place - 1}"] [data-name]:focus`);
    expect(await area.locator("tr[data-row]").count()).toBeLessThan(150);

    await area.locator('tr[data-row="0"] [data-name]').focus();
    await page.keyboard.press("ArrowDown");
    await expect(focused(2)).toBeInViewport();
    await page.keyboard.press("End");
    await expect(focused(FILAS_GRANDE)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("ArrowUp");
    await expect(focused(FILAS_GRANDE - 1)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Home");
    await expect(focused(1)).toBeInViewport({ ratio: 1 });
    // What names its columns stays in sight too.
    await expect(area.getByRole("button", { name: "Venta", exact: true })).toBeInViewport();

    await page.keyboard.press("Enter");
    await expect(focused(1)).toHaveAttribute("aria-expanded", "true");
    await expect(area.locator("tr[data-detail]").first()).toBeVisible();
    // The next one is a row, and not what has just been opened.
    await page.keyboard.press("ArrowDown");
    await expect(focused(2)).toBeVisible();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(area.locator("tr[data-detail]")).toHaveCount(0);

    // Scrolling takes away the row with the focus: the table keeps it, and the keys go on.
    await area.hover();
    await page.mouse.wheel(0, 20_000);
    await expect(area.locator('tr[data-row="0"]')).toHaveCount(0);
    await expect(area).toBeFocused();
  });
});

test("nothing a row carries makes it taller than it says, in any look", async ({ page }) => {
  const dataset = await prepararVentas(page);
  const big = WIDGETS_TABLAS.find(({ id }) => id === "grande");
  const marks = ["tile", "avatar", "square"].map((display) => ({ display }));
  const ways = ["compact", "lines", "plain"].flatMap((look) =>
    ["auto", "tight", "loose"].map((rowSpace) => ({ look, rowSpace })),
  );
  for (const [at, way] of ways.entries()) {
    const slug = `row-${at}`;
    await crearPagina(page, dataset, slug, [
      { ...big, typeVersion: 9, options: { ...way, selectable: true, columns: marks } },
    ]);
  }
  await fuenteDeTablas(page);
  for (const [at, way] of ways.entries()) {
    await page.goto(`/w/${ESPACIO.direccion}/p/row-${at}`);
    await expect(celda(page, "Cien mil filas").locator("tr[data-row]").first()).toBeVisible();
    const { said, drawn } = await zona(page, "Cien mil filas").evaluate((section) => {
      const ruler = document.createElement("div");
      ruler.className = "h-(--mx-table-row-height)";
      section.append(ruler);
      const said = ruler.getBoundingClientRect().height;
      ruler.remove();
      const rows = [...section.querySelectorAll("tr[data-row]")];
      return { said, drawn: rows.map((row) => row.getBoundingClientRect().height) };
    });
    expect(said).toBeGreaterThan(0);
    for (const height of drawn) {
      expect(height, `${way.look}, ${way.rowSpace}`).toBeCloseTo(said, 1);
    }
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("its rows are as tall as a finger needs, and only the table moves sideways", async ({
    page,
  }) => {
    await openPage(page);
    expect(await rowHeight(page, "Venta comparada")).toBeCloseTo(36, 1);
    await sinDesbordeHorizontal(page, "compact");
    const table = celda(page, "Venta comparada");
    await table.locator('tr[data-row="0"] [data-name]').tap();
    // Under it go its columns, one in each line.
    await expect(table.locator('tr[data-detail="column"]')).toHaveCount(1);
    await sinDesbordeHorizontal(page, "compact, with a row open");
  });
});

/**
 * Where the figures and the changes of a table end, and where its bars start, each place once. And how many
 * changes are not at the height of their figure.
 */
const places = (table: Locator) =>
  table.evaluate((section) => {
    const figures = new Set<number>();
    const changes = new Set<number>();
    const bars = new Set<number>();
    let crooked = 0;
    for (const row of section.querySelectorAll("tr[data-row], tr[data-total]")) {
      let middle = 0;
      const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        const text = node.textContent?.trim() ?? "";
        if (!/^[+-]?[\d.]+(,\d+)?(\s?%)?$/.test(text) || node.parentElement?.closest(".sr-only"))
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const { top, bottom, right } = range.getBoundingClientRect();
        if (text.endsWith("%")) {
          changes.add(Math.round(right));
          if (Math.abs((top + bottom) / 2 - middle) > 0.75) crooked += 1;
        } else {
          figures.add(Math.round(right));
          middle = (top + bottom) / 2;
        }
      }
      for (const bar of row.querySelectorAll("svg[data-share]")) {
        bars.add(Math.round(bar.getBoundingClientRect().left));
      }
    }
    return { figures: figures.size, changes: changes.size, bars: bars.size, crooked };
  });

test("the figures, the bars and the changes of a column go one under the other, and in its total, in any look", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1600 });
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "aligned", ALIGNED_TABLES);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/aligned`);
  for (const { title } of ALIGNED_TABLES) {
    const table = celda(page, title);
    await expect(table.locator("tr[data-row]")).toHaveCount(5);
    expect(await places(table), title).toEqual({
      figures: 1,
      changes: 1,
      bars: 1,
      crooked: 0,
    });
    // The total is one of them: it says how much the whole changed.
    await expect(table.locator("tr[data-total]")).toContainText("+12,5");
  }
});
