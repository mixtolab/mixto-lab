/**
 * The formula editor (F3 task 27, ADR 0284), handled with the keyboard as a person does: a model metric and a
 * calculated field of a widget. It suggests, explains the function the cursor is in, marks what is not valid
 * and what is written is left saved. Escape with the suggestions open only closes them: it does not close the
 * metric window with what was written. Everything is made up.
 */

import type { Page } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO, elegirOpcion } from "./helpers";
import { armarModelo, publicarVentas } from "./modelos";

const FUENTE = { nombre: "recorrido_editor_formulas", clave: "clave-inventada-editor-formulas-4" };
const RAIZ = `/w/${ESPACIO.direccion}`;
const API = `/api/w/${ESPACIO.direccion}`;
const METRICA = "Venta doble";

test.use({ viewport: { width: 1280, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

/**
 * A page with a table of sales by store, with those measures (all add up the amount) and without
 * calculated fields. Returns where it is edited.
 */
async function crearPagina(page: Page, medidas: readonly string[] = ["monto"]): Promise<string> {
  const lista = await page.request.get(`${API}/datasets`);
  const cuerpoLista = (await lista.json()) as { id: string; name: string }[];
  const ventas = cuerpoLista.find((one) => one.name === "Ventas");
  if (ventas === undefined) throw new Error(JSON.stringify(cuerpoLista));
  const caja = { x: 0, y: 0, w: 8, h: 4 };
  const creada = await page.request.post(`${API}/pages`, {
    data: {
      name: "Ventas por tienda",
      slug: "ventas-por-tienda",
      document: {
        schemaVersion: 3,
        title: "Ventas por tienda",
        datasets: { ventas: { id: ventas.id } },
        models: {},
        variables: {},
        widgets: [
          {
            id: "tabla",
            type: "table",
            typeVersion: 1,
            title: "Por tienda",
            layout: { phone: { x: 0, y: 0, w: 12, h: 4 }, tablet: caja, desktop: caja },
            options: {},
            data: {
              dataset: "ventas",
              params: {},
              shape: {
                groupBy: ["tienda"],
                measures: medidas.map((name) => ({ name, agg: "sum", field: "monto" })),
              },
              slots: { columns: ["tienda", ...medidas] },
            },
          },
        ],
      },
    },
  });
  const pagina = (await creada.json()) as { page: { id: string } };
  expect(creada.status(), JSON.stringify(pagina)).toBe(201);
  return `${RAIZ}/pages/${pagina.page.id}`;
}

test("una métrica y un campo calculado se escriben con el editor de fórmulas", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await armarModelo(page);
  const modelo = page.url();

  await page.getByRole("tab", { name: es.models.editor.tabMeasures, exact: true }).click();
  await page.getByRole("button", { name: es.models.measures.add }).click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByLabel(es.models.measures.label).fill(METRICA);
  await elegirOpcion(dialogo.getByLabel(es.models.measures.how), es.models.measures.formula);
  const sugerencias = page.locator(".cm-tooltip-autocomplete");
  await dialogo
    .getByRole("textbox", { name: es.models.measures.formulaLabel, exact: true })
    .click();

  // Between brackets it suggests the metrics and columns of the model and puts the chosen one. It is
  // chosen with a click: the editor does not accept Enter in the first instant of the list, so as not
  // to take an option unintentionally.
  await page.keyboard.type("[Ven");
  await sugerencias.getByText("Venta", { exact: true }).click();
  await page.keyboard.type(" * SU");
  await expect(sugerencias).toBeVisible();
  // Escape closes the suggestions and nothing else: the window goes on with what was written.
  await page.keyboard.press("Escape");
  await expect(sugerencias).toHaveCount(0);
  await expect(dialogo).toBeVisible();
  await expect(dialogo.getByLabel(es.models.measures.label)).toHaveValue(METRICA);

  // Inside a function, its help says which part is being written.
  await page.keyboard.type("M(");
  await expect(dialogo.getByText(es.formulaEditor.fn.sum.use)).toBeVisible();
  await expect(dialogo.getByText(es.formulaEditor.now.replace("{part}", "número"))).toBeVisible();

  // What is not understood disables the save button.
  const guardar = dialogo.getByRole("button", { name: es.models.measures.save });
  await page.keyboard.press("End");
  await page.keyboard.type(" +");
  await expect(guardar).toBeDisabled();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("[ventas].[monto]");
  await expect(dialogo.getByText(es.formulaEditor.fine)).toBeAttached();
  await guardar.click();
  await page.getByRole("button", { name: es.models.editor.publish, exact: true }).click();
  const publicada = es.models.editor.publishedNow.replace("{number}", "2");
  await expect(page.getByText(publicada)).toBeVisible();

  // Another view: on opening the model again, the metric is there with its formula.
  await page.goto(modelo);
  await page.getByRole("tab", { name: es.models.editor.tabMeasures, exact: true }).click();
  await expect(page.getByText(METRICA, { exact: true })).toBeVisible();
  await expect(page.getByText("[venta] * SUM([ventas].[monto])", { exact: true })).toBeVisible();

  // A calculated field of a widget, in the «Fórmulas» tab of the page editor.
  const editor = await crearPagina(page);
  await page.goto(editor);
  const formulas = page.getByRole("button", { name: es.pages.side.formulas, exact: true });
  await formulas.click();
  await expect(page.getByText(es.pages.formulas.empty)).toBeVisible();
  await page.getByRole("button", { name: es.pages.formulas.add }).click();
  await page.getByLabel(es.pages.formulas.name, { exact: true }).fill("parte");
  await page.getByRole("textbox", { name: es.pages.formulas.formula, exact: true }).click();
  await page.keyboard.type("[monto] / TOTAL([mon");
  await sugerencias.getByRole("option").first().click();
  await expect(page.getByText(es.formulaEditor.fine)).toBeAttached();
  await page.getByRole("button", { name: es.pages.formulas.apply }).click();
  await expect(page.getByText(es.pages.editor.unsaved)).toBeVisible();
  await page.getByRole("button", { name: es.pages.editor.save, exact: true }).click();
  await expect(page.getByText(es.pages.editor.saved)).toBeVisible();

  // Another view: on reloading, the widget has the field with its formula.
  await page.goto(editor);
  await formulas.click();
  const herramientas = page.getByRole("region", { name: es.pages.side.label });
  await expect(herramientas.getByText("[monto] / TOTAL([monto])", { exact: true })).toBeVisible();
  // A name that does not exist is marked where it is.
  await page
    .getByRole("button", { name: es.pages.formulas.editOf.replace("{name}", "parte") })
    .click();
  await page.getByRole("textbox", { name: es.pages.formulas.formula, exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" + [nada]");
  const cerca = es.formulaEditor.problemAt.split("{problem}")[0]?.replace("{text}", "[nada]") ?? "";
  await expect(page.getByText(cerca, { exact: false })).toBeVisible();
});

type Documento = { widgets: { data: { shape: { calculated?: unknown[] } } }[] };
const calculados = (documento: Documento | null) =>
  documento?.widgets[0]?.data.shape.calculated ?? [];
const nombres = (documento: Documento | null) =>
  calculados(documento).map((one) =>
    typeof one === "object" && one !== null && "name" in one ? one.name : one,
  );

test("en la pestaña «Fórmulas», aplicar cambia solo su campo, aunque el código cambie mientras tanto", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  // The current document is the last one the editor sends to check.
  let ultimo: Documento | null = null;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/validate")) {
      ultimo = (request.postDataJSON() as { document: Documento }).document;
    }
  });
  await page.goto(await crearPagina(page));
  await page.getByRole("button", { name: es.pages.side.formulas, exact: true }).click();
  // The list of the widget's fields, without the editor that is open.
  const campos = page.getByRole("region", { name: es.pages.side.label }).getByRole("list");
  const formula = page.getByRole("textbox", { name: es.pages.formulas.formula, exact: true });
  const aplicar = page.getByRole("button", { name: es.pages.formulas.apply });
  const cerrar = page.getByRole("button", { name: es.pages.formulas.close });
  const editar = (name: string) =>
    page.getByRole("button", { name: es.pages.formulas.editOf.replace("{name}", name) });
  const nueva = async (name: string, text: string) => {
    await page.getByRole("button", { name: es.pages.formulas.add }).click();
    await page.getByLabel(es.pages.formulas.name, { exact: true }).fill(name);
    await formula.click();
    await page.keyboard.type(text);
    await page.keyboard.press("Escape");
    await aplicar.click();
  };
  const sumar = async (text: string) => {
    await formula.click();
    await page.keyboard.press("End");
    await page.keyboard.type(text);
    await page.keyboard.press("Escape");
  };
  const codigo = async (documento: Documento) => {
    await page.getByRole("button", { name: es.pages.editor.viewDocument, exact: true }).click();
    await page.getByRole("textbox", { name: es.pages.editor.documentLabel, exact: true }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(JSON.stringify(documento, null, 2));
    await expect.poll(() => nombres(ultimo)).toEqual(nombres(documento));
  };
  /**
   * Waits for the editor to send to check a document different from `antes`: the one that what was
   * applied left.
   */
  const otroQue = async (antes: Documento) => {
    await expect.poll(() => JSON.stringify(ultimo)).not.toBe(JSON.stringify(antes));
  };

  await nueva("doble", "[monto] * 2");
  await cerrar.click();
  await nueva("triple", "[monto] * 3");
  await cerrar.click();
  await expect.poll(() => nombres(ultimo)).toEqual(["doble", "triple"]);
  const base = structuredClone(ultimo as unknown as Documento);

  // In the code, between the two, a half-written reason: the tab cannot read it.
  const aMedias = { name: "por_dia", op: "ratio", numerator: "monto" };
  const conAMedias = structuredClone(base);
  calculados(conAMedias).splice(1, 0, aMedias);
  await codigo(conAMedias);
  await editar("triple").click();
  await sumar(" + 1");
  await aplicar.click();
  await otroQue(conAMedias);
  await expect(campos.getByText("[monto] * 3 + 1", { exact: true })).toBeVisible();
  await expect.poll(() => nombres(ultimo)).toEqual(["doble", "por_dia", "triple"]);
  expect(calculados(ultimo)[1]).toEqual(aMedias);
  await expect(campos.getByText("[monto] * 2", { exact: true })).toBeVisible();

  // With «triple» open, in the code a field is added before: what was open is found again.
  const conOtro = structuredClone(ultimo as unknown as Documento);
  const primero = structuredClone(calculados(conOtro)[0]) as { name: string };
  primero.name = "cero";
  calculados(conOtro).unshift(primero);
  await codigo(conOtro);
  await sumar(" + 2");
  await aplicar.click();
  await otroQue(conOtro);
  await expect(campos.getByText("[monto] * 3 + 1 + 2", { exact: true })).toBeVisible();
  await expect.poll(() => nombres(ultimo)).toEqual(["cero", "doble", "por_dia", "triple"]);
  await expect(campos.getByText("[monto] * 2", { exact: true })).toHaveCount(2);

  // With «triple» open, in the code all are deleted: what was written no longer applies to any
  // field.
  const sinCampos = structuredClone(base);
  delete sinCampos.widgets[0]?.data.shape.calculated;
  await codigo(sinCampos);
  await expect(page.getByText(es.pages.formulas.lost)).toBeVisible();
  await expect(aplicar).toBeDisabled();
  // On going back to the previous document, the list shows only its two fields.
  await codigo(base);
  await expect(editar("doble")).toHaveCount(1);
  await expect(editar("triple")).toHaveCount(1);
  await expect(page.getByText(es.pages.formulas.lost)).toHaveCount(0);
  await cerrar.click();

  // What the server says about what was applied is seen as long as what is written is what was
  // applied.
  const servidor = page
    .getByRole("region", { name: "por_tienda", exact: true })
    .getByText(es.pages.problem.formula_wrong_type, { exact: false });
  await nueva("por_tienda", "[tienda] * 2");
  await expect(servidor).toBeVisible();
  await sumar(" + 1");
  await expect(servidor).toHaveCount(0);
  await aplicar.click();
  await expect(servidor).toBeVisible();
});

test("un nombre de una sola letra se escribe tecla por tecla sin que se corra lo que sigue", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await page.goto(await crearPagina(page, ["m", "monto"]));
  await page.getByRole("button", { name: es.pages.side.formulas, exact: true }).click();
  await page.getByRole("button", { name: es.pages.formulas.add }).click();
  await page.getByLabel(es.pages.formulas.name, { exact: true }).fill("parte");
  const formula = page.getByRole("textbox", { name: es.pages.formulas.formula, exact: true });
  // «[m]» is understood as soon as the «m» is typed, right after the bracket that closed on its
  // own: the underline disappears on that key.
  for (const texto of ["[m] / TOTAL([m])", "[monto] * 2 + [m]"]) {
    await formula.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(texto);
    await page.keyboard.press("Escape");
    await expect(formula).toHaveText(texto);
  }
});
