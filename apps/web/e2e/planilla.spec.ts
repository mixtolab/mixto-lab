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
 * Cargar una hoja de una planilla en línea, consultarla con SQL y refrescarla a mano, de punta a
 * punta (tarea 23 de F1, ADR 0095). No hay una línea de la pantalla sobre este conector: el
 * formulario de la conexión y el de la hoja salen de su manifiesto, y la carga, la consulta y el
 * refresco son los de la tarea 28. El proveedor es de mentira (con datos inventados) y escucha en
 * un puerto que pide el sistema. Aquí se edita la planilla entre la carga y el refresco, y se le
 * rompe la respuesta para ver que la tabla anterior queda entera.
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
        // El proveedor y sus direcciones los arma el conector: la prueba solo dice qué planilla.
        config: {
          ...sheetsConfig(proveedor, proveedor.accounts.reader),
          testSpreadsheet: planilla.id,
        },
      },
    });
    expect(creada.status()).toBe(201);
    const conexion = ((await creada.json()) as { connection: { id: string } }).connection.id;
    await page.goto(`${LISTA}/${conexion}`);

    // La pantalla de recursos sale del manifiesto: sin tablas, con su botón para cargar la primera.
    await expect(page.getByTestId("resources-panel")).toBeVisible();
    await expect(page.getByTestId("files-panel")).toHaveCount(0);
    await expect(page.getByTestId("no-tables")).toBeVisible();

    // Elegir la planilla, la hoja y el rango; con la primera fila como encabezados por defecto.
    await page.getByTestId("open-form").click();
    const form = formulario(page);
    await form.getByTestId("table-name").fill("pedidos");
    await form.getByLabel("Planilla", { exact: true }).fill(planilla.id);
    await form.getByLabel("Hoja", { exact: true }).fill("Pedidos");
    await expect(form.getByLabel("La primera fila trae los encabezados")).toBeChecked();
    await expect(page.getByTestId("load-button")).toBeDisabled();

    // Una hoja que no existe se dice antes de cargar, y no queda nada por cargar.
    await form.getByLabel("Hoja", { exact: true }).fill("No existe");
    await page.getByTestId("preview-button").click();
    await expect(page.getByTestId("resource-problem")).toHaveAttribute(
      "data-problem",
      "source.configuration",
    );
    await expect(page.getByTestId("load-button")).toBeDisabled();

    // Con la hoja bien, los tipos se infieren y se pueden corregir como en cualquier tabla.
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

    // Se consulta con SQL desde el editor de datasets, igual que cualquier otra fuente.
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

    // Alguien edita la planilla: un pedido nuevo y un monto distinto. Refrescar a mano los trae.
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

    // El proveedor falla (corta la respuesta): lo dice, y lo que se consultaba sigue ahí, entero.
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

    // Cuando el proveedor vuelve, el refresco siguiente funciona.
    proveedor.intercept = null;
    await page.goto(`${LISTA}/${conexion}`);
    await page.getByTestId("refresh-pedidos").click();
    await expect(page.getByTestId("resource-done")).toContainText(
      "Refrescada: 6 filas en la tabla pedidos",
    );
    await expect(page.getByTestId("table-pedidos")).toHaveAttribute("data-status", "ready");

    // La llave de la cuenta no vuelve por ninguna ruta ni por la pantalla.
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

    // Solo se pidió el permiso de lectura y nada escribió en la planilla.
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

    // Una cuenta que solo lee: se miraron las planillas que ve y ninguna se edita.
    await page.goto(`${LISTA}/${comoLectora}`);
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "not_detected");

    // Una cuenta editora: la prueba sigue funcionando y advierte con el texto de la pantalla.
    await page.goto(`${LISTA}/${comoEditora}`);
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "detected");
    await expect(page.getByText("Esta credencial puede escribir en la fuente.")).toBeVisible();
    await expect(page.getByText("compártela solo como lectora", { exact: false })).toBeVisible();

    // Si el segundo permiso no se concede, la prueba dice que no se pudo comprobar y la conexión
    // se sigue usando.
    proveedor.deniedScopes.add(SIM_FILES_READ_ONLY_SCOPE);
    await page.goto(`${LISTA}/${comoEditora}`);
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "unknown");
    await expect(
      page.getByText("No se pudo comprobar si la credencial puede escribir."),
    ).toBeVisible();
    // Con su motivo: el segundo permiso no se concedió.
    await expect(page.getByText("La credencial no tiene permiso para esto.")).toBeVisible();
    await page.goto(`${LISTA}/${comoEditora}`);
    await expect(page.getByTestId("resources-panel")).toBeVisible();
  } finally {
    await proveedor.close();
  }
});
