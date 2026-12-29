import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import {
  agregarTabla,
  borrarFuente,
  borrarTabla,
  conectarFuente,
  crearFuente,
  crearTablasMasivas,
} from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * A connection's catalog end to end (task 7 of F1), against the walkthroughs' Postgres and with the
 * real connector. The source has a thousand made-up tables, spread over ten schemas, and the screen
 * has to browse them and search without stalling. Each request of the screen goes through the
 * catalog API, the same as the agent's: it is checked by watching the network.
 */
const FUENTE = { nombre: "recorrido_catalogo", clave: "clave-inventada-de-catalogo-8246" };
const ESQUEMAS = 10;
const POR_ESQUEMA = 100;
const TOTAL = ESQUEMAS * POR_ESQUEMA;
const API = `/api/w/${ESPACIO.direccion}`;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {});
  await crearTablasMasivas(FUENTE, { esquemas: ESQUEMAS, porEsquema: POR_ESQUEMA });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

/** The text "Mostrando A de B", exact. Thousands may carry a period depending on the language. */
const mostrando = (a: number, b: number) => {
  const numero = (n: number) => String(n).replace(/(\d)(\d{3})$/, "$1\\.?$2");
  return new RegExp(`^Mostrando ${numero(a)} de ${numero(b)}$`);
};

/** The requests the screen makes to the API, to check it uses no other path. */
function vigilarLaRed(page: Page): string[] {
  const vistas: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) vistas.push(`${request.method()} ${url.pathname}`);
  });
  return vistas;
}

/**
 * How much each list the screen receives weighs (uncompressed). A page of the list brings no
 * columns: if someone changes it to send the whole snapshot, the cap below notices.
 */
function pesarListas(page: Page): number[] {
  const pesos: number[] = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.endsWith("/catalog") || response.request().method() !== "GET") return;
    try {
      pesos.push((await response.body()).length);
    } catch {
      // A response cancelled by a new search has no body.
    }
  });
  return pesos;
}

/**
 * A page of 50 resources, without columns, weighs some 7 KB; a thousand tables with columns,
 * megabytes.
 */
const TOPE_LISTA_BYTES = 16 * 1024;

/** A low-end phone: the processor four times slower and a slow mobile network. */
async function comoTelefonoLento(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
}

test("una fuente con mil tablas se lee una vez y se explora y busca con fluidez", async ({
  page,
  request,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente de mil tablas");
  const catalogo = `${API}/connections/${conexion}/catalog`;

  // Without a session nothing of the catalog can be entered.
  expect((await request.get(catalogo)).status()).toBe(401);
  expect((await request.post(`${catalogo}/refresh`)).status()).toBe(401);

  // Before reading it there is no snapshot, and asking for it does not create it.
  const vacia = await page.request.get(catalogo);
  expect(vacia.status()).toBe(200);
  expect(await vacia.json()).toEqual({ catalog: null });

  const red = vigilarLaRed(page);
  const pesos = pesarListas(page);
  await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
  await expect(page.getByRole("heading", { name: "Catálogo de la fuente" })).toBeVisible();
  await expect(page.getByText("Todavía no se leyó el catálogo de esta fuente.")).toBeVisible();

  // Reading the catalog: it goes to the source only once.
  await page.getByRole("button", { name: "Leer catálogo" }).click();
  await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();
  await expect(page.getByTestId("catalog-item")).toHaveCount(50);
  await expect(page.getByText(/Leído el /)).toBeVisible();

  // Search by a table's name.
  const buscar = page.getByLabel("Buscar en el catálogo");
  const antes = Date.now();
  await buscar.fill("tabla_0420");
  await expect(page.getByText(mostrando(1, 1))).toBeVisible();
  const demora = Date.now() - antes;
  await expect(page.getByTestId("catalog-item")).toHaveCount(1);
  await expect(page.getByTestId("catalog-item")).toContainText(`${FUENTE.nombre}_04.tabla_0420`);
  // With the typing wait and the round trip, a search among a thousand tables responds in an
  // instant for whoever uses it.
  expect(demora).toBeLessThan(3000);

  // Opening the table shows its columns, which are asked for separately.
  await page.getByTestId("catalog-item").getByRole("button").click();
  await expect(page.getByText("monto", { exact: true })).toBeVisible();
  await expect(page.getByText("region", { exact: true })).toBeVisible();
  await expect(page.getByText(/numeric/)).toBeVisible();

  // Search by several words and by a column.
  await buscar.fill("tabla_042 catalogo_04");
  await expect(page.getByText(mostrando(10, 10))).toBeVisible();
  await buscar.fill("region");
  await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();
  await expect(page.getByText("Calza por: region").first()).toBeVisible();
  await buscar.fill("tabla_9999");
  await expect(page.getByText("Nada calza con la búsqueda.")).toBeVisible();
  await expect(page.getByTestId("catalog-item")).toHaveCount(0);

  // By group and by pages, to the end.
  await buscar.fill("");
  await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();
  await page.getByLabel("Grupo").selectOption({ label: `${FUENTE.nombre}_03 (${POR_ESQUEMA})` });
  await expect(page.getByText(mostrando(50, POR_ESQUEMA))).toBeVisible();
  await page.getByRole("button", { name: "Mostrar más" }).click();
  await expect(page.getByText(mostrando(POR_ESQUEMA, POR_ESQUEMA))).toBeVisible();
  await expect(page.getByTestId("catalog-item")).toHaveCount(POR_ESQUEMA);
  await expect(page.getByRole("button", { name: "Mostrar más" })).toHaveCount(0);

  // All of the above went through the catalog API and nothing else.
  const delCatalogo = red.filter((linea) => linea.includes("/catalog"));
  expect(delCatalogo.length).toBeGreaterThan(5);
  for (const linea of red) {
    expect(linea).toMatch(
      new RegExp(`^(GET|POST) ${API}/connections/${conexion}/catalog(/refresh|/resource)?$`),
    );
  }
  expect(red.filter((linea) => linea.startsWith("POST")).length).toBe(1);
  // No list the screen received brings the whole snapshot: it is measured so it does not come back.
  expect(pesos.length).toBeGreaterThan(5);
  expect(Math.max(...pesos)).toBeLessThan(TOPE_LISTA_BYTES);

  // The same list through the API, as the agent would ask for it.
  const porApi = await page.request.get(`${catalogo}?q=tabla_0420`);
  const cuerpo = (await porApi.json()) as {
    catalog: { total: number; resourceCount: number; resources: { path: string[] }[] };
  };
  expect(cuerpo.catalog).toMatchObject({ total: 1, resourceCount: TOTAL });
  expect(cuerpo.catalog.resources[0]?.path).toEqual([`${FUENTE.nombre}_04`, "tabla_0420"]);
  const unRecurso = await page.request.get(
    `${catalogo}/resource?path=${encodeURIComponent(JSON.stringify([`${FUENTE.nombre}_04`, "tabla_0420"]))}`,
  );
  expect(unRecurso.status()).toBe(200);
  const noExiste = await page.request.get(
    `${catalogo}/resource?path=${encodeURIComponent(JSON.stringify(["nada", "nada"]))}`,
  );
  expect(noExiste.status()).toBe(404);
  expect((await page.request.get(`${catalogo}/resource?path=sin-lista`)).status()).toBe(400);
});

test("actualizar el catálogo trae lo que cambió en la fuente", async ({ page }) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente que cambia");
  await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
  await page.getByRole("button", { name: "Leer catálogo" }).click();
  await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();

  await agregarTabla(FUENTE, `${FUENTE.nombre}_00`, "tabla_nueva_de_hoy");
  try {
    // The snapshot does not change on its own: browsing does not query the source.
    await page.getByLabel("Buscar en el catálogo").fill("tabla_nueva_de_hoy");
    await expect(page.getByText("Nada calza con la búsqueda.")).toBeVisible();

    await page.getByRole("button", { name: "Actualizar catálogo" }).click();
    await expect(page.getByText(mostrando(1, 1))).toBeVisible();
    await expect(page.getByTestId("catalog-item")).toContainText("tabla_nueva_de_hoy");
  } finally {
    // The source is built once per file: the extra table is removed so as not to affect others.
    await borrarTabla(`${FUENTE.nombre}_00`, "tabla_nueva_de_hoy");
  }
});

test.describe("en un teléfono", () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true });

  test("el catálogo se lee y se busca sin desbordar la pantalla", async ({ page }) => {
    await completarPrimerArranque(page);
    const conexion = await conectarFuente(page.request, FUENTE, "Fuente en el teléfono");
    expect((await page.request.post(`${API}/connections/${conexion}/catalog/refresh`)).ok()).toBe(
      true,
    );

    // On a slow phone, opening the screen and searching among a thousand tables is still a matter
    // of a moment. The caps have slack for a loaded machine; today it takes less than a second.
    await comoTelefonoLento(page);
    let desde = Date.now();
    await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
    await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();
    expect(Date.now() - desde).toBeLessThan(6000);

    desde = Date.now();
    await page.getByLabel("Buscar en el catálogo").fill("tabla_0007");
    await expect(page.getByText(mostrando(1, 1))).toBeVisible();
    expect(Date.now() - desde).toBeLessThan(4000);
    await page.getByTestId("catalog-item").getByRole("button").click();
    await expect(page.getByText("monto", { exact: true })).toBeVisible();

    // Neither the page nor the list goes past the width of the screen.
    const medidas = await page.evaluate(() => ({
      pagina: document.documentElement.scrollWidth,
      ventana: document.documentElement.clientWidth,
    }));
    expect(medidas.pagina).toBeLessThanOrEqual(medidas.ventana);
    const lista = await page.getByTestId("catalog-list").boundingBox();
    expect(lista).not.toBeNull();
    expect((lista?.x ?? 0) + (lista?.width ?? 0)).toBeLessThanOrEqual(medidas.ventana);
    await expect(page.getByLabel("Grupo")).toBeVisible();
  });
});

test("si el conector no usa la cuenta, al leer el catálogo se ve por qué y qué hacer", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente que no acepta la cuenta");
  // The response is that of `refreshCatalog` when the connector brings help (`catalog.test.ts`): here
  // what is looked at is what the screen does with it.
  await page.route("**/catalog/refresh", (route) =>
    route.fulfill({
      status: 424,
      json: {
        error: {
          code: "source_error",
          message: "There is no way to check that the account only reads",
          details: {
            errorClass: "permission",
            help: {
              text: {
                es: "No se puede comprobar si esta cuenta solo lee.",
                en: "No way to check.",
              },
              code: "create user lectora;",
            },
          },
        },
      },
    }),
  );
  await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
  await page.getByRole("button", { name: "Leer catálogo" }).click();
  const aviso = page.getByRole("alert").filter({ has: page.getByTestId("source-help") });
  await expect(aviso).toContainText("No se puede comprobar si esta cuenta solo lee.");
  await expect(aviso.getByTestId("source-help-code")).toHaveText("create user lectora;");
});
