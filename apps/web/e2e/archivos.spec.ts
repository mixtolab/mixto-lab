import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workbookBytes } from "@mixto/connector-files/testing";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Uploading a file and querying it with SQL, end to end (task 17 of F1): the load screen comes from
 * the manifest of the files connector, the file is uploaded in chunks, checked beforehand, loaded
 * to the store and queried with the engine from the dataset editor. The files, sales and people are
 * made up.
 */
const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;
const MB = 1024 * 1024;

let carpeta: string;

test.beforeAll(async () => {
  carpeta = await mkdtemp(join(tmpdir(), "mixto-archivos-e2e-"));
});

test.afterAll(async () => {
  await rm(carpeta, { recursive: true, force: true });
});

test.beforeEach(async () => {
  await resetInstallation();
});

const REGIONES = ["norte", "sur", "centro", "oeste"];

/** A CSV of made-up sales: id, product, region, units, price and date. */
function ventasCsv(filas: number): string {
  const lineas = ["id,producto,region,unidades,precio,fecha"];
  for (let i = 1; i <= filas; i += 1) {
    lineas.push(
      `${i},producto ${i % 50},${REGIONES[i % REGIONES.length]},${(i % 9) + 1},${(i % 97) + 1}.50,2031-0${(i % 9) + 1}-1${i % 9}`,
    );
  }
  return `${lineas.join("\n")}\n`;
}

async function guardarArchivo(nombre: string, texto: string | Uint8Array): Promise<string> {
  const ruta = join(carpeta, nombre);
  await writeFile(ruta, texto);
  return ruta;
}

/** Creates the files connection with the form, which asks for no more than a name. */
async function crearConexion(page: Page, nombre: string): Promise<string> {
  await page.goto(`${LISTA}/new`);
  await page.getByRole("link", { name: /Archivos \(CSV, Excel y JSON\)/ }).click();
  await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();
  // There is no server or credential to ask for: the form brings only the name.
  await expect(page.getByLabel("Nombre de la conexión")).toBeVisible();
  await page.getByLabel("Nombre de la conexión").fill(nombre);
  await page.getByRole("button", { name: "Crear conexión" }).click();
  await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: nombre })).toBeVisible();
  return page.url().split("/").pop() ?? "";
}

const panel = (page: Page) => page.getByTestId("files-panel");
const entrada = (page: Page) => page.getByTestId("file-input");
const vistaPrevia = (page: Page) => page.getByTestId("file-preview");

/** That the page does not scroll sideways: what is left over in width goes inside its own box. */
async function sinDesplazamientoHorizontal(page: Page): Promise<void> {
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(sobra).toBeLessThanOrEqual(0);
}

test("subir un archivo, revisarlo, cargarlo y consultarlo con SQL desde el editor", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await crearConexion(page, "Archivos de ventas");
  await expect(page.getByTestId("no-tables")).toBeVisible();
  await expect(panel(page)).toContainText(
    "Acepta .csv, .tsv, .txt, .xlsx, .json, .jsonl, .ndjson. Hasta 200",
  );
  // With the keyboard one reaches the choose-file button, which is visible; the file field behind
  // it, which is not visible, does not receive focus.
  await expect(entrada(page)).toHaveAttribute("tabindex", "-1");
  await panel(page).getByRole("button", { name: "Elegir archivo" }).focus();
  await expect(panel(page).getByRole("button", { name: "Elegir archivo" })).toBeFocused();

  // A file of a type that is not read (an Excel workbook of the old format) is rejected with a
  // clear text.
  const viejo = await guardarArchivo("ventas.xls", "no es un csv");
  await entrada(page).setInputFiles(viejo);
  await expect(page.getByTestId("file-problem")).toHaveAttribute(
    "data-problem",
    "unsupported_extension",
  );
  await expect(page.getByTestId("file-problem")).toContainText(
    "Usa .csv, .tsv, .txt, .xlsx, .json, .jsonl, .ndjson.",
  );

  // A binary named as a CSV (with null bytes) is rejected by the server on completing the upload.
  const binario = await guardarArchivo(
    "datos.csv",
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0]),
  );
  await entrada(page).setInputFiles(binario);
  await expect(page.getByTestId("file-problem")).toHaveAttribute("data-problem", "not_text");
  await expect(page.getByTestId("file-problem")).toContainText("no parece texto");

  // The good file: it is uploaded, and its preview appears with the columns and their type.
  const ruta = await guardarArchivo("Ventas de la semana.csv", ventasCsv(1200));
  await entrada(page).setInputFiles(ruta);
  await expect(vistaPrevia(page)).toBeVisible();
  await expect(vistaPrevia(page)).toContainText("Vista previa de Ventas de la semana.csv");
  await expect(page.getByTestId("table-name")).toHaveValue("ventas_de_la_semana");
  const columnas = page.getByTestId("preview-columns");
  for (const [columna, tipo] of [
    ["id", "integer"],
    ["producto", "text"],
    ["region", "text"],
    ["unidades", "integer"],
    ["precio", "decimal"],
    ["fecha", "date"],
  ] as const) {
    await expect(columnas.getByTestId(`type-${columna}`)).toHaveValue(tipo);
  }
  await expect(page.getByTestId("preview-rows").getByRole("row")).toHaveCount(21);
  await expect(page.getByTestId("preview-rows")).toContainText("producto 1");

  // The person corrects a type (the id is a code, not a number) and names the table.
  await columnas.getByTestId("type-id").selectOption("text");
  await page.getByTestId("table-name").fill("ventas");
  // A name that does not work does not pass, and it says so.
  await page.getByTestId("table-name").fill("Ventas del mes");
  await page.getByTestId("load-button").click();
  await expect(page.getByTestId("file-problem")).toHaveAttribute(
    "data-problem",
    "invalid_table_name",
  );
  // The field is marked as invalid, also for a screen reader.
  await expect(page.getByTestId("table-name")).toHaveAttribute("aria-invalid", "true");
  // A SQL word does not work as a table name either, and it says so with its own text.
  await page.getByTestId("table-name").fill("order");
  await page.getByTestId("load-button").click();
  await expect(page.getByTestId("file-problem")).toHaveAttribute(
    "data-problem",
    "reserved_table_name",
  );
  await expect(page.getByTestId("file-problem")).toContainText("es una palabra de SQL");
  await expect(page.getByTestId("table-name")).toHaveAttribute("aria-invalid", "true");
  await page.getByTestId("table-name").fill("ventas");
  await page.getByTestId("load-button").click();
  await expect(page.getByTestId("load-done")).toContainText("Listo: 1200 filas en la tabla ventas");

  // The table is left in view, with its columns and how to query it.
  const tabla = page.getByTestId("table-ventas");
  await expect(tabla).toHaveAttribute("data-status", "ready");
  await expect(tabla).toContainText("1200 filas");
  await expect(tabla).toContainText("6 columnas");
  await expect(tabla).toContainText("Desde Ventas de la semana.csv");
  await expect(tabla).toContainText("select * from ventas");
  await tabla.getByRole("button", { name: "Ver columnas" }).click();
  await expect(page.getByTestId("columns-ventas")).toContainText("text");
  await expect(page.getByTestId("columns-ventas")).toContainText("numeric");

  // It is queried with SQL from the dataset editor, like any other source.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Ventas por región");
  await expect(page.getByLabel("Conexión")).toContainText("Archivos de ventas");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  await page.getByRole("textbox", { name: "Texto de la consulta" }).click();
  await page.keyboard.insertText(
    "select region, count(*) as filas, sum(unidades) as unidades from ventas group by region order by region",
  );
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  const resultados = page.getByRole("region", { name: "Resultados de la consulta" });
  await expect(page.getByText("4 filas", { exact: true })).toBeVisible();
  // 1,200 rows spread over four regions: 300 each.
  await expect(resultados).toContainText("centro");
  await expect(resultados).toContainText("300");
  await expect(resultados).toContainText("oeste");

  // The type that was changed stayed: the id is text in the store.
  await page.getByRole("textbox", { name: "Texto de la consulta" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("select id from ventas where id = '7'");
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(page.getByText("1 fila", { exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+s");

  // Loading again starts from what was used last time: the name, the options and the types.
  await page.goto(`${LISTA}/${conexion}`);
  await page.getByTestId("reload-ventas").click();
  await expect(vistaPrevia(page)).toBeVisible();
  await expect(page.getByTestId("table-name")).toHaveValue("ventas");
  await expect(page.getByTestId("type-id")).toHaveValue("text");
  await page.getByRole("button", { name: "Cerrar la vista previa" }).click();

  // Removing the table asks for confirmation and stops offering it.
  await page.getByTestId("remove-ventas").click();
  await page.getByTestId("remove-yes-ventas").click();
  await expect(page.getByTestId("no-tables")).toBeVisible();
});

test("un libro de Excel se sube, se revisa y se carga como un CSV, también desde otra hoja", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await crearConexion(page, "Libros de ventas");
  // Two made-up sheets: the first with sales (with dates with their format), the second with goals.
  const fecha = (serie: number) => ({ number: serie, format: "yyyy-mm-dd" });
  const libro = workbookBytes([
    {
      name: "Ventas",
      rows: [
        ["id", "region", "monto", "fecha"],
        [1, "norte", 100.5, fecha(47921)],
        [2, "sur", 200, fecha(47922)],
        [3, "norte", 300, fecha(47940)],
      ],
    },
    {
      name: "Metas",
      rows: [
        ["region", "meta"],
        ["norte", 1000],
        ["sur", 2000],
      ],
    },
  ]);
  await entrada(page).setInputFiles(await guardarArchivo("Ventas del trimestre.xlsx", libro));
  await expect(vistaPrevia(page)).toBeVisible();
  await expect(vistaPrevia(page)).toContainText("Vista previa de Ventas del trimestre.xlsx");
  // Without naming a sheet the first is read, with the types inferred as in a CSV.
  const columnas = page.getByTestId("preview-columns");
  for (const [columna, tipo] of [
    ["id", "integer"],
    ["region", "text"],
    ["monto", "decimal"],
    ["fecha", "date"],
  ] as const) {
    await expect(columnas.getByTestId(`type-${columna}`)).toHaveValue(tipo);
  }
  await expect(page.getByTestId("preview-rows")).toContainText("2031-03-14");

  // Another sheet, by its name: the preview changes to its columns.
  await vistaPrevia(page).getByLabel("Hoja", { exact: true }).fill("Metas");
  await page.getByRole("button", { name: "Actualizar la vista previa" }).click();
  await expect(columnas.getByTestId("type-meta")).toHaveValue("integer");
  await expect(columnas.getByTestId("type-fecha")).toHaveCount(0);
  await page.getByTestId("table-name").fill("metas");
  await page.getByTestId("load-button").click();
  await expect(page.getByTestId("load-done")).toContainText("Listo: 2 filas en la tabla metas");
  const tabla = page.getByTestId("table-metas");
  await expect(tabla).toHaveAttribute("data-status", "ready");
  await expect(tabla).toContainText("Desde Ventas del trimestre.xlsx");
});

test("un JSON se sube, se dice dónde están las filas y se carga aplanado", async ({ page }) => {
  await completarPrimerArranque(page);
  await crearConexion(page, "Pedidos en JSON");
  // Made-up data: the list of rows goes inside an object, with an object and a list per row.
  const documento = JSON.stringify({
    total: 2,
    datos: [
      { id: 1, cliente: { nombre: "Ana" }, etiquetas: ["nuevo"], dia: "2031-03-04" },
      { id: 2, cliente: { nombre: "Beto" }, etiquetas: [], dia: "2031-03-05" },
    ],
  });
  await entrada(page).setInputFiles(await guardarArchivo("pedidos.json", documento));
  await expect(vistaPrevia(page)).toBeVisible();
  // Without saying where they are, the notice proposes the property that has the list.
  await expect(page.getByTestId("file-problem")).toBeVisible();
  await expect(vistaPrevia(page)).toContainText('"datos"');

  await vistaPrevia(page).getByLabel("Dónde están las filas (JSON)").fill("datos");
  await page.getByRole("button", { name: "Actualizar la vista previa" }).click();
  const columnas = page.getByTestId("preview-columns");
  for (const [columna, tipo] of [
    ["id", "integer"],
    ["cliente.nombre", "text"],
    ["etiquetas", "json"],
    ["dia", "date"],
  ] as const) {
    await expect(columnas.getByTestId(`type-${columna}`)).toHaveValue(tipo);
  }
  await expect(page.getByTestId("preview-rows")).toContainText('["nuevo"]');
  await sinDesplazamientoHorizontal(page);
  if (process.env.MIXTO_CAPTURA_JSON) {
    await page.screenshot({ path: process.env.MIXTO_CAPTURA_JSON, fullPage: true });
  }

  await page.getByTestId("table-name").fill("pedidos");
  await page.getByTestId("load-button").click();
  await expect(page.getByTestId("load-done")).toContainText("Listo: 2 filas en la tabla pedidos");
  await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");
});

test("la subida muestra su avance y se puede cancelar; una a medias se descarta", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await crearConexion(page, "Archivos de ventas");
  // Three real chunks, and each takes a little: that way the progress is seen.
  const grande = await guardarArchivo("grande.csv", ventasCsv(250_000));
  await page.route("**/parts/*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await entrada(page).setInputFiles(grande);
  const barra = page.getByTestId("upload-progressbar");
  await expect(barra).toBeVisible();
  await expect(barra).toHaveAttribute("aria-valuenow", /^(?!0$|100$)\d{1,2}$/);
  await expect(page.getByTestId("upload-progress")).toContainText("Subiendo grande.csv");

  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(page.getByText("Se canceló la subida.")).toBeVisible();
  await expect(page.getByTestId("upload-progress")).toHaveCount(0);
  // What managed to upload is left as a half file, which is discarded.
  const pendientes = page.getByTestId("pending-uploads");
  await expect(pendientes).toContainText("grande.csv");
  await expect(pendientes).toContainText("Subida a medias");
  await pendientes.getByRole("button", { name: "Descartar" }).click();
  await expect(pendientes).toHaveCount(0);
});

test("una carga larga cuenta cuántas filas lleva, se puede cortar y se puede repetir", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await completarPrimerArranque(page);
  const conexion = await crearConexion(page, "Archivos de ventas");
  const grande = await guardarArchivo("grande.csv", ventasCsv(1_000_000));
  await entrada(page).setInputFiles(grande);
  await expect(vistaPrevia(page)).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("table-name").fill("grande");

  // It is started and cut: no table is left, not even halfway.
  await page.getByTestId("load-button").click();
  const avance = page.getByTestId("load-progress");
  await expect(avance).toBeVisible();
  await page.getByRole("button", { name: "Cancelar la carga" }).click();
  await expect(page.getByTestId("load-cancelled")).toBeVisible();
  await expect(avance).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get(`${API}/connections/${conexion}/files`)).json()) as {
            tables: unknown[];
          }
        ).tables.length,
    )
    .toBe(0);

  // It is repeated and reaches the end, saying how many rows it has so far.
  await page.getByTestId("load-button").click();
  await expect(avance).toBeVisible();
  await expect(avance).toContainText(/\d+ filas cargadas/, { timeout: 30_000 });
  await expect(avance.getByRole("progressbar")).toHaveAttribute("aria-valuenow", /^\d{1,3}$/);
  await expect(page.getByTestId("load-done")).toContainText("1.000.000 filas", { timeout: 60_000 });
  await expect(page.getByTestId("table-grande")).toContainText("1.000.000 filas");
});

test("el archivo de un millón de filas pasa por la API de verdad: se sube, se carga y se consulta", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await completarPrimerArranque(page);
  const conexion = await crearConexion(page, "Archivos del millón");
  const base = `${API}/connections/${conexion}/files`;

  const filas = 1_000_000;
  const lineas = ["id,cliente,region,monto,fecha"];
  for (let i = 1; i <= filas; i += 1) {
    lineas.push(
      `${i},cliente ${i % 5000},zona ${String(i % 12).padStart(2, "0")},${(i % 977) + 1}.${String(i % 100).padStart(2, "0")},2031-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, "0")}`,
    );
  }
  const bytes = Buffer.from(`${lineas.join("\n")}\n`);
  lineas.length = 0;
  const medida = (desde: number) => ((performance.now() - desde) / 1000).toFixed(2);
  const decir = (linea: string) => console.info(`[millón e2e] ${linea}`);

  let desde = performance.now();
  const anunciada = await page.request.post(base, {
    data: { name: "ventas.csv", size: bytes.byteLength },
  });
  expect(anunciada.status()).toBe(201);
  const { upload } = (await anunciada.json()) as {
    upload: { id: string; partSize: number; partCount: number };
  };
  for (let i = 0; i < upload.partCount; i += 1) {
    const trozo = bytes.subarray(i * upload.partSize, (i + 1) * upload.partSize);
    const subido = await page.request.put(`${base}/${upload.id}/parts/${i}`, {
      data: trozo,
      headers: { "content-type": "application/octet-stream" },
    });
    expect(subido.status(), `trozo ${i}`).toBe(204);
  }
  const cerrada = await page.request.post(`${base}/${upload.id}/complete`);
  expect(cerrada.status()).toBe(200);
  decir(
    `subir ${(bytes.byteLength / MB).toFixed(1)} MB en ${upload.partCount} trozos por HTTP: ${medida(desde)} s`,
  );

  desde = performance.now();
  const previa = await page.request.post(`${base}/${upload.id}/preview`, { data: { options: {} } });
  expect(previa.status()).toBe(200);
  const vista = (await previa.json()) as { columns: { name: string; type: string }[] };
  expect(vista.columns.map((c) => c.type)).toEqual(["integer", "text", "text", "decimal", "date"]);
  decir(`vista previa con los tipos de todo el archivo: ${medida(desde)} s`);

  desde = performance.now();
  const carga = await page.request.post(`${base}/${upload.id}/load`, {
    data: {
      table: "ventas",
      options: {},
      typeOverrides: Object.fromEntries(vista.columns.map((c) => [c.name, c.type])),
    },
  });
  expect(carga.status()).toBe(200);
  expect(carga.headers()["content-type"]).toContain("application/x-ndjson");
  const eventos = (await carga.text())
    .split("\n")
    .filter((linea) => linea !== "")
    .map(
      (linea) => JSON.parse(linea) as { type: string; rows?: number; table?: { rowCount: number } },
    );
  const ultimo = eventos.at(-1);
  expect(ultimo?.type).toBe("done");
  expect(ultimo?.table?.rowCount).toBe(filas);
  expect(eventos.filter((e) => e.type === "progress").length).toBeGreaterThan(3);
  decir(`cargar al almacén, con ${eventos.length - 1} avisos de avance: ${medida(desde)} s`);

  const consultar = async (texto: string) => {
    const empieza = performance.now();
    const respuesta = await page.request.post(`${API}/queries/run`, {
      data: { connectionId: conexion, text: texto },
    });
    expect(respuesta.status(), texto).toBe(200);
    const cuerpo = (await respuesta.json()) as { rows: unknown[][]; truncated: boolean };
    decir(`consulta «${texto}»: ${medida(empieza)} s`);
    return cuerpo;
  };
  expect((await consultar("select count(*) from ventas")).rows).toEqual([[filas]]);
  const agrupada = await consultar(
    "select region, count(*) as filas from ventas group by region order by region",
  );
  expect(agrupada.rows).toHaveLength(12);
  expect(agrupada.rows.reduce((suma, fila) => suma + Number(fila[1]), 0)).toBe(filas);
  // The installation's row ceiling cuts a query that returns too many.
  const ancha = await consultar("select * from ventas");
  expect(ancha.truncated).toBe(true);
});

test.describe("en un teléfono", () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true });

  test("la pantalla de carga no se desplaza de lado en ningún estado", async ({ page }) => {
    await completarPrimerArranque(page);
    await crearConexion(page, "Archivos de ventas con un nombre bastante largo para un teléfono");
    await sinDesplazamientoHorizontal(page);

    // A wide file: many columns with long names and long values.
    const encabezado = Array.from({ length: 30 }, (_, i) => `columna_con_nombre_largo_${i}`);
    const lineas = [encabezado.join(",")];
    for (let fila = 1; fila <= 40; fila += 1) {
      lineas.push(
        encabezado.map((_, i) => `valor largo de la columna ${i} fila ${fila}`).join(","),
      );
    }
    const ancho = await guardarArchivo(
      "archivo con un nombre muy largo para el teléfono.csv",
      `${lineas.join("\n")}\n`,
    );

    // Uploading.
    await page.route("**/parts/*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    });
    await entrada(page).setInputFiles(ancho);
    await expect(page.getByTestId("upload-progress")).toBeVisible();
    await sinDesplazamientoHorizontal(page);

    // With the preview: the tables scroll inside their box, not the page.
    await expect(vistaPrevia(page)).toBeVisible();
    await expect(page.getByTestId("preview-columns")).toBeVisible();
    await sinDesplazamientoHorizontal(page);
    const recuadro = page.getByTestId("preview-rows");
    expect(
      await recuadro.evaluate((el) => el.scrollWidth > el.clientWidth),
      "las filas de muestra se desplazan dentro de su recuadro",
    ).toBe(true);

    // With an error.
    await page.getByTestId("table-name").fill("Con Mayúsculas");
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("file-problem")).toBeVisible();
    await sinDesplazamientoHorizontal(page);

    // Loaded, with the table and its columns open.
    await page.getByTestId("table-name").fill("ancho");
    await page.getByTestId("load-button").click();
    await expect(page.getByTestId("load-done")).toBeVisible();
    await page.getByTestId("table-ancho").getByRole("button", { name: "Ver columnas" }).click();
    await expect(page.getByTestId("columns-ancho")).toBeVisible();
    await sinDesplazamientoHorizontal(page);
    // The buttons can be touched: they measure at least 40 pixels high.
    const alto = await page
      .getByTestId("remove-ancho")
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(alto).toBeGreaterThanOrEqual(40);
  });
});
