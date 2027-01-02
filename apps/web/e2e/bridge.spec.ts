/**
 * The bridge with a real source (ADR 0443): each cause says what it moved, all of them together make
 * what the source says of everything, and they are opened, chosen and gone through with the keyboard.
 */
import { plainColumn } from "@mixto/core";
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearPagina, rutaDe } from "./visor";

test.use({ viewport: { width: 1280, height: 900 } });

const API = `/api/w/${ESPACIO.direccion}`;
const SOURCE = { nombre: "fuente_puente", clave: "clave-inventada-del-puente-01" };

/** Loans of each branch by kind of book: this month, and the one before. */
const LOANS = [
  ["Central", "Novela", 300, 210],
  ["Central", "Cómic", 90, 120],
  ["Puerto", "Novela", 120, 190],
  ["Puerto", "Cómic", 60, 60],
  ["Cerro", "Novela", 80, 50],
  // There is none of it this month.
  ["Norte", "Cómic", 0, 25],
] as const;
const sumOf = (at: 2 | 3, branch?: string) =>
  LOANS.filter(([name]) => branch === undefined || name === branch).reduce(
    (sum, row) => sum + row[at],
    0,
  );
const signed = (value: number) => `${value < 0 ? "-" : "+"}${Math.abs(value)}`;

test.beforeEach(async () => {
  await resetInstallation();
});
test.afterAll(async () => {
  await borrarFuente(SOURCE);
});

async function prepare(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  const values = LOANS.flatMap(([branch, kind, now, before]) => [
    ...(now > 0 ? [`(date '2026-03-10', '${branch}', '${kind}', ${now})`] : []),
    `(date '2026-02-10', '${branch}', '${kind}', ${before})`,
  ]);
  await crearFuente(SOURCE, {
    prestamos: `select * from (values ${values.join(", ")}) as v(dia, sede, tipo, prestamos)`,
  });
  const connectionId = await conectarFuente(page.request, SOURCE, "Loans");
  const made = await page.request.post(`${API}/datasets`, {
    data: { connectionId, name: "Loans" },
  });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()) as { id: string };
  const draft = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query:
        "select dia, sede, tipo, prestamos from prestamos where dia between {{periodo.from}} and {{periodo.to}}",
      definition: {
        parameters: [
          {
            name: "periodo",
            label: null,
            required: true,
            type: "date_range",
            default: { kind: "fixed", from: "2026-03-01", to: "2026-03-31" },
            validation: { maxDays: null },
            column: "dia",
          },
        ],
        columns: [
          plainColumn("dia", "date"),
          plainColumn("sede", "text"),
          plainColumn("tipo", "text"),
          plainColumn("prestamos", "integer"),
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

const box = (y: number, h: number) => ({ x: 0, y, w: 12, h });
const bridge = (
  id: string,
  title: string,
  y: number,
  h: number,
  { groupBy, slots, options = {}, ...more }: Record<string, unknown> & { groupBy: string[] },
) => ({
  id,
  type: "bridge",
  typeVersion: 1,
  title,
  layout: { phone: box(y, h), tablet: box(y, h), desktop: box(y, h) },
  options,
  data: {
    dataset: "ventas",
    params: {},
    shape: { groupBy, measures: [{ name: "prestamos", agg: "sum", field: "prestamos" }] },
    compare: { against: { kind: "previous_period" } },
    slots: { ...(slots as object), value: ["prestamos"] },
  },
  ...more,
});

/** Each line arrives in its turn and the last one is where the way ends: a text that is there may not be seen yet. */
const arrived = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => document.getAnimations().filter(({ playState }) => playState === "running").length,
      ),
    )
    .toBe(0);

const causeIn = (table: Locator, name: string) =>
  table.getByRole("row").filter({ has: table.page().getByText(name, { exact: true }) });

test("the causes make the whole way, and each one is opened and chosen", async ({ page }) => {
  const dataset = await prepare(page);
  const choose = {
    on: "select",
    action: "set_variable",
    variable: "sede",
    from: { kind: "point", field: "sede" },
  };
  await crearPagina(
    page,
    dataset,
    "bridge",
    [
      bridge("causes", "Causas", 0, 5, {
        groupBy: ["sede"],
        slots: { category: ["sede"] },
        options: { goodWhen: "up" },
        interactions: [choose],
      }),
      bridge("inside", "Por dentro", 5, 5, {
        groupBy: ["sede", "tipo"],
        slots: { category: ["sede"], within: ["tipo"] },
      }),
    ],
    true,
    { sede: { type: "choice", label: "Sede", default: null } },
  );
  await page.goto(rutaDe("bridge"));

  const cell = (name: string) => page.getByRole("region", { name, exact: true });
  const table = cell("Causas").getByRole("table", { name: es.widgets.bridge.label });
  const [now, before] = [sumOf(2), sumOf(3)];
  // What came to nothing this month is a cause too: without it, the way would not get to its figure.
  await expect(cell("Causas")).toContainText(signed(now - before));
  const rows = table.locator("tbody tr, tfoot tr");
  await expect(rows.first()).toContainText(String(before));
  await expect(rows.last()).toContainText(String(now));
  await arrived(page);
  await expect(rows.last()).toHaveCSS("opacity", "1");
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  for (const name of ["Central", "Puerto", "Cerro"]) {
    const moved = sumOf(2, name) - sumOf(3, name);
    await expect(causeIn(table, name)).toContainText(signed(moved));
  }
  await expect(causeIn(table, es.widgets.parts.gone)).toContainText(signed(-sumOf(3, "Norte")));
  await page.screenshot({ path: test.info().outputPath("bridge.png") });

  // Pointing at one says from how much to how much.
  await causeIn(table, "Puerto").hover();
  await expect(page.getByText(es.widgets.bridge.ofDown, { exact: true })).toBeVisible();
  await page.mouse.move(0, 0);

  // With the keyboard: down to the next one, and Enter chooses it.
  await table.getByRole("button", { name: "Puerto", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(table.getByRole("button", { name: "Central", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(table.getByRole("button", { name: "Central", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // What is inside one is seen under it, and all of it makes what the cause moved.
  const inside = cell("Por dentro").getByRole("table", { name: es.widgets.bridge.label });
  const open = inside.getByRole("button", {
    name: es.widgets.parts.inside.replace("{name}", "Central"),
  });
  const count = await inside.getByRole("row").count();
  await open.click();
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await expect(inside.getByRole("row")).toHaveCount(count + 2);
  await expect(causeIn(inside, "Novela")).toContainText("+90");
  await expect(causeIn(inside, "Cómic")).toContainText("-30");
  await arrived(page);
  await page.screenshot({ path: test.info().outputPath("bridge-inside.png") });
  await open.click();
  await expect(inside.getByRole("row")).toHaveCount(count);
});
