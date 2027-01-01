/**
 * The charts an empty page starts with (ADR 0369) while what is drawn is behind what is proposed:
 * another chart takes the place of one, or the data beside the page change, and the new drawing is
 * not here yet. What is still seen is taken on touching it.
 */
import es from "../messages/es.json" with { type: "json" };
import { DATA_CONTENT_TYPE, encodePart } from "../src/lib/viewer/protocol";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { armarModelo, MODELO, publicarVentas } from "./modelos";
import { chartStrip, dataList, drawnPage, startingCharts } from "./page-editor";

test.use({ viewport: { width: 1440, height: 900 } });

const SOURCE = { nombre: "source_starting_charts", clave: "made-up-key-of-starting-charts-01" };

/**
 * Lets the drawings of the page through until one has to wait, and from that one on none passes
 * until `letGo`. A drawing is said by the names of its charts.
 */
async function holdDrawings(
  page: Page,
  mustWait: (next: readonly string[], drawn: readonly string[]) => boolean,
) {
  let drawn: readonly string[] = [];
  let held: { next: readonly string[]; drawn: readonly string[] } | null = null;
  let letGo = () => {};
  const until = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  await page.route(/\/pages\/[^/]+\/draft$/, async (route) => {
    const { document } = route.request().postDataJSON() as {
      document: { widgets: { id: string }[] };
    };
    const next = document.widgets.map((one) => one.id);
    if (held === null && mustWait(next, drawn)) held = { next, drawn };
    if (held === null) drawn = next;
    else await until;
    await route.continue();
  });
  return { held: () => held, letGo };
}

async function newPage(page: Page): Promise<void> {
  await page.goto(`/w/${ESPACIO.direccion}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill("Tiendas");
  await page.getByRole("button", { name: es.pages.new.create }).click();
}

/** The page got the chart that was touched, and no other one. */
async function expectTaken(page: Page, name: string): Promise<void> {
  await expect(chartStrip(page, name)).toBeVisible();
  await expect(drawnPage(page).locator("[data-mx-cell]")).toHaveCount(1);
}

/** The list of the data beside the page, by what it shows. */
const space = (page: Page, name: string) =>
  dataList(page).getByRole("button", {
    name: es.pages.data.space.replace("{name}", name),
    exact: true,
  });

/** From the charts of the model to those of the tables on their own. */
async function chooseTables(page: Page): Promise<void> {
  await space(page, MODELO).click();
  await page.getByRole("menuitem", { name: es.pages.data.allTables, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await resetInstallation();
  await completarPrimerArranque(page);
  await publicarVentas(page, SOURCE);
  await armarModelo(page);
});

test("a chart is taken on touching it, also while another is on its way to its place", async ({
  page,
}) => {
  // What the data say changes what is proposed: the first drawing that takes a chart away waits.
  const drawings = await holdDrawings(page, (next, drawn) =>
    drawn.some((name) => !next.includes(name)),
  );
  await newPage(page);
  await expect.poll(() => drawings.held()).not.toBeNull();
  const leaving = drawings.held()?.drawn.find((name) => !drawings.held()?.next.includes(name));
  const idea = startingCharts(page).locator(`[data-mx-cell="${leaving}"]`);
  const title = (await idea.getByRole("heading").textContent()) ?? "";

  await idea.click({ position: { x: 24, y: 16 } });
  drawings.letGo();
  await expectTaken(page, title);
});

test("a chart is taken on touching it, also once other data were chosen beside the page", async ({
  page,
}) => {
  let changed = false;
  const drawings = await holdDrawings(page, () => changed);
  await newPage(page);
  const ideas = startingCharts(page);
  const idea = ideas.getByRole("region", { name: "Venta por tienda", exact: true });
  await expect(idea).toBeVisible();
  await expect(ideas.getByText(es.dataStates.loading.title)).toHaveCount(0);

  changed = true;
  await chooseTables(page);
  await expect.poll(() => drawings.held()).not.toBeNull();

  // The charts of the model are still seen: the one that is touched is the one that goes in.
  await idea.click({ position: { x: 24, y: 16 } });
  drawings.letGo();
  await expectTaken(page, "Venta por tienda");
  await expect(space(page, MODELO)).toBeVisible();
});

test("what waits to be chosen goes on saying so until another drawing takes its place", async ({
  page,
}) => {
  // The answer of a source that charges for each reading, when nobody asked for it (ADR 0359).
  await page.route("**/draft/data", async (route) => {
    const body = route.request().postDataJSON() as { widgets: string[]; unasked?: boolean };
    if (body.unasked !== true) return route.fallback();
    const parts = body.widgets.map((widget) =>
      encodePart({ widget, status: "error", code: "conflict", cause: "nothing_kept" }),
    );
    return route.fulfill({ contentType: DATA_CONTENT_TYPE, body: parts.join("") });
  });
  let changed = false;
  const drawings = await holdDrawings(page, () => changed);
  await newPage(page);
  const ideas = startingCharts(page);
  const waiting = ideas.getByText(es.pages.starting.unread);
  await expect(waiting.first()).toBeVisible();
  const charts = await ideas.getByRole("region").count();
  await expect(waiting).toHaveCount(charts);

  changed = true;
  await chooseTables(page);
  await expect.poll(() => drawings.held()).not.toBeNull();

  await expect(waiting).toHaveCount(charts);
  await expect(ideas.getByText(es.dataStates.error.title)).toHaveCount(0);
  drawings.letGo();
});
