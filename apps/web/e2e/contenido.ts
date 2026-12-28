/**
 * Lo común del recorrido de contenido y estructura (tarea 18 de F2, ADR 0208), en escritorio y en
 * teléfono. Un lector abre una página con un texto que trae intentos de meter código, una sección
 * con un texto adentro y unas pestañas que anotan la abierta en una variable. Comprueba que el
 * texto se ve como letras y nada corre (ni un diálogo, ni una violación de la política de
 * contenido), que las pestañas se manejan con el teclado y que un enlace abre en la pestaña
 * anotada. Los datos salen de la fuente por la ruta de datos de verdad. Todo es inventado.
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

/** Lo que alguien con permiso de editar podría escribir para que corra en quien mira. */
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
        data: {
          dataset: "tiendas",
          params: {},
          shape: { measures: [{ name: "venta", agg: "sum", field: "venta" }] },
          slots: { values: ["venta"] },
        },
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
        options: { blocks: [{ kind: "paragraph", content: [texto(`Texto de ${area}`)] }] },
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
  await expect(lugar.getByRole("tabpanel")).toContainText(`Texto de ${area}`);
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
  // Lo que delataría código corriendo: un diálogo, una violación de la política, una marca.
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
  await beto.goto(rutaDe(PAGINA));

  // 1. El texto: el título, el valor de los datos con el formato del espacio y los ataques, como
  // letras. Adentro de la celda no hay ninguna etiqueta que pueda correr o cargar algo.
  const nota = celda(beto, TITULOS.texto);
  await expect(nota.getByRole("heading", { name: "Resumen del mes" })).toBeVisible();
  await expect(nota).toContainText("La venta suma 450 en total.");
  for (const ataque of ATAQUES) await expect(nota).toContainText(ataque);
  await expect(nota.locator("script, img, a, iframe, svg, style, [onerror], [onload]")).toHaveCount(
    0,
  );

  // 2. La sección dibuja su hijo en su área.
  await expect(celda(beto, TITULOS.seccion)).toContainText("Dentro de la sección");

  // 3. Las pestañas: abre la que dice la variable; las flechas, Inicio y Fin las cambian, y la
  // abierta queda en la dirección.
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
  // La flecha da la vuelta. Elegida a mano, la de la página también queda en la dirección.
  await beto.keyboard.press("ArrowRight");
  await expect.poll(() => new URL(beto.url()).searchParams.get("v.vista")).toBe("resumen");
  await abierta(beto, "Resumen", "resumen");
  // Con Tab se sale de la barra al panel abierto: una sola pestaña está en el orden del Tab.
  await beto.keyboard.press("Tab");
  await expect(vistas.getByRole("tabpanel")).toBeFocused();
  // Con el ratón (o el dedo) también.
  await pestana(beto, "Detalle").click();
  await abierta(beto, "Detalle", "detalle");
  const enlace = beto.url();

  // 4. Un enlace abre en la pestaña anotada, y el botón de atrás vuelve a la anterior.
  const otra = await contexto.newPage();
  await otra.goto(enlace);
  await abierta(otra, "Detalle", "detalle");
  await otra.close();
  await beto.goBack();
  await abierta(beto, "Resumen", "resumen");

  await sinDesbordeHorizontal(beto, "la página de contenido");
  // Las capturas para comparar con la base del rediseño (ADR 0198), si se pide la carpeta.
  await capturadorEn(beto, "contenido")(viewport.width < 768 ? "telefono" : "escritorio");
  expect(dialogos).toEqual([]);
  expect(await beto.evaluate(() => Reflect.get(window, "__corrio") ?? null)).toBeNull();
  expect(await beto.evaluate(() => Reflect.get(window, "__violaciones"))).toEqual([]);
  await contexto.close();
}
