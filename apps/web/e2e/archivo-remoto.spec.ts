import {
  CLOUD_FOLDER_PROVIDER,
  STORE_PROVIDER,
  startSimulatedLinks,
} from "@mixto/connector-remote-file/testing";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Leer un archivo de una carpeta compartida por enlace, consultarlo con SQL y refrescarlo, de punta
 * a punta (tarea 22 de F1, ADR 0108). No hay una línea de la pantalla sobre este conector: el
 * formulario de la conexión y el del archivo salen de su manifiesto, y la carga, la consulta y el
 * refresco son los de la tarea 28. El servidor de archivos es de mentira (con datos inventados) y
 * escucha en un puerto que pide el sistema. El enlace es un secreto: no vuelve a la pantalla ni por
 * ninguna ruta.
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
  // El comienzo de un libro comprimido, con nombre de CSV: no es texto.
  servidor.put("binario.csv", {
    bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0, 0]),
  });
  const enlace = servidor.folderLink();
  try {
    await completarPrimerArranque(page);
    await page.goto(`${LISTA}/new`);
    await page.getByRole("link", { name: /Archivo remoto/ }).click();
    await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();

    // Los campos de cada proveedor aparecen solo cuando se lo elige.
    const donde = page.getByLabel("Dónde están los archivos", { exact: true });
    await expect(page.getByLabel("Enlace", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Llave de acceso", { exact: true })).toHaveCount(0);
    // El almacén de objetos, por el valor que da el conector: la app no nombra proveedores.
    await donde.selectOption(STORE_PROVIDER);
    await expect(page.getByLabel("Llave de acceso", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Contenedor (bucket)", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Enlace", { exact: true })).toHaveCount(0);
    // La carpeta en la nube: su ayuda pide compartir con la cuenta solo esa carpeta, como lectora.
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
    // El servidor de prueba habla http en esta máquina.
    await page.getByText("Opciones avanzadas").click();
    await page.getByLabel("Permitir direcciones sin cifrado", { exact: true }).check();

    await page.getByRole("button", { name: "Probar con estos datos" }).click();
    const prueba = page.getByTestId("test-result");
    await expect(prueba).toHaveAttribute("data-ok", "true");
    for (const paso of ["resolve", "connect", "authenticate", "read"]) {
      await expect(prueba.locator(`[data-step=${paso}]`)).toHaveAttribute("data-status", "passed");
    }
    // Con un enlace no se puede saber si se puede escribir: la pantalla no afirma nada.
    await expect(prueba.locator("[data-step=write_check]")).toHaveAttribute(
      "data-status",
      "skipped",
    );
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "unknown");

    await page.getByRole("button", { name: "Crear conexión" }).click();
    await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
    const conexion = page.url().split("/").pop() ?? "";
    await expect(page.getByRole("heading", { name: "Carpeta de ventas" })).toBeVisible();
    // El enlace no vuelve: el campo está vacío y dice que hay uno guardado.
    await expect(page.getByLabel("Enlace", { exact: true })).toHaveValue("");
    await expect(
      page.getByText("Hay un valor guardado. Déjalo vacío para conservarlo."),
    ).toBeVisible();

    // La pantalla de recursos sale del manifiesto: sin tablas, con su botón para cargar la primera.
    await expect(page.getByTestId("resources-panel")).toBeVisible();
    await expect(page.getByTestId("files-panel")).toHaveCount(0);
    await page.getByTestId("open-form").click();
    const form = page.getByTestId("resource-form");
    await form.getByTestId("table-name").fill("ventas");

    // Un archivo que no es texto se rechaza con la misma revisión que una subida.
    await form.getByLabel("Archivo", { exact: true }).fill("binario.csv");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.configuration",
    );
    await expect(page.getByTestId("load-button")).toBeDisabled();

    // Un nombre que sale de la carpeta no llega al servidor. Abrir la sesión pide el archivo de
    // prueba; lo que se mira es que ninguna petición lleve el otro nombre.
    await form.getByLabel("Archivo", { exact: true }).fill("../otra-carpeta/ventas.csv");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toBeVisible();
    expect(servidor.stats.requests.some((pedido) => pedido.path.includes("otra-carpeta"))).toBe(
      false,
    );

    // Con el archivo bien, los tipos se infieren como en un archivo subido.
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

    // Se consulta con SQL desde el editor de datasets, igual que cualquier otra fuente.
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

    // Alguien cambia el archivo en la carpeta: refrescar trae lo nuevo.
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

    // El enlace no vuelve por ninguna ruta ni por la pantalla.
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

    // Nada intentó escribir en el servidor de archivos.
    expect(servidor.stats.writes).toBe(0);
  } finally {
    await servidor.close();
  }
});
