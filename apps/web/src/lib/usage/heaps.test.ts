import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { HEAPS_HEIGHT, heaps, LINE, shortened, TAG_HEIGHT, textWidth, written } from "./heaps";
import type { UsedPage } from "./page-usage";

const page = (
  id: number,
  opens: number,
  daysAgo: number | null,
  name = `Page ${id}`,
): UsedPage => ({
  id: String(id),
  name,
  slug: `page-${id}`,
  folder: null,
  icon: null,
  maker: null,
  opens,
  people: 1,
  readyMs: null,
  daysAgo,
  lastOpenedAt: null,
  publishedAt: null,
});

/** Few pages, many, one opened a thousand times more than the rest, and nothing opened yet. */
const SPACES: Record<string, UsedPage[]> = {
  nothing: [],
  one: [page(1, 1, 0)],
  common: Array.from({ length: 64 }, (_, i) =>
    i < 45
      ? page(i, Math.ceil(1400 / (i + 1)), [0, 0, 0, 1, 5, 20][i % 6] ?? 0)
      : page(i, 0, [40, 100, 300, null][i % 4] ?? null),
  ),
  lopsided: [page(0, 90_000, 0), ...Array.from({ length: 30 }, (_, i) => page(i + 1, 3, i))],
  "just counting": Array.from({ length: 60 }, (_, i) => page(i, 0, null)),
  many: Array.from({ length: 500 }, (_, i) =>
    page(i, i < 300 ? 1 + ((i * 37) % 900) : 0, i < 300 ? i % 31 : i % 2 ? 60 : null),
  ),
};

describe("the heaps of pages", () => {
  for (const [name, pages] of Object.entries(SPACES)) {
    for (const width of [860, 1160, 1700]) {
      it(`${name}, ${width} wide: every page is there, whole and on its own`, () => {
        const { circles, tags, groups } = heaps(pages, name.startsWith("just") ? 3 : 300, width);
        const ids = [...circles, ...tags].map((mark) => mark.page.id).sort();
        expect(ids).toEqual(pages.map(({ id }) => id).sort());
        expect(groups.reduce((sum, { count }) => sum + count, 0)).toBe(pages.length);
        const last = groups.at(-1);
        expect((last?.x ?? 0) + (last?.width ?? 0)).toBeCloseTo(width, 3);
        for (const { x, y, r } of circles) {
          expect(x - r).toBeGreaterThanOrEqual(0);
          expect(x + r).toBeLessThanOrEqual(width);
          expect(y - r).toBeGreaterThanOrEqual(0);
          expect(y + r).toBeLessThanOrEqual(HEAPS_HEIGHT);
        }
        for (const { x, y, width: wide } of tags) {
          expect(x + wide).toBeLessThanOrEqual(width);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y + TAG_HEIGHT).toBeLessThanOrEqual(HEAPS_HEIGHT);
        }
        let over = 0;
        circles.forEach((a, i) => {
          for (const b of circles.slice(i + 1)) {
            if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r - 0.01) over += 1;
          }
        });
        expect(over).toBe(0);
      });
    }
  }

  it("a page opened four times as often has four times the area", () => {
    const { circles } = heaps([page(1, 400, 0), page(2, 100, 0)], 300, 1160);
    const [big, small] = [...circles].sort((a, b) => b.r - a.r);
    expect((big?.r ?? 0) / (small?.r ?? 1)).toBeCloseTo(2, 5);
  });

  it("has no group from before the openings were counted", () => {
    const ids = (days: number) => heaps([page(1, 2, 0)], days, 1160).groups.map(({ id }) => id);
    expect(ids(0)).toEqual(["today", "never"]);
    expect(ids(3)).toEqual(["today", "yesterday", "week", "never"]);
    expect(ids(8)).toContain("month");
    expect(ids(180)).not.toContain("older");
    expect(ids(181)).toHaveLength(8);
  });

  it("leaves room for the name of every group", () => {
    for (const pages of Object.values(SPACES)) {
      for (const { id, width } of heaps(pages, 300, 860).groups) {
        for (const name of [es.usage.groups[id], en.usage.groups[id]]) {
          expect(width, name).toBeGreaterThan(10 + textWidth(name, 12));
        }
      }
    }
  });

  it("on a small laptop, what is used keeps most of its size", () => {
    // Most of what is used was opened today, and a third of the pages are left behind.
    const last = [...Array(31).fill(0), ...Array(5).fill(1), ...Array(6).fill(4), 9, 15, 20];
    const left = [...Array(7).fill(50), ...Array(7).fill(120), 200, ...Array(6).fill(null)];
    const pages = [
      ...last.map((days, i) => page(i, days === 0 ? Math.ceil(1400 / (i + 1)) : 5, days)),
      ...left.map((days, i) => page(100 + i, 0, days)),
    ];
    const largest = (width: number) =>
      Math.max(...heaps(pages, 300, width).circles.map(({ r }) => r));
    expect(largest(972) / largest(1104)).toBeGreaterThan(0.8);
  });

  it("places five hundred pages without making anyone wait", () => {
    const start = performance.now();
    heaps(SPACES.many ?? [], 300, 1160);
    expect(performance.now() - start).toBeLessThan(1_500);
  });
});

describe("the names", () => {
  it("go in one line, in two or in none, and the figure only if it also fits", () => {
    expect(written("Margin", "410", 40)).toEqual({ lines: ["Margin"], size: 12, figure: true });
    expect(written("Margin", "410", 24)?.figure).toBe(false);
    expect(written("Sales by store", "900", 36)?.lines).toEqual(["Sales", "by store"]);
    expect(written("Reconciliation", "9", 24)).toBeNull();
  });

  it("no corner of a line comes out of its circle", () => {
    for (const name of ["Resumen del día", "Margen", "Pedidos por cobrar a tiempo"]) {
      for (let r = 12; r < 90; r += 1) {
        const text = written(name, "1,380", r);
        if (text === null) continue;
        const rows = [...text.lines, ...(text.figure ? ["1,380"] : [])];
        rows.forEach((row, at) => {
          const away = Math.abs(at - (rows.length - 1) / 2) * LINE;
          expect(Math.hypot(textWidth(row, 11) / 2, away)).toBeLessThan(r);
        });
      }
    }
  });

  it("are cut with an ellipsis that also fits", () => {
    const text = shortened("Annual campaign of the northern warehouses", 12, 104);
    expect(text).toMatch(/…$/);
    expect(textWidth(text, 12)).toBeLessThanOrEqual(104);
    expect(shortened("Short", 12, 104)).toBe("Short");
  });
});
