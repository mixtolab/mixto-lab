import type { IncomingMessage, ServerResponse } from "node:http";
import { startSimulatedService } from "@mixto/connector-api/testing";
import { conformanceFixture } from "@mixto/connectors/conformance";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Cargar un recurso de una API, consultarlo con SQL y refrescarlo a mano, de punta a punta (tarea
 * 28 de F1, ADR 0091). La pantalla de recursos sale del manifiesto del conector, igual que la de
 * archivos: no hay una línea de la pantalla sobre este conector. El servicio es de mentira, con
 * pedidos inventados, y escucha en un puerto que pide el sistema. Aquí se cambian sus datos entre
 * la carga y el refresco, y se le rompe una página para ver que la tabla anterior queda entera.
 */
const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;

test.beforeEach(async () => {
  await resetInstallation();
});

type Pedido = Record<string, unknown>;

const pedido = (id: number, region: string, monto: number, cliente: string): Pedido => ({
  id,
  region,
  monto,
  cliente: { nombre: cliente },
});

/** Cómo responde `/pedidos`: de a dos por página, y se le puede romper una página. */
function servicioDePedidos() {
  const estado = {
    filas: [
      pedido(1, "norte", 100, "Ana Ruiz"),
      pedido(2, "sur", 200, "Beto Gil"),
      pedido(3, "norte", 300, "Carla Paz"),
      pedido(4, "centro", 400, "Dani Soto"),
      pedido(5, "sur", 500, "Eli Mora"),
    ] as Pedido[],
    fallaEnPagina: null as number | null,
  };
  const manejar =
    (clave: () => string) =>
    async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
      const responder = (codigo: number, cuerpo: unknown) => {
        response.writeHead(codigo, { "content-type": "application/json" });
        response.end(JSON.stringify(cuerpo));
      };
      if (request.headers.authorization !== `Bearer ${clave()}`) {
        return responder(401, { error: "credencial no válida" });
      }
      const pagina = Number(url.searchParams.get("pagina") ?? 1);
      if (estado.fallaEnPagina === pagina) return responder(500, { error: "falla de pedidos" });
      const tamano = Number(url.searchParams.get("tamano") ?? 2);
      return responder(200, {
        datos: estado.filas.slice((pagina - 1) * tamano, pagina * tamano),
      });
    };
  return { estado, manejar };
}

/** Crea la conexión al servicio por la API de la app: lo que se prueba aquí es el recurso. */
async function crearConexion(page: Page, direccion: string, clave: string): Promise<string> {
  const creada = await page.request.post(`${API}/connections`, {
    data: {
      name: "Servicio de pedidos",
      connectorId: "http-json",
      config: { baseUrl: direccion, authType: "bearer", token: clave, allowPlainHttp: true },
    },
  });
  expect(creada.status()).toBe(201);
  return ((await creada.json()) as { connection: { id: string } }).connection.id;
}

const formulario = (page: Page) => page.getByTestId("resource-form");

/** Llena el formulario del recurso con las opciones de `/pedidos` (paginado por número de página). */
async function llenarOpciones(page: Page, tabla: string): Promise<void> {
  const form = formulario(page);
  await form.getByTestId("table-name").fill(tabla);
  await form.getByLabel("Ruta", { exact: true }).fill("/pedidos");
  await form.getByLabel("Dónde están los registros", { exact: true }).fill("datos");
  await form
    .getByLabel("Paginación", { exact: true })
    .selectOption({ label: "Por número de página" });
  await form.getByLabel("Registros por página", { exact: true }).fill("2");
  await form.getByText("Más opciones").click();
  await form.getByLabel("Parámetro del tamaño de página", { exact: true }).fill("tamano");
  await form.getByLabel("Parámetro del número de página", { exact: true }).fill("pagina");
}

/** Que la página no se desplace de lado: lo que sobra de ancho va dentro de su propio recuadro. */
async function sinDesplazamientoHorizontal(page: Page): Promise<void> {
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(sobra).toBeLessThanOrEqual(0);
}

test("cargar un recurso, consultarlo con SQL y refrescarlo a mano; un refresco que falla deja la tabla anterior", async ({
  page,
}) => {
  let clave = "";
  const pedidos = servicioDePedidos();
  const servicio = await startSimulatedService({ tables: conformanceFixture().tables });
  clave = servicio.tokens.reader;
  servicio.route(
    "/pedidos",
    pedidos.manejar(() => clave),
  );
  try {
    await completarPrimerArranque(page);
    const conexion = await crearConexion(page, servicio.baseUrl, clave);
    await page.goto(`${LISTA}/${conexion}`);

    // La pantalla de recursos sale del manifiesto: sin tablas, con su botón para cargar la primera.
    const panel = page.getByTestId("resources-panel");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("files-panel")).toHaveCount(0);
    await expect(page.getByTestId("no-tables")).toBeVisible();

    // Cargar pide ver antes cómo se leería: sin eso, el botón no se activa.
    await panel.getByTestId("open-form").click();
    await llenarOpciones(page, "pedidos");
    await expect(page.getByTestId("load-button")).toBeDisabled();
    await page.getByTestId("preview-button").click();
    const columnas = page.getByTestId("preview-columns");
    await expect(columnas).toBeVisible();
    for (const [columna, tipo] of [
      ["id", "integer"],
      ["region", "text"],
      ["monto", "integer"],
      ["cliente.nombre", "text"],
    ] as const) {
      await expect(columnas.getByTestId(`type-${columna}`)).toHaveValue(tipo);
    }
    await expect(page.getByTestId("preview-rows")).toContainText("Ana Ruiz");
    // Cambiar una opción deja de valer lo que se vio.
    await formulario(page).getByLabel("Ruta", { exact: true }).fill("/otros");
    await expect(page.getByTestId("preview-stale")).toBeVisible();
    await expect(page.getByTestId("load-button")).toBeDisabled();
    // Esa ruta no existe en el servicio: lo dice, y no queda nada por cargar.
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.configuration",
    );
    await expect(page.getByTestId("load-button")).toBeDisabled();
    await formulario(page).getByLabel("Ruta", { exact: true }).fill("/pedidos");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("load-button")).toBeEnabled();

    // El monto es decimal, no entero: la persona lo corrige antes de cargar.
    await columnas.getByTestId("type-monto").selectOption("decimal");
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Listo: 5 filas en la tabla pedidos",
    );

    // La tabla queda a la vista, con sus columnas y cómo consultarla.
    const tabla = page.getByTestId("table-pedidos");
    await expect(tabla).toHaveAttribute("data-status", "ready");
    await expect(tabla).toContainText("5 filas");
    await expect(tabla).toContainText("4 columnas");
    await expect(tabla).toContainText("select * from pedidos");
    await expect(page.getByTestId("refresh-pedidos")).toBeVisible();
    await tabla.getByRole("button", { name: "Ver columnas" }).click();
    await expect(page.getByTestId("columns-pedidos")).toContainText("cliente.nombre");
    await expect(page.getByTestId("columns-pedidos")).toContainText("numeric");

    // Se consulta con SQL desde el editor de datasets, igual que cualquier otra fuente.
    await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
    await page.getByLabel("Nombre").fill("Pedidos por región");
    await expect(page.getByLabel("Conexión")).toContainText("Servicio de pedidos");
    await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
    await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
    const urlDataset = page.url();
    const consulta = page.getByRole("textbox", { name: "Texto de la consulta" });
    await consulta.click();
    await page.keyboard.insertText(
      `select region, count(*) as pedidos, sum(monto) as total, min("cliente.nombre") as primero from pedidos group by region order by region`,
    );
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    const resultados = page.getByRole("region", { name: "Resultados de la consulta" });
    await expect(page.getByText("3 filas", { exact: true })).toBeVisible();
    await expect(resultados).toContainText("centro");
    await expect(resultados).toContainText("Dani Soto");
    await expect(resultados).toContainText("700");
    await page.keyboard.press("ControlOrMeta+s");

    // Cambian los datos del servicio: un pedido nuevo y un monto distinto. Refrescar a mano los trae.
    pedidos.estado.filas.push(pedido(6, "centro", 600, "Fede Lara"));
    pedidos.estado.filas[0] = pedido(1, "norte", 111, "Ana Ruiz");
    await page.goto(`${LISTA}/${conexion}`);
    const antes = await page.getByTestId("summary-pedidos").textContent();
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Refrescada: 6 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toContainText("6 filas");
    expect(await page.getByTestId("summary-pedidos").textContent()).not.toBe(antes);

    await page.goto(urlDataset);
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    await expect(page.getByRole("region", { name: "Resultados de la consulta" })).toContainText(
      "1000",
    );

    // Un refresco que falla a mitad de camino (la segunda página da 500): lo dice, y lo que se
    // consultaba antes sigue ahí, entero.
    pedidos.estado.filas.push(pedido(7, "sur", 700, "Gabi Ortiz"));
    pedidos.estado.fallaEnPagina = 2;
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.unavailable",
    );
    const fallida = page.getByTestId("table-pedidos");
    await expect(fallida).toHaveAttribute("data-status", "failed");
    await expect(fallida).toContainText("6 filas");
    await expect(page.getByTestId("failed-pedidos")).toContainText(
      "Se sigue consultando lo que se había cargado antes",
    );
    await page.goto(urlDataset);
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    await expect(page.getByText("3 filas", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Resultados de la consulta" })).toContainText(
      "1000",
    );

    // Cuando el servicio vuelve, el refresco siguiente deja todo y limpia el error.
    pedidos.estado.fallaEnPagina = null;
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Refrescada: 7 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");

    // Cambiar cómo se carga parte de lo que se usó la vez anterior.
    await page.getByTestId("change-pedidos").click();
    await expect(page.getByTestId("table-name")).toHaveValue("pedidos");
    await expect(page.getByTestId("table-name")).toBeDisabled();
    await expect(formulario(page).getByLabel("Ruta", { exact: true })).toHaveValue("/pedidos");
    await page.getByRole("button", { name: "Cerrar", exact: true }).click();

    // Una carga nueva con el nombre de una tabla que ya existe no la reemplaza: la pantalla
    // muestra el choque y deja elegir otro nombre o reemplazarla.
    await page.getByTestId("open-form").click();
    await llenarOpciones(page, "pedidos");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("load-button")).toBeEnabled();
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "table_exists",
    );
    await expect(page.getByTestId("table-clash")).toBeVisible();
    await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");
    // Elegir otro nombre deja el choque atrás y lleva al campo del nombre.
    await page.getByTestId("rename-table").click();
    await expect(page.getByTestId("table-clash")).toHaveCount(0);
    await expect(page.getByTestId("table-name")).toBeFocused();
    // Con el mismo nombre vuelve a chocar. Reemplazar lo dice con todas sus letras, y carga.
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("table-clash")).toBeVisible();
    await page.getByTestId("replace-table").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Listo: 7 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");

    // La clave del servicio no vuelve por ninguna ruta de recursos ni por la pantalla.
    for (const ruta of [
      `${API}/connections/${conexion}/resources`,
      `${API}/connections/${conexion}`,
    ]) {
      const respuesta = await page.request.get(ruta);
      expect(respuesta.status()).toBe(200);
      expect(await respuesta.text()).not.toContain(clave);
    }
    expect(await page.content()).not.toContain(clave);

    // En un teléfono, la pantalla no se desplaza de lado.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("open-form").click();
    await llenarOpciones(page, "otra_tabla");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("preview-rows")).toBeVisible();
    await sinDesplazamientoHorizontal(page);

    // Quitar la tabla pide confirmación y la deja de ofrecer.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("remove-pedidos").click();
    await page.getByTestId("remove-yes-pedidos").click();
    await expect(page.getByTestId("no-tables")).toBeVisible();

    // Nada de esto escribió en el servicio.
    expect(servicio.stats.writes).toBe(0);
  } finally {
    await servicio.close();
  }
});
