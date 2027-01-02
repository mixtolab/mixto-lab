/**
 * Filters added from the gallery (issue 84, ADR 0325): the page is built from the screen, a value is
 * chosen and the figures are compared with those of the source. The datasets are made through the
 * API; their screens have their own walks.
 */
import { plainColumn } from "@mixto/core";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { chartStrip, openTool } from "./page-editor";

test.use({ viewport: { width: 1280, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const API = `/api/w/${ESPACIO.direccion}`;
const SOURCE = { nombre: "fuente_filtros", clave: "clave-inventada-de-filtros-01" };

/** The source: the zone of a sale may be unknown, and the days are counted back from today. */
const ROWS = [
  { sale: 100, zone: "Norte", shop: "Uno", daysAgo: 2 },
  { sale: 50, zone: "Norte", shop: "Dos", daysAgo: 100 },
  { sale: 30, zone: "Sur", shop: "Tres", daysAgo: 2 },
  { sale: 7, zone: "Sur", shop: "Cuatro", daysAgo: 100 },
  { sale: 500, zone: null, shop: "Cinco", daysAgo: 2 },
  { sale: 3, zone: "Sur", shop: "Seis", daysAgo: 20 },
] as const;
type Row = (typeof ROWS)[number];
const sumOf = (keep: (row: Row) => boolean) =>
  String(ROWS.filter(keep).reduce((total, row) => total + row.sale, 0));
/** The other dataset: it has no zone, so no filter of the page touches it. */
const VISITS = 555;

/** A number that the dataset says is added up: the gallery proposes no other (ADR 0326). */
const measure = (name: string) => ({
  ...plainColumn(name, "integer"),
  format: "number" as const,
});

async function publishDataset(
  page: Page,
  connectionId: string,
  name: string,
  query: string,
  columns: readonly ReturnType<typeof plainColumn>[],
  parameters: readonly object[] = [],
) {
  const created = await page.request.post(`${API}/datasets`, { data: { connectionId, name } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const draft = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query,
      definition: { parameters, columns, references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
}

async function prepare(page: Page) {
  await completarPrimerArranque(page);
  const values = ROWS.map(
    (r) =>
      `(${r.sale}, ${r.zone === null ? "null" : `'${r.zone}'`}, '${r.shop}', current_date - ${r.daysAgo})`,
  ).join(", ");
  await crearFuente(SOURCE, {
    sales: `select * from (values ${values}) as v(venta, zona, tienda, fecha)`,
    visits: `select ${VISITS} as visitas`,
  });
  const connection = await conectarFuente(page.request, SOURCE, "Fuente de filtros");
  await publishDataset(page, connection, "Ventas", "select venta, zona, tienda, fecha from sales", [
    measure("venta"),
    plainColumn("zona", "text"),
    plainColumn("tienda", "text"),
    plainColumn("fecha", "date"),
  ]);
  // The same sales behind parameters: the zone is required and the period has a default.
  await publishDataset(
    page,
    connection,
    "Ventas por zona",
    `select venta, zona, tienda, fecha from sales where zona = {{zona}}
       [[ and fecha between {{periodo.from}} and {{periodo.to}} ]]`,
    [
      measure("venta"),
      plainColumn("zona", "text"),
      plainColumn("tienda", "text"),
      plainColumn("fecha", "date"),
    ],
    [
      {
        name: "zona",
        label: null,
        required: true,
        type: "text",
        default: null,
        validation: { minLength: null, maxLength: null },
      },
      {
        name: "periodo",
        label: null,
        required: false,
        type: "date_range",
        default: { kind: "relative", preset: "last_days", days: 7, previous: false },
        validation: { maxDays: null },
        column: "fecha",
      },
    ],
  );
  await publishDataset(page, connection, "Visitas", "select visitas from visits", [
    measure("visitas"),
  ]);
}

async function newPage(page: Page, name: string) {
  await page.goto(`/w/${ESPACIO.direccion}/pages`);
  await page.getByRole("link", { name: es.pages.list.new }).click();
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(name);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

async function add(
  page: Page,
  widget: string,
  title: string,
  choose: () => Promise<unknown> = async () => {},
) {
  await openTool(page, es.pages.strip.newChart);
  await page
    .getByRole("button", { name: es.pages.gallery.add.replace("{name}", widget), exact: true })
    .click();
  await page.getByRole("textbox", { name: es.pages.gallery.title }).fill(title);
  await choose();
  await page.getByRole("button", { name: es.pages.gallery.confirm }).click();
  const added = es.pages.gallery.addedSaved.replace("{name}", title);
  await expect(page.getByRole("status").filter({ hasText: added })).toBeVisible();
}

const dataset = (page: Page, label: string) =>
  page
    .getByRole("combobox", { name: es.pages.gallery.dataset, exact: true })
    .selectOption({ label });

/** The column of the first slot of the form. */
const firstColumn = (page: Page, column: string) =>
  page
    .getByRole("combobox", { name: new RegExp(`: ${es.pages.gallery.column}$`) })
    .first()
    .selectOption(column);

const cell = (page: Page, title: string) => page.getByRole("region", { name: title, exact: true });

/** The shops of the detail, which is how the rows that pass are seen. */
async function shows(page: Page, total: string, keep: (row: Row) => boolean) {
  await expect(cell(page, "Total").getByText(total, { exact: true }).first()).toBeVisible();
  const detail = cell(page, "Detalle");
  // The table is drawn again when the value changes.
  await expect(async () => detail.scrollIntoViewIfNeeded({ timeout: 1000 })).toPass();
  for (const row of ROWS) {
    await expect(detail.getByRole("cell", { name: row.shop, exact: true })).toHaveCount(
      keep(row) ? 1 : 0,
    );
  }
  // The other dataset is not touched by any filter.
  await expect(cell(page, "Visitas").getByText(String(VISITS), { exact: true })).toBeVisible();
}

async function pick(page: Page, title: string, option: string) {
  const control = cell(page, title);
  await expect(async () => control.scrollIntoViewIfNeeded({ timeout: 1000 })).toPass();
  await control.getByRole("button").first().click();
  await page
    .getByRole("dialog", { name: title, exact: true })
    .getByRole("button", { name: option, exact: true })
    .click();
}

/**
 * What a control filters: in its panel. With the pointer, clicking it does both: it opens, and its
 * settings are at hand. Its button takes the whole widget, so there is nowhere else to click.
 */
async function filtersOf(page: Page, title: string, pointer = true) {
  if (pointer) {
    await cell(page, title).locator("button[aria-haspopup]").click();
    await expect(page.getByRole("dialog", { name: title, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  } else {
    await page
      .getByRole("button", { name: es.viewer.configure.replace("{name}", title), exact: true })
      .press("Enter");
  }
  await openTool(page, es.pages.strip.look);
  return page.getByRole("region", { name: es.pages.filters.title });
}

async function publishAndOpen(page: Page) {
  await page.getByRole("button", { name: es.pages.editor.publish, exact: true }).click();
  await expect(page.getByText(es.pages.editor.published)).toBeVisible();
  await page.getByRole("link", { name: es.pages.editor.open }).click();
}

test("the Select of the gallery filters the figures like the source", async ({ page }) => {
  await prepare(page);
  await newPage(page, "Selector");
  await add(page, "Tarjeta de indicador", "Total", () => dataset(page, "Ventas"));
  await add(page, "Tarjeta de indicador", "Visitas", () => dataset(page, "Visitas"));
  await add(page, "Selector", "Zona", async () => {
    await dataset(page, "Ventas");
    await firstColumn(page, "zona");
  });
  await add(page, "Tabla", "Detalle", () => dataset(page, "Ventas"));
  await publishAndOpen(page);
  await shows(
    page,
    sumOf(() => true),
    () => true,
  );
  await pick(page, "Zona", "Norte");
  await shows(
    page,
    sumOf((r) => r.zone === "Norte"),
    (r) => r.zone === "Norte",
  );
});

test("two selects and a date range filter together, like the source", async ({ page }) => {
  await prepare(page);
  await newPage(page, "Filtros");
  await add(page, "Tarjeta de indicador", "Total", () => dataset(page, "Ventas"));
  await add(page, "Tarjeta de indicador", "Visitas", () => dataset(page, "Visitas"));
  // One control between the widgets: those before and those after it.
  await add(page, "Selector", "Zona", async () => {
    await dataset(page, "Ventas");
    await firstColumn(page, "zona");
  });
  await add(page, "Tabla", "Detalle", () => dataset(page, "Ventas"));
  await add(page, "Selector", "Tienda", async () => {
    await dataset(page, "Ventas");
    await firstColumn(page, "tienda");
  });
  await add(page, "Rango de fechas", "Fechas", async () => {
    await page
      .getByRole("combobox", { name: es.pages.gallery.filterDataset })
      .selectOption({ label: "Ventas" });
    await page.getByRole("combobox", { name: es.pages.gallery.filterColumn }).selectOption("fecha");
  });
  // Whoever builds sees what each one filters: of the three widgets, those of its data.
  for (const name of ["Zona", "Tienda", "Fechas"]) {
    const filters = await filtersOf(page, name, name !== "Tienda");
    await expect(filters.getByText("Filtra 2 de 3 piezas")).toBeVisible();
  }
  // On a slow computer too, the box of a filter stays open when its settings arrive after it.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  const turns = [
    ["Zona", "Selector"],
    ["Fechas", "Rango de fechas"],
  ] as const;
  for (const [name, kind] of [...turns, ...turns]) {
    await cell(page, name).locator("button[aria-haspopup]").click();
    await expect(chartStrip(page, name)).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: kind, exact: true })).toBeVisible();
    await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

  await publishAndOpen(page);
  await shows(
    page,
    sumOf(() => true),
    () => true,
  );

  await pick(page, "Zona", "Norte");
  await shows(
    page,
    sumOf((r) => r.zone === "Norte"),
    (r) => r.zone === "Norte",
  );

  await pick(page, "Tienda", "Uno");
  await shows(
    page,
    sumOf((r) => r.shop === "Uno"),
    (r) => r.shop === "Uno",
  );

  // Two filters with nothing in common: no rows, and it says so instead of an old figure.
  await pick(page, "Tienda", "Tres");
  await expect(cell(page, "Detalle").getByRole("cell")).toHaveCount(0);
  await expect(cell(page, "Total").getByText("150", { exact: true })).toHaveCount(0);

  await pick(page, "Tienda", es.widgets.controls.all);
  await pick(page, "Fechas", es.widgets.controls.range.lastDays.replace("{days}", "7"));
  const recent = (r: Row) => r.zone === "Norte" && r.daysAgo < 7;
  await shows(page, sumOf(recent), recent);

  await pick(page, "Zona", es.widgets.controls.all);
  await shows(
    page,
    sumOf((r) => r.daysAgo < 7),
    (r) => r.daysAgo < 7,
  );
});

test("a filter that filters nothing is named before publishing, and the panel connects it", async ({
  page,
}) => {
  await prepare(page);
  await newPage(page, "Sin filtrar");
  await add(page, "Tarjeta de indicador", "Total", () => dataset(page, "Ventas"));
  await add(page, "Selector", "Zona", async () => {
    await dataset(page, "Ventas");
    await firstColumn(page, "zona");
  });
  const idle = "«Zona» no filtra nada";
  await expect(page.getByText(idle)).toHaveCount(0);
  const filters = await filtersOf(page, "Zona");
  const total = filters.getByRole("checkbox", { name: "Total" });
  await total.click();
  await expect(total).not.toBeChecked();
  await expect(page.getByText(idle)).toBeVisible();
  await expect(filters.getByText(es.pages.filters.nothing)).toBeVisible();
  // It warns and does not block: once saved it can be published.
  await page.getByRole("button", { name: es.pages.editor.save, exact: true }).click();
  await expect(
    page.getByRole("button", { name: es.pages.editor.publish, exact: true }),
  ).toBeEnabled();
  await total.click();
  await expect(page.getByText(idle)).toHaveCount(0);
});

test("adding filters one after another does not load the editor again", async ({ page }) => {
  await prepare(page);
  await newPage(page, "Seguidos");
  const { search } = new URL(page.url());
  const loaded: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) loaded.push(request.url());
  });
  for (const [title, column] of [
    ["Zona", "zona"],
    ["Tienda", "tienda"],
  ] as const) {
    await add(page, "Selector", title, async () => {
      await dataset(page, "Ventas");
      await firstColumn(page, column);
    });
    await expect(cell(page, title)).toBeVisible();
  }
  await expect(page.getByText(es.pages.editor.savedState.replace("{number}", "3"))).toBeVisible();
  // An address written behind the router's back is what made it load everything again.
  expect(new URL(page.url()).search).toBe(search);
  expect(loaded).toEqual([]);
});

for (const order of ["before", "after"] as const) {
  test(`the filters fill the parameters of the dataset, added ${order} the figures`, async ({
    page,
  }) => {
    await prepare(page);
    await newPage(page, "Parametros");
    const controls = async () => {
      await add(page, "Selector", "Zona", async () => {
        await dataset(page, "Ventas");
        await firstColumn(page, "zona");
      });
      await add(page, "Rango de fechas", "Fechas", async () => {
        await page
          .getByRole("combobox", { name: es.pages.gallery.filterDataset })
          .selectOption({ label: "Ventas" });
        await page
          .getByRole("combobox", { name: es.pages.gallery.filterColumn })
          .selectOption("fecha");
      });
    };
    const figures = async () => {
      for (const [widget, title] of [
        ["Tarjeta de indicador", "Total"],
        ["Tabla", "Detalle"],
      ] as const) {
        await add(page, widget, title, async () => {
          await dataset(page, "Ventas por zona");
          // The value is only asked while no filter of the page has one to give.
          const zone = page.getByRole("textbox", {
            name: es.pages.gallery.parameter.replace("{name}", "zona"),
          });
          if ((await zone.count()) > 0) await zone.fill("Norte");
        });
      }
      await add(page, "Tarjeta de indicador", "Visitas", () => dataset(page, "Visitas"));
    };
    for (const step of order === "before" ? [controls, figures] : [figures, controls]) await step();

    await publishAndOpen(page);
    // Nothing moves on adding the filters: the default period of the dataset is kept.
    const north = (r: Row) => r.zone === "Norte" && r.daysAgo < 7;
    await shows(page, sumOf(north), north);
    await pick(page, "Zona", "Sur");
    const south = (r: Row) => r.zone === "Sur" && r.daysAgo < 7;
    await shows(page, sumOf(south), south);
    await pick(page, "Fechas", es.widgets.controls.range.lastDays.replace("{days}", "30"));
    const month = (r: Row) => r.zone === "Sur" && r.daysAgo < 30;
    await shows(page, sumOf(month), month);
  });
}

test("the comparison control changes what the figure is compared with", async ({ page }) => {
  await prepare(page);
  await newPage(page, "Comparar");
  await add(page, "Comparación", "Contra");
  await add(page, "Tarjeta de indicador", "Total", async () => {
    await dataset(page, "Ventas por zona");
    await page
      .getByRole("textbox", { name: es.pages.gallery.parameter.replace("{name}", "zona") })
      .fill("Sur");
  });
  // While it is built, a single click chooses the option and opens the settings of the control.
  const against = cell(page, "Contra");
  const options = against.getByRole("radio");
  const first = await options.evaluateAll((all) =>
    all.findIndex((one) => one instanceof HTMLInputElement && one.checked),
  );
  const none = against.getByRole("radio", { name: es.widgets.controls.comparison.none });
  await none.click();
  await expect(none).toBeChecked();
  await expect(against.getByRole("button", { pressed: true })).toHaveCount(1);
  await options.nth(first).click();
  await expect(options.nth(first)).toBeChecked();
  await publishAndOpen(page);
  const total = cell(page, "Total");
  await expect(total.getByText("30", { exact: true }).first()).toBeVisible();
  const note = total.getByText(es.widgets.shared.comparedSamePoint.split("{from}")[0] ?? "");
  // What starts in the gallery is compared up to the same day (ADR 0469).
  await expect(note).toBeVisible();
  // The switch moves while the card arrives.
  await expect(async () =>
    cell(page, "Contra")
      .getByRole("radio", { name: es.widgets.controls.comparison.none })
      .check({ timeout: 1000 }),
  ).toPass();
  await expect(note).toHaveCount(0);
  await expect(total.getByText("30", { exact: true }).first()).toBeVisible();
});
