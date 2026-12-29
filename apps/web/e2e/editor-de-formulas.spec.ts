/**
 * El editor de fórmulas (F3 tarea 27, ADR 0284), manejado con el teclado como lo hace una persona: una métrica
 * del modelo y un campo calculado de un widget. Sugiere, explica la función en que va el cursor, marca lo que no
 * sirve y lo escrito queda guardado. Escape con las sugerencias abiertas solo las cierra: no cierra la ventana
 * de la métrica con lo escrito. Todo es inventado.
 */

import type { Page } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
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
 * Una página con una tabla de ventas por tienda, con esas medidas (todas suman el monto) y sin campos
 * calculados. Devuelve dónde se edita.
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
  await dialogo
    .getByLabel(es.models.measures.how)
    .selectOption({ label: es.models.measures.formula });
  const sugerencias = page.locator(".cm-tooltip-autocomplete");
  await dialogo
    .getByRole("textbox", { name: es.models.measures.formulaLabel, exact: true })
    .click();

  // Entre corchetes sugiere las métricas y columnas del modelo y pone la elegida. Se elige con un clic:
  // el editor no acepta Enter en el primer instante de la lista, para no tomar una opción sin querer.
  await page.keyboard.type("[Ven");
  await sugerencias.getByText("Venta", { exact: true }).click();
  await page.keyboard.type(" * SU");
  await expect(sugerencias).toBeVisible();
  // Escape cierra las sugerencias y nada más: la ventana sigue con lo escrito.
  await page.keyboard.press("Escape");
  await expect(sugerencias).toHaveCount(0);
  await expect(dialogo).toBeVisible();
  await expect(dialogo.getByLabel(es.models.measures.label)).toHaveValue(METRICA);

  // Dentro de una función, su ayuda dice qué parte se está escribiendo.
  await page.keyboard.type("M(");
  await expect(dialogo.getByText(es.formulaEditor.fn.sum.use)).toBeVisible();
  await expect(dialogo.getByText(es.formulaEditor.now.replace("{part}", "número"))).toBeVisible();

  // Lo que no se entiende apaga el botón de guardar.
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

  // Otra vista: al volver a abrir el modelo, la métrica está con su fórmula.
  await page.goto(modelo);
  await page.getByRole("tab", { name: es.models.editor.tabMeasures, exact: true }).click();
  await expect(page.getByText(METRICA, { exact: true })).toBeVisible();
  await expect(page.getByText("[venta] * SUM([ventas].[monto])", { exact: true })).toBeVisible();

  // Un campo calculado de un widget, en la pestaña «Fórmulas» del editor de páginas.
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

  // Otra vista: al recargar, el widget tiene el campo con su fórmula.
  await page.goto(editor);
  await formulas.click();
  const herramientas = page.getByRole("region", { name: es.pages.side.label });
  await expect(herramientas.getByText("[monto] / TOTAL([monto])", { exact: true })).toBeVisible();
  // Un nombre que no existe se marca donde está.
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
  // El documento de ahora es el último que el editor manda a revisar.
  let ultimo: Documento | null = null;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/validate")) {
      ultimo = (request.postDataJSON() as { document: Documento }).document;
    }
  });
  await page.goto(await crearPagina(page));
  await page.getByRole("button", { name: es.pages.side.formulas, exact: true }).click();
  // La lista de los campos del widget, sin el editor que está abierto.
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
  /** Espera a que el editor mande a revisar un documento distinto de `antes`: el que dejó lo aplicado. */
  const otroQue = async (antes: Documento) => {
    await expect.poll(() => JSON.stringify(ultimo)).not.toBe(JSON.stringify(antes));
  };

  await nueva("doble", "[monto] * 2");
  await cerrar.click();
  await nueva("triple", "[monto] * 3");
  await cerrar.click();
  await expect.poll(() => nombres(ultimo)).toEqual(["doble", "triple"]);
  const base = structuredClone(ultimo as unknown as Documento);

  // En el código, entre las dos, una razón a medio escribir: la pestaña no la sabe leer.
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

  // Con «triple» abierto, en el código se agrega un campo antes: lo abierto se vuelve a encontrar.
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

  // Con «triple» abierto, en el código se borran todos: lo escrito ya no se aplica a ningún campo.
  const sinCampos = structuredClone(base);
  delete sinCampos.widgets[0]?.data.shape.calculated;
  await codigo(sinCampos);
  await expect(page.getByText(es.pages.formulas.lost)).toBeVisible();
  await expect(aplicar).toBeDisabled();
  // Al volver al documento de antes, la lista muestra solo sus dos campos.
  await codigo(base);
  await expect(editar("doble")).toHaveCount(1);
  await expect(editar("triple")).toHaveCount(1);
  await expect(page.getByText(es.pages.formulas.lost)).toHaveCount(0);
  await cerrar.click();

  // Lo que dice el servidor de lo aplicado se ve mientras lo escrito sea lo aplicado.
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
  // «[m]» se entiende apenas se escribe la «m», justo después del corchete que se cerró solo: el
  // subrayado desaparece en esa tecla.
  for (const texto of ["[m] / TOTAL([m])", "[monto] * 2 + [m]"]) {
    await formula.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(texto);
    await page.keyboard.press("Escape");
    await expect(formula).toHaveText(texto);
  }
});
