import { describe, expect, it } from "vitest";
import { widget } from "./index";
import {
  DEFAULT_COLUMN,
  DEFAULT_OPTIONS,
  MAX_COLUMNS,
  MAX_PAGE_SIZE,
  MAX_RULES,
  MIN_PAGE_SIZE,
  readOptions,
} from "./options";

const schema = widget.versions[widget.manifest.version]?.options;

describe("las opciones de la tabla", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { abbreviate: "auto", rows: "pages", pageSize: 50, height: "tall", phone: "pinned" },
      { pinFirst: false, sortable: false, showTotals: false, chooseColumns: false, expanded: true },
      { columns: [{}] },
      {
        columns: [
          { label: "Tienda", align: "end", hidden: true },
          { format: "currency", decimals: 0, display: "bar", accent: "chart3" },
          { display: "change", against: 0, goodWhen: "down" },
          {
            rules: [
              { when: "atLeast", value: 0.25, tone: "success" },
              { value: -3 },
              { when: "atMost", value: 0, tone: "danger" },
            ],
          },
          { display: "link" },
          { display: "trend" },
        ],
      },
      { columns: Array.from({ length: MAX_COLUMNS }, (_, i) => ({ label: `Columna ${i}` })) },
      { search: "never", columnFilters: false, selectable: true },
      {
        look: "compact",
        touch: "nothing",
        initials: false,
        initialsOf: 2,
        silhouette: false,
        silhouetteColor: "chart4",
        sortBy: 1,
        sortOf: "change",
        showCard: false,
        facts: [{ says: "rank", name: "Place" }, { says: "before" }],
        columns: [
          { group: "Sales", shows: "change", changeAs: "difference" },
          { shows: "value", changeAs: "percent" },
        ],
      },
      { facts: [] },
      {
        columns: [
          {
            display: "status",
            marks: [{ value: "" }, { value: "x", tone: "danger", icon: "lock" }],
          },
          { display: "progress", full: 100 },
        ],
      },
      {
        look: "plain",
        showHeader: false,
        views: [
          { label: "Short", column: 1, when: "below", value: 1 },
          { label: "On goal", column: 1, value: 1 },
        ],
        columns: [
          { display: "glyph", names: [{ value: "Norte", icon: "mountain", accent: "chart4" }] },
          { display: "progress", upTo: 1.25, signed: true, toneBy: 0 },
          { rules: [{ when: "below", value: 0.95, tone: "danger", label: "Behind" }] },
        ],
      },
      {
        totalsPlace: "start",
        totalsName: "All of them",
        sortBy: 1,
        sortDirection: "ascending",
        rowSpace: "tight",
        striped: true,
        groupCount: false,
        columns: [
          { width: "wide", total: false },
          { display: "status", marks: [{ tone: "danger" }] },
        ],
      },
      { pageSize: MIN_PAGE_SIZE },
      { pageSize: MAX_PAGE_SIZE },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ columns: [{}] }).columns).toEqual([DEFAULT_COLUMN]);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    expect(
      readOptions({
        abbreviate: "yes",
        rows: "all",
        pageSize: 2.5,
        height: "huge",
        phone: "list",
        pinFirst: 1,
        sortable: "no",
        showTotals: null,
        chooseColumns: 0,
        expanded: "si",
        search: "no",
        columnFilters: 1,
        selectable: null,
        totalsPlace: "middle",
        totalsName: 3,
        sortBy: -1,
        sortDirection: "sideways",
        rowSpace: 12,
        striped: "yes",
        groupCount: 0,
        columns: "a",
      }),
    ).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    expect(
      readOptions({
        columns: [
          {
            label: 7,
            format: "bytes",
            decimals: 99,
            display: "image",
            align: "middle",
            against: -1,
            goodWhen: "sideways",
            accent: "#ff0000",
            rules: [{ when: "above", value: "10" }, { value: Number.NaN }, "x"],
            hidden: "si",
            width: 120,
            total: "no",
          },
        ],
      }).columns,
    ).toEqual([DEFAULT_COLUMN]);
    for (const bad of [
      { rows: "all" },
      { pageSize: MIN_PAGE_SIZE - 1 },
      { pageSize: MAX_PAGE_SIZE + 1 },
      { pageSize: 10.5 },
      { columns: [{ display: "image" }] },
      { columns: [{ accent: "#ff0000" }] },
      { columns: [{ color: "red" }] },
      { columns: [{ against: MAX_COLUMNS }] },
      { columns: [{ width: 120 }] },
      { sortBy: MAX_COLUMNS },
      { totalsPlace: "middle" },
      { columns: [{ rules: [{ when: "above" }] }] },
      { columns: [{ rules: [{ value: 1, tone: "blue" }] }] },
      { columns: [{ label: "x".repeat(61) }] },
    ]) {
      expect(schema?.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("más columnas o reglas que el tope: el esquema las rechaza y la lectura deja las primeras", () => {
    const columns = { columns: Array.from({ length: MAX_COLUMNS + 1 }, () => ({})) };
    expect(schema?.safeParse(columns).success).toBe(false);
    expect(readOptions(columns).columns).toHaveLength(MAX_COLUMNS);
    const rules = {
      columns: [{ rules: Array.from({ length: MAX_RULES + 1 }, (_, i) => ({ value: i })) }],
    };
    expect(schema?.safeParse(rules).success).toBe(false);
    expect(readOptions(rules).columns[0]?.rules.map((rule) => rule.value)).toEqual([0, 1, 2, 3]);
  });
});
