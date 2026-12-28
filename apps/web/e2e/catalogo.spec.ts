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
 * El catálogo de una conexión de punta a punta (tarea 7 de F1), contra el Postgres de los
 * recorridos y con el conector de verdad. La fuente tiene mil tablas inventadas, repartidas en
 * diez esquemas, y la pantalla tiene que explorarlas y buscar sin trabarse. Cada petición de la
 * pantalla va por la API del catálogo, igual que las del agente: se comprueba mirando la red.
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

/** El texto "Mostrando A de B", exacto. Los miles pueden llevar punto según el idioma. */
const mostrando = (a: number, b: number) => {
  const numero = (n: number) => String(n).replace(/(\d)(\d{3})$/, "$1\\.?$2");
  return new RegExp(`^Mostrando ${numero(a)} de ${numero(b)}$`);
};

/** Las peticiones que la pantalla hace a la API, para comprobar que no usa otro camino. */
function vigilarLaRed(page: Page): string[] {
  const vistas: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) vistas.push(`${request.method()} ${url.pathname}`);
  });
  return vistas;
}

/**
 * Cuánto pesa cada lista que la pantalla recibe (sin comprimir). Una página de la lista no trae
 * columnas: si alguien la cambia para mandar la foto entera, el tope de abajo lo nota.
 */
function pesarListas(page: Page): number[] {
  const pesos: number[] = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.endsWith("/catalog") || response.request().method() !== "GET") return;
    try {
      pesos.push((await response.body()).length);
    } catch {
      // Una respuesta cancelada por una búsqueda nueva no tiene cuerpo.
    }
  });
  return pesos;
}

/** Una página de 50 recursos, sin columnas, pesa unos 7 KB; mil tablas con columnas, megas. */
const TOPE_LISTA_BYTES = 16 * 1024;

/** Un teléfono de gama baja: el procesador cuatro veces más lento y una red móvil lenta. */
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

  // Sin sesión no se entra a nada del catálogo.
  expect((await request.get(catalogo)).status()).toBe(401);
  expect((await request.post(`${catalogo}/refresh`)).status()).toBe(401);

  // Antes de leerlo no hay foto, y pedirla no la crea.
  const vacia = await page.request.get(catalogo);
  expect(vacia.status()).toBe(200);
  expect(await vacia.json()).toEqual({ catalog: null });

  const red = vigilarLaRed(page);
  const pesos = pesarListas(page);
  await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
  await expect(page.getByRole("heading", { name: "Catálogo de la fuente" })).toBeVisible();
  await expect(page.getByText("Todavía no se leyó el catálogo de esta fuente.")).toBeVisible();

  // Leer el catálogo: una sola vez va a la fuente.
  await page.getByRole("button", { name: "Leer catálogo" }).click();
  await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();
  await expect(page.getByTestId("catalog-item")).toHaveCount(50);
  await expect(page.getByText(/Leído el /)).toBeVisible();

  // Buscar por el nombre de una tabla.
  const buscar = page.getByLabel("Buscar en el catálogo");
  const antes = Date.now();
  await buscar.fill("tabla_0420");
  await expect(page.getByText(mostrando(1, 1))).toBeVisible();
  const demora = Date.now() - antes;
  await expect(page.getByTestId("catalog-item")).toHaveCount(1);
  await expect(page.getByTestId("catalog-item")).toContainText(`${FUENTE.nombre}_04.tabla_0420`);
  // Con la espera de tecleo y la ida y vuelta, una búsqueda entre mil tablas responde en un
  // instante para quien la usa.
  expect(demora).toBeLessThan(3000);

  // Abrir la tabla muestra sus columnas, que se piden aparte.
  await page.getByTestId("catalog-item").getByRole("button").click();
  await expect(page.getByText("monto", { exact: true })).toBeVisible();
  await expect(page.getByText("region", { exact: true })).toBeVisible();
  await expect(page.getByText(/numeric/)).toBeVisible();

  // Buscar por varias palabras y por una columna.
  await buscar.fill("tabla_042 catalogo_04");
  await expect(page.getByText(mostrando(10, 10))).toBeVisible();
  await buscar.fill("region");
  await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();
  await expect(page.getByText("Calza por: region").first()).toBeVisible();
  await buscar.fill("tabla_9999");
  await expect(page.getByText("Nada calza con la búsqueda.")).toBeVisible();
  await expect(page.getByTestId("catalog-item")).toHaveCount(0);

  // Por grupo y por páginas, hasta el final.
  await buscar.fill("");
  await expect(page.getByText(mostrando(50, TOTAL))).toBeVisible();
  await page.getByLabel("Grupo").selectOption({ label: `${FUENTE.nombre}_03 (${POR_ESQUEMA})` });
  await expect(page.getByText(mostrando(50, POR_ESQUEMA))).toBeVisible();
  await page.getByRole("button", { name: "Mostrar más" }).click();
  await expect(page.getByText(mostrando(POR_ESQUEMA, POR_ESQUEMA))).toBeVisible();
  await expect(page.getByTestId("catalog-item")).toHaveCount(POR_ESQUEMA);
  await expect(page.getByRole("button", { name: "Mostrar más" })).toHaveCount(0);

  // Todo lo anterior pasó por la API del catálogo y por nada más.
  const delCatalogo = red.filter((linea) => linea.includes("/catalog"));
  expect(delCatalogo.length).toBeGreaterThan(5);
  for (const linea of red) {
    expect(linea).toMatch(
      new RegExp(`^(GET|POST) ${API}/connections/${conexion}/catalog(/refresh|/resource)?$`),
    );
  }
  expect(red.filter((linea) => linea.startsWith("POST")).length).toBe(1);
  // Ninguna lista que recibió la pantalla trae la foto entera: se mide para que no vuelva.
  expect(pesos.length).toBeGreaterThan(5);
  expect(Math.max(...pesos)).toBeLessThan(TOPE_LISTA_BYTES);

  // La misma lista por la API, como la pediría el agente.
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
    // La foto no cambia sola: explorar no consulta la fuente.
    await page.getByLabel("Buscar en el catálogo").fill("tabla_nueva_de_hoy");
    await expect(page.getByText("Nada calza con la búsqueda.")).toBeVisible();

    await page.getByRole("button", { name: "Actualizar catálogo" }).click();
    await expect(page.getByText(mostrando(1, 1))).toBeVisible();
    await expect(page.getByTestId("catalog-item")).toContainText("tabla_nueva_de_hoy");
  } finally {
    // La fuente se arma una vez por archivo: la tabla de más se quita para no afectar a otros.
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

    // En un teléfono lento, abrir la pantalla y buscar entre mil tablas sigue siendo cosa de un
    // momento. Los topes tienen holgura para una máquina cargada; hoy toma menos de un segundo.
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

    // Ni la página ni la lista se salen del ancho de la pantalla.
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
  // La respuesta es la de `refreshCatalog` cuando el conector trae ayuda (`catalog.test.ts`): aquí se
  // mira lo que hace la pantalla con ella.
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
