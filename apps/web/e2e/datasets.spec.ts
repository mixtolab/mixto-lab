import es from "../messages/es.json" with { type: "json" };
import { block, openData, search, source, tableIn } from "./data-place";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";
import { lupaDentroDelCampo } from "./lupa";
import { keepVersion, openPanel, publish, rowsOf, showQuery } from "./table";
import { crearPagina } from "./visor";

/**
 * The walkthrough's real source: three made-up sales, one from a month ago and two to come. The
 * account reads its schema without naming it, so the query says only `ventas`.
 */
const FUENTE = { nombre: "recorrido_datasets", clave: "clave-inventada-de-datasets-7731" };

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: `select current_date + d as dia, total from (values (-30, 100), (30, 250), (31, 300)) as v(d, total)`,
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const CONEXION = "Fuente de ventas";
const CONSULTA = "select total from ventas where dia >= {{desde}}";
const AGREGADO = " order by dia";

/** A date as a date field writes it, counting days from today. */
function diasDesdeHoy(dias: number): string {
  const fecha = new Date();
  fecha.setUTCDate(fecha.getUTCDate() + dias);
  return fecha.toISOString().slice(0, 10);
}

const aviso = (page: Page, texto: string) => page.getByText(texto, { exact: true });
const consulta = (page: Page) => page.getByRole("textbox", { name: "Texto de la consulta" });

async function reemplazarConsulta(page: Page, texto: string): Promise<void> {
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(texto);
}

async function escribirAlFinal(page: Page, texto: string): Promise<void> {
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(texto);
}

test("datasets: crear, escribir la consulta con un parámetro, guardar versiones, publicar, comparar y volver", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  await conectarFuente(page.request, FUENTE, CONEXION);

  // The data is in the navigation: the source is there, and has no table yet.
  await openData(page);
  await expect(source(page, CONEXION)).toBeVisible();
  await expect(page.getByText(es.data.noTablesAtAll)).toBeVisible();

  // New dataset over the example connection: what is not brought as it is, is written.
  await page.getByRole("link", { name: es.data.bring }).last().click();
  await page.waitForURL("**/data/bring");
  await page.getByRole("button", { name: es.bring.sql, exact: true }).click();
  await page.waitForURL("**/datasets/new");
  await page.getByLabel("Nombre").fill("Ventas del mes");
  await page.getByLabel("Carpeta").fill("mensual / ventas");
  await expect(page.getByLabel("Conexión")).toContainText(CONEXION);
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: "Ventas del mes" })).toBeVisible();
  await expect(page.getByText("Sin versión publicada")).toBeVisible();

  // The query is written: there are unsaved changes and the query names an undeclared parameter.
  await consulta(page).click();
  await page.keyboard.insertText(CONSULTA);
  await expect(page.getByTestId("draft-state")).toHaveText("Sin guardar");

  // With unsaved changes, a link of the app asks before leaving; if one says no, everything goes on.
  let pregunta = "";
  page.once("dialog", (dialog) => {
    pregunta = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: es.nav.data, exact: true }).last().click();
  expect(pregunta).toContain("Hay cambios sin guardar");
  await expect(page).toHaveURL(/\/datasets\/[0-9a-f-]+$/);
  await expect(consulta(page)).toContainText("{{desde}}");

  // Inside the editor Tab indents; with Esc and then Tab one leaves with the keyboard, as the help
  // says.
  await expect(page.getByText("Para salir con el teclado: Esc y luego Tab.")).toBeVisible();
  await consulta(page).click();
  await page.keyboard.press("Tab");
  await expect(consulta(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(consulta(page)).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(consulta(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(consulta(page)).toHaveText(CONSULTA);

  await openPanel(page, "values");
  await page.getByRole("button", { name: "Declarar desde" }).click();
  await page.locator("#param-0-label").fill("Desde");
  await page.locator("#param-0-type").selectOption("date");
  await page.locator("#param-0-default").selectOption("yesterday");
  await expect(page.getByRole("button", { name: "Declarar desde" })).toHaveCount(0);

  // A parameter with an error does not let it be saved, and says so.
  await page.getByRole("button", { name: "Agregar parámetro" }).click();
  await page.locator("#param-1-name").fill("Desde");
  await expect(
    page.getByText("El nombre de un parámetro empieza con una letra minúscula", { exact: false }),
  ).toBeVisible();
  await page.locator("#param-1-name").fill("desde");
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(
    page.getByText("Hay valores con errores. Corrígelos en «Valores» para guardar."),
  ).toBeVisible();
  await expect(page.getByText("El nombre desde está repetido.")).toBeVisible();
  await page.getByRole("button", { name: "Quitar el parámetro desde" }).last().click();

  // Saving the draft with the shortcut, pressed twice in a row: it is saved only once and the
  // notice that the draft changed in another tab does not appear.
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+s");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(aviso(page, "Borrador guardado.")).toBeVisible();
  await expect(page.getByTestId("draft-state")).not.toHaveText("Sin guardar");
  await expect(page.getByText("cambió en otra pestaña")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cargar de nuevo" })).toHaveCount(0);

  // First version, published on saving.
  await publish(page, "Primera versión");
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();
  await expect(page.getByText("Publicada la versión 1")).toBeVisible();

  // Second version, not published: the query changes but what is published stays the same.
  await escribirAlFinal(page, AGREGADO);
  await keepVersion(page, "Con orden");
  await expect(aviso(page, "Quedó guardada la versión 2.")).toBeVisible();
  await expect(page.getByText("Publicada la versión 1")).toBeVisible();

  // What is published (1) is no longer the version the draft starts from (2): before publishing
  // over it there is a warning.
  await page.getByRole("button", { name: "Publicar", exact: true }).click();
  await expect(
    page
      .getByRole("form", { name: "Publicar" })
      .getByText(/no es la versión de la que partió tu borrador/),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  const direccionDelDataset = page.url();

  // Another person with the editor role opens the dataset: sees what is published, not the first
  // one's draft.
  const enlace = await invitar(page, INVITADO.correo, "Editor");
  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await aceptarInvitacion(paginaInvitada, enlace, INVITADO);
  await paginaInvitada.goto(direccionDelDataset);
  await expect(
    paginaInvitada.getByRole("heading", { name: "Ventas del mes", exact: true }),
  ).toBeVisible();
  await showQuery(paginaInvitada);
  await expect(consulta(paginaInvitada)).toContainText("{{desde}}");
  await expect(consulta(paginaInvitada)).not.toContainText("order by dia");
  await invitada.close();

  // Versions: 2 is the newest and 1 the published one; compare 1 with the draft.
  await page.goto(direccionDelDataset);
  // It opens with its rows already read, with the value of each day: from yesterday there are two.
  const resultados = rowsOf(page);
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await expect(resultados).toContainText("250");
  await showQuery(page);
  await openPanel(page, "history");
  const versiones = page.getByRole("list", { name: "Versiones de la tabla" });
  await expect(versiones.getByRole("listitem")).toHaveCount(2);
  const primera = versiones.getByRole("listitem").filter({ hasText: "Versión 1" });
  const segunda = versiones.getByRole("listitem").filter({ hasText: "Versión 2" });
  await expect(primera.getByText("Publicada", { exact: true })).toBeVisible();
  await expect(segunda.getByText("Con orden")).toBeVisible();
  await primera.getByRole("button", { name: "Comparar con mi borrador" }).click();
  await expect(page.locator('[data-kind="added"]')).toContainText("order by dia");
  await expect(page.locator('[data-kind="removed"]')).toContainText("{{desde}}");

  // Publish 2, and then go back to 1.
  await segunda.getByRole("button", { name: "Publicar" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 2.")).toBeVisible();
  await expect(segunda.getByText("Publicada", { exact: true })).toBeVisible();
  await primera.getByRole("button", { name: "Volver a esta versión" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();
  await expect(primera.getByText("Publicada", { exact: true })).toBeVisible();

  // Take 1 to the draft: the editor goes back to its text.
  await expect(consulta(page)).toContainText("order by dia");
  await primera.getByRole("button", { name: "Llevar al borrador" }).click();
  await expect(aviso(page, "La versión 1 está en tu borrador.")).toBeVisible();
  await expect(consulta(page)).not.toContainText("order by dia");

  // Run the draft against the source: from yesterday (the default value) the two sales to come
  // arrive, and not the one from a month ago.
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });
  await ejecutar.click();
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await expect(resultados).toContainText("250");
  await expect(resultados).toContainText("300");
  await expect(resultados).not.toContainText("100");

  // An unclosed optional block: the engine says which line and column it is on.
  await escribirAlFinal(page, " [[ and total > {{desde}}");
  await ejecutar.click();
  await expect(
    page.getByText(`Línea 1, columna ${CONSULTA.length + 2}: un bloque opcional sin cerrar`, {
      exact: true,
    }),
  ).toBeVisible();

  // A column that does not exist: the source says so, and whoever edits sees its original message.
  await reemplazarConsulta(page, "select costo from ventas where dia >= {{desde}}");
  // Estimating the draft, with unsaved changes, says the same as running it: the source did not
  // understand it, and it is not left as a run.
  const estimar = page.getByRole("button", { name: "Estimar costo" });
  await estimar.click();
  await expect(page.getByText("No se pudo estimar.", { exact: true })).toBeVisible();
  await expect(page.getByText("La fuente no entendió la consulta.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cerrar", exact: true }).first().click();
  await ejecutar.click();
  await expect(page.getByText("La fuente no entendió la consulta.", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Mensaje de la fuente: .*costo/)).toBeVisible();

  // The draft stops using the parameter; the published version (1) keeps using it. Running the
  // published one asks for its parameters, not the draft's, and the value arrives.
  await reemplazarConsulta(page, "select total from ventas");
  // The draft with unsaved changes is saved and estimated: the source says what it would read.
  await estimar.click();
  await expect(page.getByText(/^Leería unos .*lo estima la fuente/)).toBeVisible();
  await page.getByRole("button", { name: "Cerrar", exact: true }).first().click();
  await openPanel(page, "values");
  await page.getByRole("button", { name: "Quitar el parámetro desde" }).click();
  await expect(page.locator("#run-desde")).toHaveCount(0);
  await page.getByLabel("Qué ejecutar").selectOption("published");
  await page.locator("#run-desde").fill(diasDesdeHoy(-40));
  await ejecutar.click();
  await expect(page.getByText("3 filas", { exact: true })).toBeVisible();
  await expect(resultados).toContainText("100");

  // Estimating does not run: the source says what it would read, and no other run is left in the
  // history.
  await page.getByRole("button", { name: "Estimar costo" }).click();
  await expect(page.getByText("Costo estimado antes de ejecutar", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Leería unos .*lo estima la fuente/)).toBeVisible();
  await page.getByRole("button", { name: "Cerrar", exact: true }).first().click();

  // The history is read from the server, the newest run first. Opening the table with rows to see
  // is one more reading: that of the guest and that of coming back. So is each of the two versions
  // that was saved with a query nobody had run.
  const historia = await openPanel(page, "history");
  await historia.getByRole("button", { name: "Lecturas" }).click();
  const ejecuciones = page.getByRole("list", { name: "Historial de ejecuciones de esta tabla" });
  await expect(ejecuciones.getByRole("listitem")).toHaveCount(8);
  await expect(ejecuciones.getByRole("listitem").first()).toContainText("3 filas");
  await expect(ejecuciones.getByRole("listitem").first()).toContainText("Versión 1");
  // It is filtered by status: the failed ones show their reason.
  await page.getByLabel("Estado").selectOption("failed");
  await expect(ejecuciones.getByRole("listitem")).toHaveCount(2);
  await expect(ejecuciones.getByRole("listitem").first()).toContainText("Falló");

  // The draft is saved before leaving, so the screen does not ask.
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(aviso(page, "Borrador guardado.")).toBeVisible();

  // It is under its source and in its folder, with its columns: publishing it read it (ADR 0465).
  await openData(page);
  const fila = tableIn(block(page), "Ventas del mes");
  await expect(fila).toBeVisible();
  await expect(fila).not.toContainText(es.data.columnsUnknown);
  await source(page, "mensual/ventas").click();
  await expect(fila).toBeVisible();
  await source(page, es.data.allSources).click();
  // It searches while typing, also inside of the query, and what is searched stays in the address.
  const buscador = search(page);
  await lupaDentroDelCampo(buscador);
  await buscador.fill("ventas where");
  await expect(page).toHaveURL(/\?search=ventas\+where$/);
  await expect(fila).toContainText(es.data.inQuery);
  await buscador.fill("no existe");
  await expect(page.getByText(es.data.nothingCalled.replace("{text}", "no existe"))).toBeVisible();
  await buscador.fill("");
  await expect(fila).toBeVisible();
  // The link of the menu leads to all of it: the search box does not keep what was there before.
  await buscador.fill("no existe");
  await expect(page).toHaveURL(/\?search=no\+existe$/);
  await page
    .getByRole("navigation", { name: "Navegación principal" })
    .getByRole("link", { name: es.nav.data })
    .click();
  await expect(page).toHaveURL(/\/data$/);
  await expect(buscador).toHaveValue("");
  await expect(fila).toBeVisible();
});

test("a query nobody ran is run before it is published, and its columns go with it", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await conectarFuente(page.request, FUENTE, CONEXION);
  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Ventas al publicar");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  const own = new URL(page.url()).pathname;
  const datasetId = own.split("/").at(-1) ?? "";
  const row = tableIn(block(page), "Ventas al publicar");

  // Written and published at once: the columns are those of the query, and the rows are there.
  await consulta(page).click();
  await page.keyboard.insertText("select total from ventas");
  await publish(page);
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();
  await expect(page.getByText("3 filas", { exact: true })).toBeVisible();

  // A new column, without running it: whoever uses the table can already choose it.
  await reemplazarConsulta(page, "select total, dia from ventas");
  await publish(page);
  await expect(aviso(page, "Ahora los lectores ven la versión 2.")).toBeVisible();
  await openData(page);
  await search(page).fill("dia");
  await expect(row.getByRole("link", { name: "dia", exact: true })).toBeVisible();

  // A page goes by that column. Taking it out says so before anybody is left without it.
  await crearPagina(page, datasetId, "ventas-por-dia", [
    {
      id: "detalle",
      type: "table",
      typeVersion: 1,
      title: "Ventas por día",
      layout: {
        phone: { x: 0, y: 0, w: 4, h: 4 },
        tablet: { x: 0, y: 0, w: 8, h: 4 },
        desktop: { x: 0, y: 0, w: 12, h: 4 },
      },
      options: {},
      data: { dataset: "ventas", params: {}, slots: { columns: ["dia", "total"] } },
    },
  ]);
  await page.goto(own);
  await showQuery(page);
  await reemplazarConsulta(page, "select total from ventas");
  await publish(page);
  const warning = page.getByRole("alertdialog", { name: es.publishImpact.title });
  await expect(warning).toContainText("dia");
  await warning.getByRole("button", { name: es.publishImpact.cancel }).click();
  await expect(page.getByText("Publicada la versión 2")).toBeVisible();

  // One the source does not understand is not published: it says why, and the text stays.
  await reemplazarConsulta(page, "select costo from ventas");
  await publish(page);
  await expect(page.getByText("La fuente no entendió la consulta.", { exact: true })).toBeVisible();
  await expect(page.getByText("Publicada la versión 2")).toBeVisible();
  await expect(consulta(page)).toContainText("select costo from ventas");
  await openPanel(page, "history");
  await expect(
    page.getByRole("list", { name: "Versiones de la tabla" }).getByRole("listitem"),
  ).toHaveCount(2);
});

test("en el editor, teclear sobre una selección la reemplaza y un paréntesis la envuelve", async ({
  page,
}) => {
  // Chrome, on replacing a colored word, would try to put an inline style on what is typed; the
  // editor does that replacement itself (ADR 0058). The watcher of `fixtures.ts` fails the
  // walkthrough if the browser gets to try it.
  await completarPrimerArranque(page);
  await conectarFuente(page.request, FUENTE, CONEXION);
  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Selección");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);

  const editor = consulta(page);
  await editor.click();
  await page.keyboard.insertText("select total from ventas");
  const seleccionar = async (desde: number, largo: number) => {
    await page.keyboard.press("ControlOrMeta+Home");
    for (let i = 0; i < desde; i += 1) await page.keyboard.press("ArrowRight");
    for (let i = 0; i < largo; i += 1) await page.keyboard.press("Shift+ArrowRight");
  };

  // The keyword, colored, is replaced key by key.
  await seleccionar(0, 6);
  await page.keyboard.type("SELECT");
  await expect(editor).toHaveText("SELECT total from ventas");

  // A parenthesis over a selection wraps it, as before.
  await seleccionar(7, 5);
  await page.keyboard.type("(");
  await expect(editor).toHaveText("SELECT (total) from ventas");

  // And undo goes back one step at a time.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toHaveText("SELECT total from ventas");
});
