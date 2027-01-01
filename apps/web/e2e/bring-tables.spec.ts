/**
 * Bringing tables and joining them without leaving the page nor writing a query (ADR 0391): from two
 * files to a figure of one by the names of the other. The place for data has the same screen.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { dataList, datum, drawnPage } from "./page-editor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const { bring, pages } = es;
const API = `/api/w/${ESPACIO.direccion}`;
const SOURCE = { nombre: "source_bring", clave: "made-up-key-of-bring-01" };
const NAMES = ["Cerro Alto", "Puerto Viejo", "Valle Central", "Laguna Norte"];

/** What was measured names the station by its number, and the number is called another thing there. */
const csv = (lines: readonly (readonly (string | number)[])[]) => Buffer.from(lines.join("\n"));
const FILES = [
  {
    name: "mediciones.csv",
    mimeType: "text/csv",
    buffer: csv([
      ["fecha", "estacion_id", "temperatura"],
      ...Array.from({ length: 480 }, (_, n) => [
        `2026-0${1 + (n % 9)}-${String(1 + (n % 28)).padStart(2, "0")}`,
        101 + (n % 4),
        10 + (n % 4) * 5 + (n % 3),
      ]),
    ]),
  },
  {
    name: "estaciones.csv",
    mimeType: "text/csv",
    buffer: csv([["id", "nombre"], ...NAMES.map((name, at) => [101 + at, name])]),
  },
];

/** The screen that brings tables, over whatever there was. */
const sources = (page: Page) => page.getByRole("region", { name: bring.from, exact: true });
const line = (page: Page, name: string) =>
  page.getByRole("region", { name: bring.lineOf.replace("{name}", name), exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function openEmptyPage(page: Page): Promise<string> {
  await page.goto(`/w/${ESPACIO.direccion}/pages/new`);
  await page.getByRole("textbox", { name: pages.new.name }).fill("Clima");
  await button(page, pages.new.create).click();
  await page.waitForURL(/\/pages\/[0-9a-f-]{36}$/);
  return page.url();
}

const modelNames = async (page: Page): Promise<string[]> => {
  const all = await page.request.get(`${API}/models`);
  expect(all.status()).toBe(200);
  const body = (await all.json()) as { name: string }[] | { models: { name: string }[] };
  return (Array.isArray(body) ? body : body.models).map(({ name }) => name);
};

test("from two files to a chart that reads both, in the page and without a query", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const address = await openEmptyPage(page);
  let actions = 0;
  const act = async (what: Promise<unknown>) => {
    await what;
    actions += 1;
  };

  await act(dataList(page).getByRole("button", { name: pages.dataLinks.newDataset }).click());
  const chooser = page.waitForEvent("filechooser");
  await act(sources(page).getByRole("button", { name: bring.upload }).click());
  await act((await chooser).setFiles(FILES));
  // The first one is the one looked at, with its rows, before anything stays.
  await expect(line(page, "Mediciones")).toBeVisible();
  await expect(page.getByText("480 filas", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("rows.png"), animations: "disabled" });
  await act(button(page, bring.bring).click());

  await expect(datum(page, "temperatura")).toBeVisible();
  await expect(dataList(page).getByRole("status")).toHaveText(
    bring.broughtSaid.replace("{name}", "Mediciones"),
  );
  await act(dataList(page).getByRole("button", { name: pages.data.bring }).click());
  await act(
    sources(page)
      .getByRole("button", { name: /^estaciones/ })
      .click(),
  );
  const stations = line(page, "Estaciones");
  // The numbers are called different things, and the rows say it.
  await expect(
    stations.getByRole("button", { name: "Mediciones calzan 480 de 480" }),
  ).toBeVisible();
  await expect(stations.getByLabel(bring.modelLabel)).toHaveValue("Mediciones y Estaciones");
  await page.screenshot({ path: test.info().outputPath("join.png"), animations: "disabled" });
  await act(button(page, bring.bring).click());

  await expect(dataList(page).getByRole("status")).toHaveText(
    bring.joinedSaid.replace("{name}", "Estaciones").replace("{model}", "Mediciones y Estaciones"),
  );
  await page.screenshot({ path: test.info().outputPath("joined.png"), animations: "disabled" });
  // The figure of one by the names of the other.
  await act(datum(page, "temperatura").click());
  await act(button(page, "Barras").click());
  await act(datum(page, "nombre").click());
  const chart = drawnPage(page).getByRole("region", { name: /^temperatura por nombre/i });
  for (const name of NAMES) await expect(chart).toContainText(name);
  // The sum of the file, once: joining it did not count any row twice.
  await expect(page.getByText("8880", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("chart.png"), animations: "disabled" });
  // It never left the page.
  expect(page.url()).toBe(address);
  expect(actions).toBeLessThan(15);
  expect(await modelNames(page)).toEqual(["Mediciones y Estaciones"]);
});

test("a file with the name of another one asks, and one nobody can read says so", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const listed = page.waitForResponse((answer) => answer.url().endsWith(`${API}/bring`));
  await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
  await listed;
  const upload = page.getByLabel(bring.file, { exact: true });
  const [readings] = FILES;
  // The second one comes before the list of sources says where the first one was left.
  let arrive = () => {};
  const late = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(`**${API}/bring`, async (route) => {
    await late;
    await route.continue();
  });
  await upload.setInputFiles(readings === undefined ? [] : [readings]);
  await expect(line(page, "Mediciones")).toBeVisible();

  await upload.setInputFiles(readings === undefined ? [] : [readings]);
  await expect(page.getByText(bring.taken.replace("{name}", "mediciones"))).toBeVisible();
  arrive();
  await button(page, bring.apart).click();
  await expect(line(page, "Mediciones 2")).toBeVisible();
  await expect(sources(page).getByRole("button", { name: /^mediciones/ })).toHaveCount(2);

  await upload.setInputFiles([{ name: "nada.csv", mimeType: "text/csv", buffer: Buffer.from("") }]);
  await expect(page.getByRole("alert").first()).toBeVisible();
  await button(page, bring.back).click();
  // What was being looked at is still there.
  await expect(line(page, "Mediciones 2")).toBeVisible();
});

test("from the place for data: a draw is for the person to settle, and it ends in the model", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await crearFuente(SOURCE, {
    visits: "select n as visit, 1 + n % 3 as code from generate_series(1, 60) as n",
    rooms: "select n as code, 'Sala ' || n as room from generate_series(1, 3) as n",
    guides: "select n as code, 'Guía ' || n as guide from generate_series(1, 3) as n",
  });
  const connection = await conectarFuente(page.request, SOURCE, "Museum");
  const read = await page.request.post(`${API}/connections/${connection}/catalog/refresh`);
  expect(read.ok()).toBe(true);

  // On its own, it ends in its rows.
  await page.goto(`/w/${ESPACIO.direccion}/data`);
  await page.getByRole("link", { name: es.data.bring }).first().click();
  for (const name of ["Rooms", "Guides"]) {
    await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
    await sources(page)
      .getByRole("button", { name: new RegExp(`^${name}`, "i") })
      .click();
    await expect(line(page, name)).toBeVisible();
    if (name === "Guides") {
      // From 1 to 3, both: any list that is counted would match, so it is offered and not chosen.
      await expect(
        line(page, name).getByRole("button", { name: "Elegir 1 posible" }),
      ).toBeVisible();
    } else {
      // There is nothing to join the first one with, and nothing is said of it.
      await expect(line(page, name).getByText(bring.joins)).toHaveCount(0);
    }
    await button(page, bring.bring).click();
    await page.waitForURL(/\/datasets\/[0-9a-f-]{36}/);
  }

  await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
  await expect(sources(page).getByText(bring.have)).toHaveCount(2);
  await sources(page)
    .getByRole("button", { name: /^visits/ })
    .click();
  // Both are found in all of its rows, and by columns that are called the same: nobody guesses.
  await line(page, "Visits").getByRole("button", { name: "Elegir 2 posibles" }).click();
  await page.getByRole("button", { name: /^Rooms/ }).click();
  await expect(line(page, "Visits").getByLabel(bring.modelLabel)).toHaveValue("Visits y Rooms");
  await line(page, "Visits").getByLabel(bring.modelLabel).fill("Museo");
  await button(page, bring.bring).click();
  await page.waitForURL(/\/models\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Museo" })).toBeVisible();
  expect(await modelNames(page)).toEqual(["Museo"]);
});

test("tables of two sources are read together from their copies, and it says so before", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await crearFuente(SOURCE, {
    stations: "select 100 + n as id, 'Estación ' || n as nombre from generate_series(1, 4) as n",
  });
  const connection = await conectarFuente(page.request, SOURCE, "Museum");
  const read = await page.request.post(`${API}/connections/${connection}/catalog/refresh`);
  expect(read.ok()).toBe(true);
  await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
  await sources(page)
    .getByRole("button", { name: /^stations/ })
    .click();
  await expect(line(page, "Stations")).toBeVisible();
  await button(page, bring.bring).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]{36}/);

  await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
  const [readings] = FILES;
  await page
    .getByLabel(bring.file, { exact: true })
    .setInputFiles(readings === undefined ? [] : [readings]);
  // It does not fit in a reading and nothing in their names says that they go together: the line says
  // that there is something to choose, and they are counted when asked.
  await line(page, "Mediciones").getByRole("button", { name: "Elegir", exact: true }).click();
  await expect(page.getByText(bring.countLarge)).toBeVisible();
  await button(page, bring.count).click();
  await page.getByRole("button", { name: /^Stations .*calzan 480 de 480$/ }).click();
  // Both, by the name each one is seen with.
  await expect(page.getByText(/se guarda una copia de Mediciones y Stations\./)).toBeVisible();
  await button(page, bring.bring).click();
  await page.waitForURL(/\/models\/[0-9a-f-]{36}/, { timeout: 30_000 });
  // The model answers: a figure of one by the names of the other.
  await expect(page.getByRole("heading", { name: "Mediciones y Stations" })).toBeVisible();
  await expect(page.getByText("480").first()).toBeVisible();
});

test("a source that does not answer says why, and can be asked again", async ({ page }) => {
  await completarPrimerArranque(page);
  await crearFuente(SOURCE, { rooms: "select 1 as code" });
  await conectarFuente(page.request, SOURCE, "Museum");
  await page.route("**/catalog/refresh", (route) =>
    route.fulfill({
      status: 424,
      json: {
        error: {
          code: "source_error",
          message: "The server could not be reached",
          details: { errorClass: "unavailable" },
        },
      },
    }),
  );
  await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
  const list = sources(page);
  await list.getByRole("button", { name: bring.readTables }).click();
  await expect(list.getByRole("alert")).not.toBeEmpty();
  await page.unroute("**/catalog/refresh");
  await list.getByRole("button", { name: bring.readTables }).click();
  await expect(list.getByRole("button", { name: /^rooms/ })).toBeVisible();
  await expect(list.getByRole("alert")).toHaveCount(0);
});
