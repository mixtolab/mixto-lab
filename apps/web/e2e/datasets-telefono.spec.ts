import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, cambiarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * On a phone (390×844), the dataset editor must not widen the page: neither the editor, nor
 * Versions, nor the column change notice nor the Columns tab. The tab bar scrolls inside its own
 * box.
 *
 * The source brings a column with a long name without spaces, like those of many warehouses, and
 * the connection has just as long a name: a name like that does not break on its own and, if the
 * screen does not cut it, widens the page the same as the bar.
 */
const FUENTE = { nombre: "recorrido_telefono", clave: "clave-inventada-de-telefono-8842" };
const COLUMNA_LARGA = "monto_total_facturado_en_el_periodo_sin_descuentos_ni_impuestos";
const CONEXION_LARGA = "bodega_de_ventas_consolidadas_de_todas_las_regiones_y_canales";
const PARAMETRO_LARGO = "parametro_de_cuarenta_caracteres_sin_esp";
/** What is waited for an animated scroll of the bar to finish before measuring it. */
const ESPERA_DE_LA_BARRA_MS = 500;

test.use({ viewport: { width: 390, height: 844 } });

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: `select region, total, total as ${COLUMNA_LARGA} from (values ('norte', 100.50), ('sur', 250.00)) as v(region, total)`,
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const consulta = (page: Page) => page.getByRole("textbox", { name: "Texto de la consulta" });
const aviso = (page: Page, texto: string) => page.getByText(texto, { exact: true });

async function sinDesbordeHorizontal(page: Page, pantalla: string): Promise<void> {
  const medidas = await page.evaluate(() => ({
    documento: document.documentElement.scrollWidth,
    ventana: window.innerWidth,
  }));
  expect(
    medidas.documento,
    `${pantalla}: el documento mide ${medidas.documento} px en una ventana de ${medidas.ventana} px`,
  ).toBeLessThanOrEqual(medidas.ventana);
}

/** The tab is wholly inside the window, widthwise, without the page having moved. */
async function pestanaALaVista(page: Page, nombre: string): Promise<void> {
  const pestana = page.getByRole("tab", { name: nombre, exact: true });
  await expect(async () => {
    const medidas = await pestana.evaluate((el) => {
      const caja = el.getBoundingClientRect();
      return {
        izquierda: caja.left,
        derecha: caja.right,
        ventana: window.innerWidth,
        pagina: window.scrollX,
      };
    });
    expect(medidas.pagina, `${nombre}: la página se desplazó a lo ancho`).toBe(0);
    expect(medidas.izquierda, `${nombre}: cortada por la izquierda`).toBeGreaterThanOrEqual(0);
    expect(medidas.derecha, `${nombre}: cortada por la derecha`).toBeLessThanOrEqual(
      medidas.ventana,
    );
  }).toPass({ timeout: 5_000 });
}

test("teléfono (390 px): el editor de datasets, versiones, aviso de cambio y columnas caben en la pantalla", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await conectarFuente(page.request, FUENTE, CONEXION_LARGA);

  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Ventas en teléfono");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);

  // 1. The just-opened editor does not exceed the window width.
  await expect(page.getByRole("heading", { name: "Ventas en teléfono" })).toBeVisible();
  await expect(page.getByText(CONEXION_LARGA, { exact: true })).toBeVisible();
  await sinDesbordeHorizontal(page, "editor inicial");

  // The tab bar scrolls inside its own box, without pushing the page.
  const barra = await page
    .getByRole("tablist", { name: "Secciones del dataset" })
    .evaluate((el) => {
      const caja = el.scrollWidth > el.clientWidth ? el : el.parentElement;
      if (!caja) return null;
      return {
        scrollWidth: caja.scrollWidth,
        clientWidth: caja.clientWidth,
        ventana: window.innerWidth,
        overflowX: getComputedStyle(caja).overflowX,
      };
    });
  expect(barra).not.toBeNull();
  expect(barra?.overflowX).toBe("auto");
  expect(barra?.clientWidth ?? 0).toBeLessThanOrEqual(barra?.ventana ?? 0);
  expect(barra?.scrollWidth ?? 0).toBeGreaterThan(barra?.clientWidth ?? 0);

  // The last tab does not fit on opening: on choosing it, it is left wholly in view and the page
  // does not move.
  await page.getByRole("tab", { name: "Datos", exact: true }).click();
  await pestanaALaVista(page, "Datos");
  await sinDesbordeHorizontal(page, "pestaña Datos");

  // With the keyboard: the arrows wrap around, and the tab that receives focus is left wholly in
  // view. If the arrow also scrolled the bar, that movement would arrive animated and after the
  // event: that is why one waits before measuring, to see the bar already still.
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Resultados", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Resultados", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.waitForTimeout(ESPERA_DE_LA_BARRA_MS);
  await pestanaALaVista(page, "Resultados");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Datos", exact: true })).toBeFocused();
  await page.waitForTimeout(ESPERA_DE_LA_BARRA_MS);
  await pestanaALaVista(page, "Datos");

  // Run the query to fill Results and measure the columns.
  await consulta(page).click();
  await page.keyboard.insertText("select * from ventas");
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });
  await ejecutar.click();
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await sinDesbordeHorizontal(page, "editor con resultados");

  // Running goes to Results from the last tab: the chosen one is left in view again.
  await pestanaALaVista(page, "Resultados");

  // 2. Columns tab, with the long-named column.
  await page.getByRole("tab", { name: "Columnas" }).click();
  await expect(page.locator("#column-0-role")).toBeVisible();
  await expect(page.getByText(COLUMNA_LARGA, { exact: true })).toBeVisible();
  await sinDesbordeHorizontal(page, "pestaña Columnas");

  // Save and publish version 1 to test Versions and the column change notice.
  await page.getByRole("button", { name: "Guardar versión" }).click();
  const formulario = page.getByRole("form", { name: "Guardar una versión" });
  await formulario.getByLabel("Publicarla ahora").check();
  await formulario.getByRole("button", { name: "Guardar versión" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();

  // 3. Versions tab.
  await page.getByRole("tab", { name: "Versiones" }).click();
  const versiones = page.getByRole("list", { name: "Versiones del dataset" });
  await expect(versiones.getByRole("listitem")).toHaveCount(1);
  await sinDesbordeHorizontal(page, "pestaña Versiones");

  // 4. Column change notice after changing the source and running the published version. The notice
  //    names the long column, the one that went and the one that arrived.
  await cambiarFuente(FUENTE, "alter table ventas rename column total to monto");
  await cambiarFuente(
    FUENTE,
    `alter table ventas rename column ${COLUMNA_LARGA} to ${COLUMNA_LARGA.slice(0, -1)}`,
  );
  await page.getByLabel("Qué ejecutar").selectOption("published");
  await ejecutar.click();
  await expect(page.getByTestId("schema-change")).toBeVisible();
  await expect(page.getByTestId("schema-change")).toContainText(COLUMNA_LARGA);
  await sinDesbordeHorizontal(page, "aviso de cambio de columnas");

  // Check Columns and Versions again with the change notice visible.
  await page.getByRole("tab", { name: "Columnas" }).click();
  await expect(page.locator("#column-0-role")).toBeVisible();
  await sinDesbordeHorizontal(page, "pestaña Columnas con aviso");

  await page.getByRole("tab", { name: "Versiones" }).click();
  await expect(versiones.getByRole("listitem")).toHaveCount(1);
  await sinDesbordeHorizontal(page, "pestaña Versiones con aviso");

  // The version comparison also names the columns: the draft is measured against the changed source
  // and compared with what is published.
  await page.getByLabel("Qué ejecutar").selectOption("draft");
  await ejecutar.click();
  await expect(page.getByRole("tab", { name: "Resultados", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab", { name: "Versiones" }).click();
  await page.getByRole("button", { name: "Comparar", exact: true }).click();
  await expect(
    page.getByRole("tabpanel").getByRole("listitem").filter({ hasText: COLUMNA_LARGA }),
  ).not.toHaveCount(0);
  await sinDesbordeHorizontal(page, "comparación de versiones");

  // 5. Parameters tab with an undeclared parameter of 40 characters (the cap).
  await consulta(page).click();
  await page.keyboard.insertText(` where region = {{${PARAMETRO_LARGO}}}`);
  await page.getByRole("tab", { name: "Parámetros", exact: true }).click();
  await expect(
    page.getByRole("button", { name: `Declarar ${PARAMETRO_LARGO}`, exact: true }),
  ).toBeVisible();
  await sinDesbordeHorizontal(page, "pestaña Parámetros con parámetro largo");
});

test("teléfono (390 px): el contorno de foco de las pestañas de Ajustes no queda recortado", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(`/w/${ESPACIO.direccion}/settings/general`);

  const nav = page.getByRole("navigation", { name: "Secciones de ajustes" });
  const enlaces = nav.getByRole("link");
  await expect(enlaces.first()).toBeVisible();
  await sinDesbordeHorizontal(page, "pestañas de Ajustes");

  // Focus with the keyboard to activate :focus-visible and check that the outline fits inside the
  // box with horizontal scrolling.
  await enlaces.first().focus();
  await page.keyboard.press("Tab");
  const enfocada = enlaces.nth(1);
  await expect(enfocada).toBeFocused();

  const contorno = await enfocada.evaluate((el) => {
    const caja = el.closest("nav");
    if (!caja) return null;
    const estilo = getComputedStyle(el);
    const grosor = Number.parseFloat(estilo.outlineWidth) || 0;
    const desplazamiento = Number.parseFloat(estilo.outlineOffset) || 0;
    const rectEl = el.getBoundingClientRect();
    const rectCaja = caja.getBoundingClientRect();
    return {
      grosor,
      arribaContorno: rectEl.top - desplazamiento - grosor,
      abajoContorno: rectEl.bottom + desplazamiento + grosor,
      arribaCaja: rectCaja.top,
      abajoCaja: rectCaja.bottom,
    };
  });

  expect(contorno).not.toBeNull();
  expect(contorno?.grosor ?? 0).toBeGreaterThan(0);
  expect(contorno?.arribaContorno ?? 0).toBeGreaterThanOrEqual((contorno?.arribaCaja ?? 0) - 0.5);
  expect(contorno?.abajoContorno ?? 0).toBeLessThanOrEqual((contorno?.abajoCaja ?? 0) + 0.5);
});
