import {
  SIM_FILES_READ_ONLY_SCOPE,
  SIM_READ_ONLY_SCOPE,
  sheetsConfig,
  startSimulatedSheets,
} from "@mixto/connector-online-spreadsheet/testing";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Loading a sheet of an online spreadsheet, querying it with SQL and refreshing it by hand, end to
 * end (task 23 of F1, ADR 0095). There is not one line of the screen about this connector: the
 * connection form and the sheet form come from its manifest, and the load, the query and the
 * refresh are those of task 28. The provider is fake (with made-up data) and listens on a port it
 * asks of the system. Here the spreadsheet is edited between the load and the refresh, and its
 * response is broken to see that the previous table stays whole.
 */
const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;

test.beforeEach(async () => {
  await resetInstallation();
});

type Fila = (string | number | null)[];

const ENCABEZADO: Fila = ["id", "region", "monto", "cliente"];
const PEDIDOS: Fila[] = [
  [1, "norte", 100, "Ana Ruiz"],
  [2, "sur", 200, "Beto Gil"],
  [3, "norte", 300, "Carla Paz"],
  [4, "centro", 400, "Dani Soto"],
  [5, "sur", 500, "Eli Mora"],
];

const formulario = (page: Page) => page.getByTestId("resource-form");

test("cargar una hoja, consultarla con SQL y refrescarla a mano; una falla del proveedor deja la tabla anterior", async ({
  page,
}) => {
  const proveedor = await startSimulatedSheets();
  const { credentials } = proveedor.accounts.reader;
  const planilla = proveedor.addSpreadsheet(
    [{ name: "Pedidos", rows: [ENCABEZADO, ...PEDIDOS.map((fila) => [...fila])] }],
    [proveedor.accounts.reader],
  );
  const hoja = planilla.sheets[0];
  if (!hoja) throw new Error("La hoja no existe");
  try {
    await completarPrimerArranque(page);
    const creada = await page.request.post(`${API}/connections`, {
      data: {
        name: "Planilla de pedidos",
        connectorId: "online-spreadsheet",
        // The connector builds the provider and its addresses: the test only says which
        // spreadsheet.
        config: {
          ...sheetsConfig(proveedor, proveedor.accounts.reader),
          testSpreadsheet: planilla.id,
        },
      },
    });
    expect(creada.status()).toBe(201);
    const conexion = ((await creada.json()) as { connection: { id: string } }).connection.id;
    await page.goto(`${LISTA}/${conexion}`);

    // The resources screen comes from the manifest: without tables, with its button to load the
    // first.
    await expect(page.getByTestId("resources-panel")).toBeVisible();
    await expect(page.getByTestId("files-panel")).toHaveCount(0);
    await expect(page.getByTestId("no-tables")).toBeVisible();

    // Choose the spreadsheet, the sheet and the range; with the first row as headers by default.
    await page.getByTestId("open-form").click();
    const form = formulario(page);
    await form.getByTestId("table-name").fill("pedidos");
    await form.getByLabel("Planilla", { exact: true }).fill(planilla.id);
    await form.getByLabel("Hoja", { exact: true }).fill("Pedidos");
    await expect(form.getByLabel("La primera fila trae los encabezados")).toBeChecked();
    await expect(page.getByTestId("load-button")).toBeDisabled();

    // A sheet that does not exist is said before loading, and nothing is left to load.
    await form.getByLabel("Hoja", { exact: true }).fill("No existe");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.configuration",
    );
    await expect(page.getByTestId("load-button")).toBeDisabled();

    // With the sheet right, the types are inferred and can be corrected as in any table.
    await form.getByLabel("Hoja", { exact: true }).fill("Pedidos");
    await page.getByTestId("preview-button").click();
    const columnas = page.getByTestId("preview-columns");
    await expect(columnas).toBeVisible();
    for (const [columna, tipo] of [
      ["id", "integer"],
      ["region", "text"],
      ["monto", "integer"],
      ["cliente", "text"],
    ] as const) {
      await expect(columnas.getByTestId(`type-${columna}`)).toHaveValue(tipo);
    }
    await expect(page.getByTestId("preview-rows")).toContainText("Ana Ruiz");
    await columnas.getByTestId("type-monto").selectOption("decimal");
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Listo: 5 filas en la tabla pedidos",
    );
    const tabla = page.getByTestId("table-pedidos");
    await expect(tabla).toHaveAttribute("data-status", "ready");
    await expect(tabla).toContainText("5 filas");
    await expect(tabla).toContainText("4 columnas");

    // It is queried with SQL from the dataset editor, like any other source.
    await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
    await page.getByLabel("Nombre").fill("Pedidos por región");
    await expect(page.getByLabel("Conexión")).toContainText("Planilla de pedidos");
    await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
    await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
    const urlDataset = page.url();
    const consulta = page.getByRole("textbox", { name: "Texto de la consulta" });
    await consulta.click();
    await page.keyboard.insertText(
      "select region, count(*) as pedidos, sum(monto) as total, min(cliente) as primero from pedidos group by region order by region",
    );
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    const resultados = page.getByRole("region", { name: "Resultados de la consulta" });
    await expect(page.getByText("3 filas", { exact: true })).toBeVisible();
    await expect(resultados).toContainText("centro");
    await expect(resultados).toContainText("Dani Soto");
    await expect(resultados).toContainText("700");
    await page.keyboard.press("ControlOrMeta+s");

    // Someone edits the spreadsheet: a new order and a different amount. Refreshing by hand brings
    // them.
    hoja.rows = [
      ENCABEZADO,
      [1, "norte", 111, "Ana Ruiz"],
      ...PEDIDOS.slice(1).map((fila) => [...fila]),
      [6, "centro", 600, "Fede Lara"],
    ];
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Refrescada: 6 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toContainText("6 filas");
    await page.goto(urlDataset);
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    await expect(page.getByRole("region", { name: "Resultados de la consulta" })).toContainText(
      "1000",
    );

    // The provider fails (cuts the response): it says so, and what was queried is still there,
    // whole.
    proveedor.intercept = ({ path }) =>
      path.includes("/values/") ? { status: 200, cut: true } : undefined;
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.unavailable",
    );
    await expect(page.getByTestId("table-pedidos")).toContainText("6 filas");
    await page.goto(urlDataset);
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    await expect(page.getByText("3 filas", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Resultados de la consulta" })).toContainText(
      "1000",
    );

    // When the provider comes back, the next refresh works.
    proveedor.intercept = null;
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Refrescada: 6 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");

    // The account key does not come back through any route or through the screen.
    const llave = (JSON.parse(credentials) as { private_key: string }).private_key;
    const linea = llave.split("\n").find((texto) => texto.length > 20) ?? "";
    for (const ruta of [
      `${API}/connections/${conexion}/resources`,
      `${API}/connections/${conexion}`,
    ]) {
      const respuesta = await page.request.get(ruta);
      expect(respuesta.status()).toBe(200);
      const texto = await respuesta.text();
      expect(texto).not.toContain(linea);
      expect(texto).not.toContain("private_key");
    }
    expect(await page.content()).not.toContain(linea);

    // Only the read permission was asked for and nothing wrote to the spreadsheet.
    expect(new Set(proveedor.stats.scopes)).toEqual(new Set([SIM_READ_ONLY_SCOPE]));
    expect(proveedor.stats.writes).toBe(0);
  } finally {
    await proveedor.close();
  }
});

test("la prueba de conexión advierte si la cuenta puede editar la planilla, y no si solo la lee", async ({
  page,
}) => {
  const proveedor = await startSimulatedSheets();
  const lectora = proveedor.accounts.reader;
  const editora = proveedor.accounts.editor;
  const compartida = proveedor.addSpreadsheet(
    [{ name: "Pedidos", rows: [ENCABEZADO, ...PEDIDOS.map((fila) => [...fila])] }],
    [lectora],
    [editora],
  );
  try {
    await completarPrimerArranque(page);
    const crear = async (nombre: string, cuenta: typeof lectora) => {
      const creada = await page.request.post(`${API}/connections`, {
        data: {
          name: nombre,
          connectorId: "online-spreadsheet",
          config: { ...sheetsConfig(proveedor, cuenta), testSpreadsheet: compartida.id },
        },
      });
      expect(creada.status()).toBe(201);
      return ((await creada.json()) as { connection: { id: string } }).connection.id;
    };
    const comoLectora = await crear("Planilla, cuenta lectora", lectora);
    const comoEditora = await crear("Planilla, cuenta editora", editora);

    // An account that only reads: the spreadsheets it sees were looked at and none is edited.
    await page.goto(`${LISTA}/${comoLectora}`);
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "not_detected");

    // An editor account: the test keeps working and warns with the screen's text.
    await page.goto(`${LISTA}/${comoEditora}`);
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "detected");
    await expect(page.getByText("Esta credencial puede escribir en la fuente.")).toBeVisible();
    await expect(page.getByText("compártela solo como lectora", { exact: false })).toBeVisible();

    // If the second permission is not granted, the test says it could not be checked and the
    // connection keeps being used.
    proveedor.deniedScopes.add(SIM_FILES_READ_ONLY_SCOPE);
    await page.goto(`${LISTA}/${comoEditora}`);
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "unknown");
    await expect(
      page.getByText("No se pudo comprobar si la credencial puede escribir."),
    ).toBeVisible();
    // With its reason: the second permission was not granted.
    await expect(page.getByText("La credencial no tiene permiso para esto.")).toBeVisible();
    await page.goto(`${LISTA}/${comoEditora}`);
    await expect(page.getByTestId("resources-panel")).toBeVisible();
  } finally {
    await proveedor.close();
  }
});
