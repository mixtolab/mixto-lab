import {
  CLOUD_FOLDER_PROVIDER,
  STORE_PROVIDER,
  startSimulatedLinks,
} from "@mixto/connector-remote-file/testing";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Reading a file of a folder shared by link, querying it with SQL and refreshing it, end to end
 * (task 22 of F1, ADR 0108). There is not one line of the screen about this connector: the
 * connection form and the file form come from its manifest, and the load, the query and the refresh
 * are those of task 28. The file server is fake (with made-up data) and listens on a port it asks
 * of the system. The link is a secret: it does not come back to the screen or through any route.
 */
const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;

test.beforeEach(async () => {
  await resetInstallation();
});

const ENCABEZADO = "id,region,monto,cliente";
const VENTAS = [
  "1,norte,100.5,Ana Ruiz",
  "2,sur,200,Beto Gil",
  "3,norte,300,Carla Paz",
  "4,centro,400,Dani Soto",
  "5,sur,500,Eli Mora",
];
const csv = (filas: readonly string[]) => `${ENCABEZADO}\n${filas.join("\n")}\n`;

test("un archivo de una carpeta compartida se lee, se consulta con SQL y se refresca, sin que el enlace vuelva", async ({
  page,
}) => {
  const servidor = await startSimulatedLinks();
  servidor.put("ventas.csv", csv(VENTAS));
  // The beginning of a compressed workbook, named as a CSV: it is not text.
  servidor.put("binario.csv", {
    bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0, 0]),
  });
  const enlace = servidor.folderLink();
  try {
    await completarPrimerArranque(page);
    await page.goto(`${LISTA}/new`);
    await page.getByRole("link", { name: /Archivo remoto/ }).click();
    await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();

    // The fields of each provider appear only when it is chosen.
    const donde = page.getByLabel("Dónde están los archivos", { exact: true });
    await expect(page.getByLabel("Enlace", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Llave de acceso", { exact: true })).toHaveCount(0);
    // The object store, by the value the connector gives: the app names no providers.
    await donde.selectOption(STORE_PROVIDER);
    await expect(page.getByLabel("Llave de acceso", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Contenedor (bucket)", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Enlace", { exact: true })).toHaveCount(0);
    // The cloud folder: its help asks to share only that folder with the account, as viewer.
    await donde.selectOption(CLOUD_FOLDER_PROVIDER);
    const llave = page.getByLabel("Archivo de llave de la cuenta de servicio", { exact: true });
    await expect(llave).toBeVisible();
    await expect(page.getByLabel("Carpeta", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Llave de acceso", { exact: true })).toHaveCount(0);
    await expect(
      page.getByText("Comparte con esa cuenta solo la carpeta que quieras leer, como lectora"),
    ).toBeVisible();
    await donde.selectOption({ label: "Enlace" });

    await page.getByLabel("Nombre de la conexión").fill("Carpeta de ventas");
    await page.getByLabel("Enlace", { exact: true }).fill(enlace);
    await page.getByLabel("Archivo con que probar", { exact: true }).fill("ventas.csv");
    // The test server speaks http on this machine.
    await page.getByText("Opciones avanzadas").click();
    await page.getByLabel("Permitir direcciones sin cifrado", { exact: true }).check();

    await page.getByRole("button", { name: "Probar con estos datos" }).click();
    const prueba = page.getByTestId("test-result");
    await expect(prueba).toHaveAttribute("data-ok", "true");
    for (const paso of ["resolve", "connect", "authenticate", "read"]) {
      await expect(prueba.locator(`[data-step=${paso}]`)).toHaveAttribute("data-status", "passed");
    }
    // With a link it cannot be known whether it is writable: the screen asserts nothing.
    await expect(prueba.locator("[data-step=write_check]")).toHaveAttribute(
      "data-status",
      "skipped",
    );
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "unknown");

    await page.getByRole("button", { name: "Crear conexión" }).click();
    await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
    const conexion = page.url().split("/").pop() ?? "";
    await expect(page.getByRole("heading", { name: "Carpeta de ventas" })).toBeVisible();
    // The link does not come back: the field is empty and says there is one saved.
    await expect(page.getByLabel("Enlace", { exact: true })).toHaveValue("");
    await expect(
      page.getByText("Hay un valor guardado. Déjalo vacío para conservarlo."),
    ).toBeVisible();

    // The resources screen comes from the manifest: without tables, with its button to load the
    // first.
    await expect(page.getByTestId("resources-panel")).toBeVisible();
    await expect(page.getByTestId("files-panel")).toHaveCount(0);
    await page.getByTestId("open-form").click();
    const form = page.getByTestId("resource-form");
    await form.getByTestId("table-name").fill("ventas");

    // A file that is not text is rejected with the same check as an upload.
    await form.getByLabel("Archivo", { exact: true }).fill("binario.csv");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.configuration",
    );
    await expect(page.getByTestId("load-button")).toBeDisabled();

    // A name that leaves the folder does not reach the server. Opening the session asks for the
    // test file; what is looked at is that no request carries the other name.
    await form.getByLabel("Archivo", { exact: true }).fill("../otra-carpeta/ventas.csv");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toBeVisible();
    expect(servidor.stats.requests.some((pedido) => pedido.path.includes("otra-carpeta"))).toBe(
      false,
    );

    // With the file right, the types are inferred as in an uploaded file.
    await form.getByLabel("Archivo", { exact: true }).fill("ventas.csv");
    await page.getByTestId("preview-button").click();
    const columnas = page.getByTestId("preview-columns");
    await expect(columnas).toBeVisible();
    for (const [columna, tipo] of [
      ["id", "integer"],
      ["region", "text"],
      ["monto", "decimal"],
      ["cliente", "text"],
    ] as const) {
      await expect(columnas.getByTestId(`type-${columna}`)).toHaveValue(tipo);
    }
    await expect(page.getByTestId("preview-rows")).toContainText("Ana Ruiz");
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Listo: 5 filas en la tabla ventas",
    );
    await expect(page.getByTestId("table-ventas")).toHaveAttribute("data-status", "ready");

    // It is queried with SQL from the dataset editor, like any other source.
    await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
    await page.getByLabel("Nombre").fill("Ventas por región");
    await expect(page.getByLabel("Conexión")).toContainText("Carpeta de ventas");
    await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
    await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
    const urlDataset = page.url();
    const consulta = page.getByRole("textbox", { name: "Texto de la consulta" });
    await consulta.click();
    await page.keyboard.insertText(
      "select region, count(*) as ventas, sum(monto) as total from ventas group by region order by region",
    );
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    const resultados = page.getByRole("region", { name: "Resultados de la consulta" });
    await expect(page.getByText("3 filas", { exact: true })).toBeVisible();
    await expect(resultados).toContainText("400.5");
    await page.keyboard.press("ControlOrMeta+s");

    // Someone changes the file in the folder: refreshing brings the new.
    servidor.put("ventas.csv", csv([...VENTAS, "6,centro,600,Fede Lara"]));
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-ventas").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Refrescada: 6 filas en la tabla ventas",
    );
    await page.goto(urlDataset);
    await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
    await expect(page.getByRole("region", { name: "Resultados de la consulta" })).toContainText(
      "1000",
    );

    // The link does not come back through any route or through the screen.
    for (const ruta of [
      `${API}/connections`,
      `${API}/connections/${conexion}`,
      `${API}/connections/${conexion}/resources`,
    ]) {
      const respuesta = await page.request.get(ruta);
      expect(respuesta.status()).toBe(200);
      expect(await respuesta.text()).not.toContain(servidor.key);
    }
    await page.goto(`${LISTA}/${conexion}`);
    expect(await page.content()).not.toContain(servidor.key);

    // Nothing tried to write to the file server.
    expect(servidor.stats.writes).toBe(0);
  } finally {
    await servidor.close();
  }
});
