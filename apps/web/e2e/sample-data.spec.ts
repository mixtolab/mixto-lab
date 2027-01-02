/**
 * «See it with sample data» from the home of an empty workspace (ADR 0304): one click, and the page
 * is published and drawn. The figures are read from the file the sample itself says it uses. It is
 * also found with a page already made, and when creating one (ADR 0370).
 */
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const HOME = `/w/${ESPACIO.direccion}`;
const TITLES = ["Tiendas", "Lo que falta", "Semana a semana", "Última semana"];

test.beforeEach(async () => {
  await resetInstallation();
});

async function openSample(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Ver con datos de ejemplo" }).click();
  await page.waitForURL(`**${HOME}/p/metas-del-trimestre`);
  await expect(page.getByRole("heading", { level: 1, name: "Metas del trimestre" })).toBeVisible();
  // Each widget asks for its data when it comes into sight.
  for (const title of TITLES) {
    const widget = page.getByRole("region", { name: title, exact: true });
    await widget.scrollIntoViewIfNeeded();
    await expect(widget.getByText("Cargando datos…")).toHaveCount(0);
  }
  // The one furthest from its goal is named in the first line: the data arrived.
  await expect(page.getByText(/^A Costa le faltan/)).toBeVisible();
}

/** What came in has arrived: a place read halfway is not the one it will have. */
const atRest = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => document.getAnimations().filter(({ playState }) => playState !== "finished").length,
      ),
    )
    .toBe(0);

/** From the home of an empty workspace to the page, and back to a home that offers it no more. */
async function walk(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await expect(page.getByRole("button", { name: "Ver con datos de ejemplo" })).toBeVisible();
  await openSample(page);
  // No widget says it failed, and nothing goes off to the side.
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);

  await page.goto(HOME);
  await expect(page.getByRole("link", { name: /Metas del trimestre/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Ver con datos de ejemplo" })).toHaveCount(0);
}

test("on a computer, one click leaves a drawn page and the home stops offering it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await walk(page);
});

test("on a phone, one click leaves a drawn page and the home stops offering it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walk(page);
});

const offer = (page: Page) => page.getByRole("button", { name: "Ver con datos de ejemplo" });
const LEFTOVER = "Los datos del ejemplo anterior siguen en Conexiones: este trae otros aparte.";

/** An empty page first, and from there to the sample. */
async function emptyPageFirst(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await page.goto(`${HOME}/pages/new`);
  // Where the empty page is made, the other way is in sight too.
  await expect(offer(page)).toBeVisible();
  await page.getByLabel("Nombre").fill("pruebas");
  await page.getByRole("button", { name: "Crear página" }).click();
  await page.waitForURL(/\/pages\/[0-9a-f-]{36}$/);

  await page.goto(HOME);
  await expect(page.getByText("pruebas", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Conecta tus datos" })).toBeVisible();
  await openSample(page);

  await page.goto(HOME);
  await expect(page.getByRole("link", { name: /Metas del trimestre/ }).first()).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await page.goto(`${HOME}/pages/new`);
  await expect(page.getByRole("button", { name: "Crear página" })).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
}

test("on a computer, whoever made an empty page first still finds the sample", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await emptyPageFirst(page);
});

test("on a phone, whoever made an empty page first still finds the sample", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await emptyPageFirst(page);
});

test("asked for from two screens it is made once, and without its page it says what is left", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await completarPrimerArranque(page);
  const other = await page.context().newPage();
  await other.goto(`${HOME}/pages/new`);
  await expect(offer(other)).toBeVisible();
  await expect(other.getByText(LEFTOVER)).toHaveCount(0);
  await openSample(page);
  // This screen was open from before: it is taken to the same page.
  await offer(other).click();
  await other.waitForURL(`**${HOME}/p/metas-del-trimestre`);
  await other.close();
  await page.goto(`${HOME}/pages`);
  await expect(
    page.getByRole("table", { name: "Páginas del espacio" }).getByRole("row"),
  ).toHaveCount(2);

  await page.getByRole("button", { name: /Más acciones.*Metas del trimestre/ }).click();
  await page.getByRole("menuitem", { name: "Borrar" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Borrar" }).click();
  await expect(page.getByText("Todavía no hay páginas")).toBeVisible();
  for (const place of [HOME, `${HOME}/pages/new`]) {
    await page.goto(place);
    await expect(offer(page)).toBeVisible();
    await expect(page.getByText(LEFTOVER)).toBeVisible();
  }
});

test("the page just made is already in the menu, and the bar above says where one is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await completarPrimerArranque(page);
  await openSample(page);
  // Without loading the page again: the menu belongs to the frame, which was there from before.
  const menu = page.getByRole("navigation", { name: "Navegación principal" });
  await expect(menu.getByRole("link", { name: "Metas del trimestre" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // The page brings its own bar (ADR 0421): its name is there, and only once.
  await expect(page.getByRole("heading", { level: 1, name: "Metas del trimestre" })).toBeVisible();
});

test("the stores have their place before the data arrive, and keep it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await completarPrimerArranque(page);
  await openSample(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/data", async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  const stores = page.getByRole("region", { name: "Tiendas", exact: true });
  await expect(stores.getByText("Cargando datos…")).toBeVisible();
  const top = async () => (await stores.boundingBox())?.y;
  const before = await top();
  release();
  await expect(stores.getByRole("table")).toBeVisible();
  await expect(page.getByText(/^A Costa le faltan/)).toBeVisible();
  await atRest(page);
  expect(await top()).toBe(before);
});

test("choosing a store says what it is missing, product by product", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await completarPrimerArranque(page);
  await openSample(page);
  const products = page.getByRole("region", { name: "Por producto", exact: true });
  await expect(products).toContainText("Costa");
  const before = await products.getByRole("list").textContent();
  const north = page.getByRole("region", { name: "Tiendas", exact: true }).getByRole("button", {
    name: "Norte",
  });
  await expect(north).toHaveAttribute("aria-pressed", "false");
  await atRest(page);
  const place = await north.boundingBox();
  await north.click();
  await expect(products).toContainText("Norte");
  await expect(products.getByRole("list")).not.toHaveText(before ?? "");
  await expect(north).toHaveAttribute("aria-pressed", "true");
  // The way back to the page's values appears without pushing down what was just touched.
  const back = page.getByRole("button", { name: "Volver a los valores de la página", exact: true });
  await expect(back).toBeVisible();
  await atRest(page);
  expect(await north.boundingBox()).toEqual(place);

  // What weighs the most comes first, also in a store that is over its goal.
  await page
    .getByRole("region", { name: "Tiendas", exact: true })
    .getByRole("button", { name: "Sur" })
    .click();
  await expect(products).toContainText("Sur");
  const figures = async () =>
    (await products.getByRole("listitem").locator("span:last-child").allTextContents())
      .slice(0, -1)
      .map((text) => Number(text.replaceAll(/[^\d]/g, "")));
  await expect
    .poll(async () => {
      const list = await figures();
      return list.length > 1 && list.every((one, at) => at === 0 || one <= (list[at - 1] ?? 0));
    })
    .toBe(true);
});
