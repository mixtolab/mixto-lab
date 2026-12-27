import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, cambiarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * En teléfono (390×844), el editor de datasets no debe ensanchar la página: ni el editor, ni
 * Versiones, ni el aviso de cambio de columnas ni la pestaña Columnas. La barra de pestañas se
 * desplaza dentro de su propia caja.
 *
 * La fuente trae una columna de nombre largo y sin espacios, como las de muchas bodegas, y la
 * conexión se llama igual de largo: un nombre así no se parte solo y, si la pantalla no lo corta,
 * ensancha la página igual que la barra.
 */
const FUENTE = { nombre: "recorrido_telefono", clave: "clave-inventada-de-telefono-8842" };
const COLUMNA_LARGA = "monto_total_facturado_en_el_periodo_sin_descuentos_ni_impuestos";
const CONEXION_LARGA = "bodega_de_ventas_consolidadas_de_todas_las_regiones_y_canales";
const PARAMETRO_LARGO = "parametro_de_cuarenta_caracteres_sin_esp";
/** Lo que se espera a que termine un desplazamiento animado de la barra antes de medirla. */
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

/** La pestaña está entera dentro de la ventana, a lo ancho, sin que la página se haya movido. */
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

  // 1. El editor recién abierto no pasa el ancho de la ventana.
  await expect(page.getByRole("heading", { name: "Ventas en teléfono" })).toBeVisible();
  await expect(page.getByText(CONEXION_LARGA, { exact: true })).toBeVisible();
  await sinDesbordeHorizontal(page, "editor inicial");

  // La barra de pestañas se desplaza dentro de su propia caja, sin empujar la página.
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

  // La última pestaña no cabe al abrir: al elegirla queda entera a la vista y la página no se mueve.
  await page.getByRole("tab", { name: "Datos", exact: true }).click();
  await pestanaALaVista(page, "Datos");
  await sinDesbordeHorizontal(page, "pestaña Datos");

  // Con el teclado: las flechas dan la vuelta, y la pestaña que recibe el foco queda entera a la
  // vista. Si la flecha además desplazara la barra, ese movimiento llegaría animado y después
  // del evento: por eso se espera antes de medir, para ver la barra ya quieta.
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

  // Ejecutar la consulta para llenar Resultados y medir las columnas.
  await consulta(page).click();
  await page.keyboard.insertText("select * from ventas");
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });
  await ejecutar.click();
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await sinDesbordeHorizontal(page, "editor con resultados");

  // Ejecutar pasa a Resultados desde la última pestaña: la elegida vuelve a quedar a la vista.
  await pestanaALaVista(page, "Resultados");

  // 2. Pestaña Columnas, con la columna de nombre largo.
  await page.getByRole("tab", { name: "Columnas" }).click();
  await expect(page.locator("#column-0-role")).toBeVisible();
  await expect(page.getByText(COLUMNA_LARGA, { exact: true })).toBeVisible();
  await sinDesbordeHorizontal(page, "pestaña Columnas");

  // Guardar y publicar versión 1 para probar Versiones y el aviso de cambio de columnas.
  await page.getByRole("button", { name: "Guardar versión" }).click();
  const formulario = page.getByRole("form", { name: "Guardar una versión" });
  await formulario.getByLabel("Publicarla ahora").check();
  await formulario.getByRole("button", { name: "Guardar versión" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();

  // 3. Pestaña Versiones.
  await page.getByRole("tab", { name: "Versiones" }).click();
  const versiones = page.getByRole("list", { name: "Versiones del dataset" });
  await expect(versiones.getByRole("listitem")).toHaveCount(1);
  await sinDesbordeHorizontal(page, "pestaña Versiones");

  // 4. Aviso de cambio de columnas tras cambiar la fuente y ejecutar la versión publicada. El
  // aviso nombra la columna larga, la que se fue y la que llegó.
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

  // Volver a comprobar Columnas y Versiones con el aviso de cambio visible.
  await page.getByRole("tab", { name: "Columnas" }).click();
  await expect(page.locator("#column-0-role")).toBeVisible();
  await sinDesbordeHorizontal(page, "pestaña Columnas con aviso");

  await page.getByRole("tab", { name: "Versiones" }).click();
  await expect(versiones.getByRole("listitem")).toHaveCount(1);
  await sinDesbordeHorizontal(page, "pestaña Versiones con aviso");

  // La comparación de versiones también nombra las columnas: el borrador se mide contra la
  // fuente cambiada y se compara con lo publicado.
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

  // 5. Pestaña Parámetros con un parámetro sin declarar de 40 caracteres (el tope).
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

  // Enfocar con teclado para activar :focus-visible y comprobar que el contorno cabe dentro de la
  // caja con desplazamiento horizontal.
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
