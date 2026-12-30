import type { IncomingMessage, ServerResponse } from "node:http";
import { startSimulatedService } from "@mixto/connector-api/testing";
import { conformanceFixture } from "@mixto/connectors/conformance";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Loading a resource of an API, querying it with SQL and refreshing it by hand, end to end (task 28
 * of F1, ADR 0091). The resources screen comes from the connector manifest, the same as the files
 * one: there is not one line of the screen about this connector. The service is fake, with made-up
 * orders, and listens on a port it asks of the system. Here its data is changed between the load
 * and the refresh, and one of its pages is broken to see that the previous table stays whole.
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

/** How `/pedidos` responds: two per page, and one page of it can be broken. */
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

/**
 * Creates the connection to the service through the app's API: what is tested here is the resource.
 */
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

/** Fills the resource form with the options of `/pedidos` (paginated by page number). */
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

/** That the page does not scroll sideways: what is left over in width goes inside its own box. */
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

    // The resources screen comes from the manifest: without tables, with its button to load the
    // first.
    const panel = page.getByTestId("resources-panel");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("files-panel")).toHaveCount(0);
    await expect(page.getByTestId("no-tables")).toBeVisible();

    // Loading asks to see first how it would be read: without that, the button is not enabled.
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
    // Changing an option invalidates what was seen.
    await formulario(page).getByLabel("Ruta", { exact: true }).fill("/otros");
    await expect(page.getByTestId("preview-stale")).toBeVisible();
    await expect(page.getByTestId("load-button")).toBeDisabled();
    // That route does not exist in the service: it says so, and nothing is left to load.
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.configuration",
    );
    await expect(page.getByTestId("load-button")).toBeDisabled();
    await formulario(page).getByLabel("Ruta", { exact: true }).fill("/pedidos");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("load-button")).toBeEnabled();

    // The amount is decimal, not integer: the person corrects it before loading.
    await columnas.getByTestId("type-monto").selectOption("decimal");
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Listo: 5 filas en la tabla pedidos",
    );

    // The table is left in view, with its columns and how to query it.
    const tabla = page.getByTestId("table-pedidos");
    await expect(tabla).toHaveAttribute("data-status", "ready");
    await expect(tabla).toContainText("5 filas");
    await expect(tabla).toContainText("4 columnas");
    await expect(tabla).toContainText("select * from pedidos");
    await expect(page.getByTestId("refresh-pedidos")).toBeVisible();
    await tabla.getByRole("button", { name: "Ver columnas" }).click();
    await expect(page.getByTestId("columns-pedidos")).toContainText("cliente.nombre");
    await expect(page.getByTestId("columns-pedidos")).toContainText("numeric");

    // It is queried with SQL from the dataset editor, like any other source.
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

    // The service data changes: a new order and a different amount. Refreshing by hand brings them.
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

    // A refresh that fails halfway (the second page gives 500): it says so, and what was queried
    // before is still there, whole.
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

    // When the service comes back, the next refresh leaves everything and clears the error.
    pedidos.estado.fallaEnPagina = null;
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Refrescada: 7 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");

    // Changing how it is loaded starts from what was used last time.
    await page.getByTestId("change-pedidos").click();
    await expect(page.getByTestId("table-name")).toHaveValue("pedidos");
    await expect(page.getByTestId("table-name")).toBeDisabled();
    await expect(formulario(page).getByLabel("Ruta", { exact: true })).toHaveValue("/pedidos");
    await page.getByRole("button", { name: "Cerrar", exact: true }).click();

    // A new load with the name of a table that already exists does not replace it: the screen shows
    // the clash and lets one choose another name or replace it.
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
    // Choosing another name leaves the clash behind and leads to the name field.
    await page.getByTestId("rename-table").click();
    await expect(page.getByTestId("table-clash")).toHaveCount(0);
    await expect(page.getByTestId("table-name")).toBeFocused();
    // With the same name it clashes again. Replacing says so in so many words, and loads.
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("table-clash")).toBeVisible();
    await page.getByTestId("replace-table").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Listo: 7 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");

    // The service key does not come back through any resource route or through the screen.
    for (const ruta of [
      `${API}/connections/${conexion}/resources`,
      `${API}/connections/${conexion}`,
    ]) {
      const respuesta = await page.request.get(ruta);
      expect(respuesta.status()).toBe(200);
      expect(await respuesta.text()).not.toContain(clave);
    }
    expect(await page.content()).not.toContain(clave);

    // On a phone, the screen does not scroll sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("open-form").click();
    await llenarOpciones(page, "otra_tabla");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("preview-rows")).toBeVisible();
    await sinDesplazamientoHorizontal(page);

    // Removing the table asks for confirmation and stops offering it.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("remove-pedidos").click();
    await page.getByTestId("remove-yes-pedidos").click();
    await expect(page.getByTestId("no-tables")).toBeVisible();

    // None of this wrote to the service.
    expect(servicio.stats.writes).toBe(0);
  } finally {
    await servicio.close();
  }
});
