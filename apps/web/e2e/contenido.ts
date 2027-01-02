/**
 * What is common to the content and structure walkthrough (task 18 of F2, ADR 0208), on desktop and
 * on a phone. A viewer opens a page with a text that brings attempts to slip in code, a section
 * with a text inside and some tabs that note the open one in a variable. It checks that the text is
 * seen as letters and nothing runs (neither a dialog nor a violation of the content policy), that
 * the tabs are handled with the keyboard, that the data of each one is asked for when it is opened,
 * and that a link opens on the noted tab. The data comes from the source through the real data route.
 * Everything is made up.
 */
import { plainColumn } from "@mixto/core";
import type { Browser } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { celda, entrarComoLector, rutaDe } from "./visor";
import { capturadorEn } from "./visor-celda";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "contenido_prueba", clave: "clave-inventada-de-contenido-1" };
const PAGINA = "contenido-y-estructura";

const TITULOS = { texto: "Nota", seccion: "Tiendas", pestanas: "Vistas" } as const;

/** What someone with permission to edit could write so it runs on whoever looks. */
export const ATAQUES = [
  "<script>window.__corrio = 1</script>",
  '<img src="x" onerror="window.__corrio = 2">',
  '<a href="javascript:window.__corrio = 3">abrir</a>',
  "[abrir](javascript:window.__corrio=4)",
  '<svg onload="window.__corrio = 5"></svg>',
] as const;

const texto = (text: string, more: Record<string, unknown> = {}) => ({
  kind: "text",
  text,
  ...more,
});

async function publicarDataset(page: Page): Promise<string> {
  await crearFuente(FUENTE, {
    tiendas: "select * from (values ('Centro', 120), ('Bahía', 330)) as v(tienda, venta)",
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Tiendas inventadas");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Tiendas inventadas" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select tienda, venta from tiendas",
      definition: {
        parameters: [],
        columns: [plainColumn("tienda", "text"), plainColumn("venta", "integer")],
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(borrador.status(), await borrador.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
  return id;
}

type Caja = { x: number; y: number; w: number; h: number };
const lugar = (
  escritorio: Caja,
  filaTelefono: number,
  parent?: { widget: string; area: string },
) => ({
  ...(parent ? { parent } : {}),
  phone: { x: 0, y: filaTelefono, w: 12, h: escritorio.h },
  tablet: escritorio,
  desktop: escritorio,
});

/** The same figure for each text that says one. */
const VENTA = {
  dataset: "tiendas",
  params: {},
  shape: { measures: [{ name: "venta", agg: "sum", field: "venta" }] },
  slots: { values: ["venta"] },
};

async function publicarPagina(page: Page, dataset: string): Promise<void> {
  const documento = {
    schemaVersion: 1,
    title: "Contenido y estructura",
    datasets: { tiendas: { id: dataset } },
    variables: { vista: { type: "text", label: "Vista", default: "resumen" } },
    widgets: [
      {
        id: "nota",
        type: "text",
        typeVersion: 1,
        title: TITULOS.texto,
        layout: lugar({ x: 0, y: 0, w: 12, h: 2 }, 0),
        options: {
          blocks: [
            { kind: "heading", content: [texto("Resumen del mes")] },
            {
              kind: "paragraph",
              content: [
                texto("La venta suma "),
                { kind: "value", field: { kind: "field", field: "venta" } },
                texto(" en total.", { italic: true }),
              ],
            },
            { kind: "list", items: ATAQUES.map((ataque) => [texto(ataque, { bold: true })]) },
          ],
        },
        data: VENTA,
      },
      {
        id: "seccion",
        type: "section",
        typeVersion: 1,
        title: TITULOS.seccion,
        layout: lugar({ x: 0, y: 2, w: 12, h: 2 }, 2),
        options: {},
      },
      {
        id: "en_seccion",
        type: "text",
        typeVersion: 1,
        layout: lugar({ x: 0, y: 0, w: 12, h: 1 }, 0, { widget: "seccion", area: "body" }),
        options: { blocks: [{ kind: "paragraph", content: [texto("Dentro de la sección")] }] },
      },
      {
        id: "pestanas",
        type: "tabs",
        typeVersion: 1,
        title: TITULOS.pestanas,
        layout: lugar({ x: 0, y: 4, w: 12, h: 2 }, 4),
        options: {
          tabs: [
            { id: "resumen", label: "Resumen" },
            { id: "detalle", label: "Detalle" },
            { id: "notas", label: "Notas" },
          ],
          sticky: true,
        },
        interactions: [{ on: "change", action: "set_variable", variable: "vista" }],
      },
      ...(["resumen", "detalle", "notas"] as const).map((area) => ({
        id: `en_${area}`,
        type: "text",
        typeVersion: 1,
        layout: lugar({ x: 0, y: 0, w: 12, h: 1 }, 0, { widget: "pestanas", area }),
        options: {
          blocks: [
            {
              kind: "paragraph",
              content: [
                texto(`Texto de ${area}: `),
                { kind: "value", field: { kind: "field", field: "venta" } },
              ],
            },
          ],
        },
        data: VENTA,
      })),
    ],
  };
  const creada = await page.request.post(`${API}/pages`, {
    data: { name: PAGINA, slug: PAGINA, document: documento },
  });
  const cuerpo = (await creada.json()) as {
    page: { id: string };
    version: { id: string };
    check: { problems: unknown[] };
  };
  expect(creada.status(), JSON.stringify(cuerpo)).toBe(201);
  expect(cuerpo.check.problems).toEqual([]);
  const publicada = await page.request.post(
    `${API}/pages/${cuerpo.page.id}/versions/${cuerpo.version.id}/publish`,
    { data: {} },
  );
  expect(publicada.status(), await publicada.text()).toBe(200);
}

const pestana = (page: Page, nombre: string) =>
  celda(page, TITULOS.pestanas).getByRole("tab", { name: nombre, exact: true });

async function abierta(page: Page, nombre: string, area: string) {
  await expect(pestana(page, nombre)).toHaveAttribute("aria-selected", "true");
  const lugar = celda(page, TITULOS.pestanas);
  await expect(lugar.getByRole("tabpanel")).toHaveCount(1);
  await expect(lugar.getByRole("tabpanel")).toContainText(`Texto de ${area}: 450`);
}

export async function recorrerContenido(
  page: Page,
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<void> {
  await completarPrimerArranque(page);
  await publicarPagina(page, await publicarDataset(page));

  const contexto = await browser.newContext({ locale: "es-ES", viewport });
  const beto = await entrarComoLector(page, () => contexto.newPage());
  // What would give away code running: a dialog, a violation of the policy, a mark.
  const dialogos: string[] = [];
  beto.on("dialog", async (dialogo) => {
    dialogos.push(dialogo.message());
    await dialogo.dismiss();
  });
  await beto.addInitScript(() => {
    const marcas: string[] = [];
    Object.defineProperty(window, "__violaciones", { value: marcas });
    document.addEventListener("securitypolicyviolation", (e) => {
      marcas.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  // Which widgets each request asks the data of.
  const pedidos: string[][] = [];
  beto.on("request", (pedido) => {
    if (pedido.method() === "POST" && pedido.url().endsWith("/data")) {
      pedidos.push((pedido.postDataJSON() as { widgets: string[] }).widgets);
    }
  });
  await beto.goto(rutaDe(PAGINA));

  // 1. The text: the title, the data value with the workspace format and the attacks, as letters.
  //    Inside the cell there is no tag that can run or load anything.
  const nota = celda(beto, TITULOS.texto);
  await expect(nota.getByRole("heading", { name: "Resumen del mes" })).toBeVisible();
  await expect(nota).toContainText("La venta suma 450 en total.");
  for (const ataque of ATAQUES) await expect(nota).toContainText(ataque);
  await expect(nota.locator("script, img, a, iframe, svg, style, [onerror], [onload]")).toHaveCount(
    0,
  );

  // 2. The section draws its child in its area.
  await expect(celda(beto, TITULOS.seccion)).toContainText("Dentro de la sección");

  // 3. The tabs: the one the variable says opens; the arrows, Home and End change them, and the
  //    open one stays in the address.
  const vistas = celda(beto, TITULOS.pestanas);
  await vistas.scrollIntoViewIfNeeded();
  await expect(vistas.getByRole("tablist", { name: es.widgets.tabs.label })).toBeVisible();
  await abierta(beto, "Resumen", "resumen");
  await pestana(beto, "Resumen").focus();
  await beto.keyboard.press("ArrowRight");
  await expect(pestana(beto, "Detalle")).toBeFocused();
  await expect.poll(() => new URL(beto.url()).searchParams.get("v.vista")).toBe("detalle");
  await abierta(beto, "Detalle", "detalle");
  await beto.keyboard.press("End");
  await expect.poll(() => new URL(beto.url()).searchParams.get("v.vista")).toBe("notas");
  await abierta(beto, "Notas", "notas");
  // The arrow wraps around. Chosen by hand, the page's one also stays in the address.
  await beto.keyboard.press("ArrowRight");
  await expect.poll(() => new URL(beto.url()).searchParams.get("v.vista")).toBe("resumen");
  await abierta(beto, "Resumen", "resumen");
  // With Tab one goes out of the bar to the open panel: only one tab is in the Tab order.
  await beto.keyboard.press("Tab");
  await expect(vistas.getByRole("tabpanel")).toBeFocused();
  // With the mouse (or the finger) too.
  await pestana(beto, "Detalle").click();
  await abierta(beto, "Detalle", "detalle");
  const enlace = beto.url();
  // What is in a tab is asked for when it is opened, and only once (ADR 0459).
  expect(pedidos.flat().toSorted()).toEqual(["en_detalle", "en_notas", "en_resumen", "nota"]);
  expect(pedidos.slice(-2)).toEqual([["en_detalle"], ["en_notas"]]);

  // 4. A link opens on the noted tab, and the back button returns to the previous one.
  const otra = await contexto.newPage();
  await otra.goto(enlace);
  await abierta(otra, "Detalle", "detalle");
  await otra.close();
  await beto.goBack();
  await abierta(beto, "Resumen", "resumen");

  await sinDesbordeHorizontal(beto, "la página de contenido");
  // The captures to compare with the base of the redesign (ADR 0198), if the folder is asked for.
  await capturadorEn(beto, "contenido")(viewport.width < 768 ? "telefono" : "escritorio");
  expect(dialogos).toEqual([]);
  expect(await beto.evaluate(() => Reflect.get(window, "__corrio") ?? null)).toBeNull();
  expect(await beto.evaluate(() => Reflect.get(window, "__violaciones"))).toEqual([]);
  await contexto.close();
}
