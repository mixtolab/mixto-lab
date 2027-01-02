/**
 * What the title of a curve says of a rate is what its source gives for all the days, and not its last
 * day nor the sum of them (ADR 0426). The figures are worked out here with the same formulas as the
 * source, and the page reads them through the real data route. Everything is made up.
 */
import { plainColumn } from "@mixto/core";
import type { Locator } from "@playwright/test";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { celda, crearPagina, rutaDe } from "./visor";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE = { nombre: "recorrido_title_rate", clave: "clave-inventada-title-rate-3" };
const DAYS = 760;
/** Visits go up and down, and the days of the turn of the year have a handful and sell a lot. */
const VISITS =
  "case when to_char(d, 'MM-DD') in ('01-01', '12-31') then 3 else 90 + (n * 37) % 61 end";
const SALES =
  "case when to_char(d, 'MM-DD') in ('01-01', '12-31') then 1 + n % 2 else 11 + (n * 13) % 9 end";

const startsAt = Date.parse("2025-01-01T00:00:00Z");
/** What the source has between two dates, with the formulas of the query. */
function rateOf(from: string, to: string): number {
  let [visits, sales] = [0, 0];
  for (let n = 0; n < DAYS; n++) {
    const day = new Date(startsAt + n * 86_400_000).toISOString().slice(0, 10);
    if (day < from || day > to) continue;
    const turn = day.endsWith("-01-01") || day.endsWith("-12-31");
    visits += turn ? 3 : 90 + ((n * 37) % 61);
    sales += turn ? 1 + (n % 2) : 11 + ((n * 13) % 9);
  }
  return (sales / visits) * 100;
}
/** As the app writes it in Spanish, with the decimals it chooses. Read whole, it comes after a word. */
const said = (value: number) =>
  new RegExp(`(?<![\\d,])${value.toFixed(2).replace(".", ",").replace(/,?0+$/, "")}\\d*\\s?%`);

test.beforeEach(async () => {
  await resetInstallation();
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

async function prepare(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, {
    dias: `select d::date as dia, ${VISITS} as visitas, ${SALES} as ventas from generate_series(0, ${DAYS - 1}) as n, lateral (select date '2025-01-01' + n as d) as day`,
  });
  const connection = await conectarFuente(page.request, FUENTE, "Title");
  const made = await page.request.post(`${API}/datasets`, {
    data: { connectionId: connection, name: "Days" },
  });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()) as { id: string };
  const draft = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query:
        "select dia, visitas, ventas from dias where dia between {{periodo.from}} and {{periodo.to}}",
      definition: {
        parameters: [
          {
            name: "periodo",
            label: null,
            required: true,
            type: "date_range",
            default: { kind: "fixed", from: "2026-12-01", to: "2026-12-31" },
            validation: { maxDays: null },
            column: "dia",
          },
        ],
        columns: [
          plainColumn("dia", "date"),
          plainColumn("visitas", "integer"),
          plainColumn("ventas", "integer"),
        ],
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
  return id;
}

const box = (y: number) => ({ x: 0, y, w: 12, h: 4 });
const curve = (title: string, y: number, options: object) => ({
  id: title.toLowerCase(),
  type: "line-chart",
  typeVersion: 6,
  title,
  layout: { phone: box(y), tablet: box(y), desktop: box(y) },
  options,
  data: {
    dataset: "ventas",
    params: {},
    shape: {
      groupBy: ["dia"],
      measures: [
        { name: "ventas", agg: "sum", field: "ventas" },
        { name: "visitas", agg: "sum", field: "visitas" },
      ],
      calculated: [
        { op: "ratio", name: "conversion", numerator: "ventas", denominator: "visitas" },
      ],
      sort: [{ field: "dia", direction: "asc" }],
    },
    compare: { against: { kind: "shift", amount: 52, unit: "week" } },
    slots: { axis: ["dia"], values: ["conversion"] },
  },
});

/** The title of a widget: its name and what goes beside it. */
const titleOf = (cell: Locator) => cell.getByRole("heading", { level: 2 }).locator("..");

test("the title of a rate says what its source gives for all of it", async ({ page }) => {
  const dataset = await prepare(page);
  await crearPagina(page, dataset, "title-rate", [
    curve("All", 0, { format: "percent" }),
    curve("Last", 4, { format: "percent", headline: "last" }),
  ]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(rutaDe("title-rate"));

  // 52 weeks before December of 2026 are from the 2nd of December to the 1st of January.
  const [now, before] = [rateOf("2026-12-01", "2026-12-31"), rateOf("2025-12-02", "2026-01-01")];
  const [last, itsDay] = [rateOf("2026-12-31", "2026-12-31"), rateOf("2026-01-01", "2026-01-01")];
  const all = titleOf(celda(page, "All"));
  await expect(all).toContainText(said(now));
  await expect(all).toContainText(said(before));
  await expect(all).not.toContainText(said(last));
  await expect(all).not.toContainText(said(itsDay));

  const own = titleOf(celda(page, "Last"));
  await expect(own).toContainText(said(last));
  await expect(own).toContainText(said(itsDay));
  // What the last day is compared with is called by its own date.
  await expect(own).toContainText(/1 ene(\.? de)? 2026/);
  await expect(own).not.toContainText(/2 (de )?dic/);
  await page.screenshot({ path: test.info().outputPath("title.png"), scale: "css" });
});
