/**
 * Armar una página desde la pantalla (tarea 21 de F2, ADR 0236): es la condición de terminada de la
 * tarea, así que el recorrido no crea la página por la API. El dataset sí (su pantalla tiene su
 * propio recorrido).
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararDataset } from "./visor";

test.use({ viewport: { width: 1280, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const RAIZ = `/w/${ESPACIO.direccion}`;
const NOMBRE = "Ventas inventadas";

/** El botón de la galería de un tipo, por su nombre en el catálogo de la app. */
const agregar = (page: Page, nombre: string) =>
  page.getByRole("button", {
    name: es.pages.gallery.add.replace("{name}", nombre),
    exact: true,
  });

async function agregarWidget(page: Page, nombre: string, titulo: string) {
  await agregar(page, nombre).click();
  await page.getByRole("textbox", { name: es.pages.gallery.title }).fill(titulo);
  await page
    .getByRole("combobox", { name: es.pages.gallery.dataset })
    .selectOption({ label: "Ventas por tienda" });
  await page.getByRole("button", { name: es.pages.gallery.confirm }).click();
  // Agregar guarda, y la página dibujada lleva a la vista lo recién puesto.
  const aviso = es.pages.gallery.addedSaved.replace("{name}", titulo);
  await expect(page.getByRole("status").filter({ hasText: aviso })).toBeVisible();
  const previa = page.getByRole("region", { name: es.pages.editor.previewLabel });
  await expect(previa.getByRole("region", { name: titulo })).toBeInViewport();
}

/** La barra lateral: el encabezado de arriba repite el nombre de la sección. */
const menu = (page: Page) => page.getByRole("navigation", { name: es.shell.mainNav });

test("se arma y publica una página nueva completa sin salir de la app", async ({ page }) => {
  await prepararDataset(page);
  await page.goto(RAIZ);
  await menu(page).getByRole("link", { name: es.nav.pages, exact: true }).click();
  await expect(page.getByText(es.pages.list.empty, { exact: true })).toBeVisible();
  await page.getByRole("link", { name: es.pages.list.new }).click();
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(NOMBRE);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(page.getByRole("heading", { level: 1, name: NOMBRE })).toBeVisible();

  await agregarWidget(page, "Barras", "Venta por tienda");
  await agregarWidget(page, "Tabla", "Detalle");
  // Se abre en la página dibujada: el código queda en su pestaña.
  await expect(page.getByRole("textbox", { name: es.pages.editor.documentLabel })).toBeHidden();

  // La vista previa dibuja la versión guardada con sus datos, antes de publicarla.
  const previa = page.getByRole("region", { name: es.pages.editor.previewLabel });
  const tabla = previa.getByRole("region", { name: "Detalle" });
  await tabla.scrollIntoViewIfNeeded();
  await expect(tabla.getByRole("cell", { name: "Norte" })).toBeVisible();
  await expect(tabla.getByRole("cell", { name: "20" })).toBeVisible();

  await page.getByRole("button", { name: es.pages.editor.publish, exact: true }).click();
  await expect(page.getByText(es.pages.editor.published)).toBeVisible();
  await page.getByRole("link", { name: es.pages.editor.open }).click();
  await expect(page).toHaveURL(`${RAIZ}/p/ventas-inventadas`);
  const publicada = page.getByRole("region", { name: "Detalle" });
  await publicada.scrollIntoViewIfNeeded();
  await expect(publicada.getByRole("cell", { name: "Sur" })).toBeVisible();

  // De la página se vuelve a su editor, la lista la muestra publicada y la portada lo da por hecho.
  await page.getByRole("link", { name: es.viewer.edit }).click();
  await expect(page).toHaveURL(/\/pages\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { level: 1, name: NOMBRE })).toBeVisible();
  await page.goto(`${RAIZ}/pages`);
  await expect(
    page.getByRole("row", { name: NOMBRE }).getByText(es.pages.list.published),
  ).toBeVisible();

  // El estado de la lista se elige en un menú que se abre, y elegir filtra al momento.
  const filtrar = async (actual: string, opcion: string) => {
    await page.getByRole("button", { name: `${es.pages.list.statusLabel}: ${actual}` }).click();
    await page.getByRole("menuitemradio", { name: opcion, exact: true }).click();
  };
  const enLaLista = page.getByRole("row", { name: NOMBRE });
  await filtrar(es.pages.list.allStatuses, es.pages.list.draft);
  await expect(page).toHaveURL(`${RAIZ}/pages?status=draft`);
  await expect(enLaLista).toBeHidden();
  await filtrar(es.pages.list.draft, es.pages.list.published);
  await expect(enLaLista).toBeVisible();

  await page.goto(RAIZ);
  await expect(page.getByRole("link", { name: es.home.steps.page.review })).toBeVisible();

  // Abrir una versión anterior lo dice, y al guardar la página dibujada es esa.
  await page.goto(`${RAIZ}/pages`);
  await page.getByRole("link", { name: es.pages.list.editPage.replace("{name}", NOMBRE) }).click();
  await page.getByRole("button", { name: es.pages.side.versions, exact: true }).click();
  await page.getByRole("button", { name: es.pages.versions.load.replace("{number}", "1") }).click();
  const abierta = es.pages.editor.openedUnsaved.replace("{number}", "1");
  await expect(page.getByRole("status").filter({ hasText: abierta })).toBeVisible();
  await page.getByRole("button", { name: es.pages.editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: es.pages.editor.saved })).toBeVisible();
  await expect(page.getByText(es.viewer.noWidgets)).toBeVisible();
});

/** El menú de acciones de una página de la lista. */
async function accion(page: Page, nombre: string, cual: string) {
  await page.getByRole("button", { name: es.pages.list.more.replace("{name}", nombre) }).click();
  await page.getByRole("menuitem", { name: cual }).click();
}

test("desde la lista se cambia el nombre de una página y se duplica", async ({ page }) => {
  await prepararDataset(page);
  await page.goto(`${RAIZ}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(NOMBRE);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await agregarWidget(page, "Tabla", "Detalle");
  await page.getByRole("button", { name: es.pages.editor.publish, exact: true }).click();
  await expect(page.getByText(es.pages.editor.published)).toBeVisible();

  // Publicada, el nombre cambia en la lista y avisa que el título publicado sigue igual.
  await page.goto(`${RAIZ}/pages`);
  await accion(page, NOMBRE, es.pages.list.rename);
  const nombrar = page.getByRole("dialog", { name: es.pages.actions.renameTitle });
  await nombrar.getByRole("textbox", { name: es.pages.actions.name }).fill("Cierre inventado");
  await nombrar.getByRole("textbox", { name: es.pages.actions.folder }).fill("Finanzas");
  await nombrar.getByRole("button", { name: es.pages.actions.save }).click();
  await expect(nombrar.getByText(es.pages.actions.retitled)).toBeVisible();
  await nombrar.getByRole("button", { name: es.pages.actions.close }).first().click();
  const tabla = page.getByRole("table");
  await expect(tabla.getByRole("link", { name: "Cierre inventado", exact: true })).toBeVisible();

  // El diálogo abre en el nombre y, al cancelar, el foco vuelve al menú de la fila.
  await accion(page, "Cierre inventado", es.pages.list.rename);
  await expect(nombrar.getByRole("textbox", { name: es.pages.actions.name })).toBeFocused();
  // Otra persona (aquí, otra pestaña) la cambia con la lista ya abierta: se rechaza y se ve lo suyo.
  const otra = await page.context().newPage();
  await otra.goto(`${RAIZ}/pages`);
  await accion(otra, "Cierre inventado", es.pages.list.rename);
  const suyo = otra.getByRole("dialog", { name: es.pages.actions.renameTitle });
  await suyo.getByRole("textbox", { name: es.pages.actions.folder }).fill("Comercial");
  await suyo.getByRole("button", { name: es.pages.actions.save }).click();
  await expect(suyo).toBeHidden();
  await otra.close();
  await nombrar.getByRole("textbox", { name: es.pages.actions.folder }).fill("Otra");
  await nombrar.getByRole("button", { name: es.pages.actions.save }).click();
  await expect(nombrar.getByRole("alert")).toHaveText(es.pages.actions.stale);
  await expect(nombrar.getByRole("textbox", { name: es.pages.actions.folder })).toHaveValue(
    "Comercial",
  );
  await nombrar.getByRole("button", { name: es.pages.actions.cancel }).click();
  await expect(
    page.getByRole("button", { name: es.pages.list.more.replace("{name}", "Cierre inventado") }),
  ).toBeFocused();

  // La copia abre su editor, con lo mismo dentro y sin publicar.
  await accion(page, "Cierre inventado", es.pages.list.duplicate);
  const copiar = page.getByRole("dialog", { name: es.pages.actions.duplicateTitle });
  await copiar.getByRole("button", { name: es.pages.actions.create }).click();
  const copia = es.pages.actions.copyName.replace("{name}", "Cierre inventado");
  await expect(page.getByRole("heading", { level: 1, name: copia })).toBeVisible();
  const previa = page.getByRole("region", { name: es.pages.editor.previewLabel });
  await expect(previa.getByRole("region", { name: "Detalle" })).toBeVisible();
  await page.goto(`${RAIZ}/pages`);
  await expect(
    page.getByRole("row", { name: copia }).getByText(es.pages.list.published),
  ).toBeHidden();
  await expect(tabla.getByRole("link", { name: copia, exact: true })).toBeVisible();
});

test("desde la lista se borra una página, se deshace y se restaura después", async ({ page }) => {
  await prepararDataset(page);
  await page.goto(`${RAIZ}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(NOMBRE);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await agregarWidget(page, "Tabla", "Detalle");
  await page.getByRole("button", { name: es.pages.editor.publish, exact: true }).click();
  await expect(page.getByText(es.pages.editor.published)).toBeVisible();

  await page.goto(`${RAIZ}/pages`);
  const tabla = page.getByRole("table");
  const enLista = tabla.getByRole("link", { name: NOMBRE, exact: true });
  const confirmar = page.getByRole("alertdialog", { name: es.pages.actions.deleteTitle });
  const borrar = async () => {
    await accion(page, NOMBRE, es.pages.list.delete);
    await confirmar.getByRole("button", { name: es.pages.actions.delete, exact: true }).click();
    await expect(
      confirmar.getByText(es.pages.actions.deleted.replace("{name}", NOMBRE)),
    ).toBeVisible();
  };
  await borrar();
  await confirmar.getByRole("button", { name: es.pages.actions.undo }).click();
  await expect(confirmar).toBeHidden();
  await expect(enLista).toBeVisible();

  // Cerrado el aviso, sigue en «Borradas» y su dirección no abre nada.
  await borrar();
  await confirmar.getByRole("button", { name: es.pages.actions.close }).first().click();
  await expect(enLista).toBeHidden();
  const borradas = page.getByRole("region", { name: es.pages.list.deletedTitle });
  await expect(borradas.getByText(NOMBRE)).toBeVisible();
  await page.goto(`${RAIZ}/p/ventas-inventadas`);
  await expect(page.getByRole("heading", { name: es.states.notFoundTitle })).toBeVisible();

  await page.goto(`${RAIZ}/pages`);
  await borradas
    .getByRole("button", { name: es.pages.list.restoreName.replace("{name}", NOMBRE) })
    .click();
  await expect(enLista).toBeVisible();
  await expect(borradas).toBeHidden();
  await page.goto(`${RAIZ}/p/ventas-inventadas`);
  await expect(page.getByRole("region", { name: "Detalle" })).toBeVisible();
});

test("lo escrito a mano se revisa al momento y no se pierde al salir sin querer", async ({
  page,
}) => {
  await prepararDataset(page);
  await page.goto(`${RAIZ}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(NOMBRE);
  await page.getByRole("button", { name: es.pages.new.create }).click();

  const documento = page.getByRole("textbox", { name: es.pages.editor.documentLabel });
  const verCodigo = () =>
    page.getByRole("button", { name: es.pages.editor.viewDocument, exact: true }).click();
  await verCodigo();
  await documento.click();
  // Una clave de más, justo después de la primera llave. El editor cierra solo las comillas.
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type('"otra');
  await expect(page.getByText(es.pages.editor.notJson)).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(": 1,");
  await expect(page.getByText(es.pages.problem.unknown_key)).toBeVisible();
  await expect(page.getByText(es.pages.editor.unsaved)).toBeVisible();

  // Con cambios sin guardar, un enlace pregunta antes de salir.
  let pregunta = "";
  page.once("dialog", (dialogo) => {
    pregunta = dialogo.message();
    void dialogo.dismiss();
  });
  await menu(page).getByRole("link", { name: es.nav.pages, exact: true }).click();
  expect(pregunta).toBe(es.pages.editor.leave);
  await expect(documento).toBeVisible();

  // Si igual se sale, lo escrito vuelve al entrar, y se puede descartar.
  page.once("dialog", (dialogo) => dialogo.accept());
  await page.reload();
  await expect(page.getByText(es.pages.editor.recovered)).toBeVisible();
  await verCodigo();
  await expect(documento).toContainText('"otra"');
  await page.getByRole("button", { name: es.pages.editor.discard }).click();
  await expect(documento).not.toContainText('"otra"');

  // Borrada desde otra pestaña, guardar lo dice en vez de pedir que se reintente.
  await documento.fill(
    JSON.stringify({
      schemaVersion: 1,
      title: "Otro título",
      datasets: {},
      variables: {},
      widgets: [],
    }),
  );
  await expect(page.getByText(es.pages.editor.unsaved)).toBeVisible();
  const otra = await page.context().newPage();
  await otra.goto(`${RAIZ}/pages`);
  await accion(otra, NOMBRE, es.pages.list.delete);
  const confirmar = otra.getByRole("alertdialog", { name: es.pages.actions.deleteTitle });
  await confirmar.getByRole("button", { name: es.pages.actions.delete, exact: true }).click();
  await expect(
    confirmar.getByText(es.pages.actions.deleted.replace("{name}", NOMBRE)),
  ).toBeVisible();
  await otra.close();
  await page.getByRole("button", { name: es.pages.editor.save, exact: true }).click();
  await expect(page.getByText(es.pages.editor.gone)).toBeVisible();
});

test("en un teléfono, la lista, la página nueva y el editor caben sin desplazarse de lado", async ({
  page,
}) => {
  await prepararDataset(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const sinDesborde = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);

  await page.goto(`${RAIZ}/pages/new`);
  await sinDesborde();
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(NOMBRE);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(page.getByRole("heading", { level: 1, name: NOMBRE })).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").at(-1);

  await agregarWidget(page, "Tabla", "Detalle");
  await sinDesborde();
  await page.goto(`${RAIZ}/pages/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: NOMBRE })).toBeVisible();
  await sinDesborde();

  await page.goto(`${RAIZ}/pages`);
  await expect(page.getByRole("link", { name: NOMBRE, exact: true })).toBeVisible();
  await sinDesborde();
  await accion(page, NOMBRE, es.pages.list.rename);
  await expect(page.getByRole("dialog", { name: es.pages.actions.renameTitle })).toBeVisible();
  await sinDesborde();
});
