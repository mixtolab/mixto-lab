/**
 * What is common to the viewer variable walkthroughs (ADR 0178), on desktop and on a phone: a page
 * with variables, a test data source that writes in each widget the values its data uses, and the
 * path of two people with a same link. Everything is made up.
 */
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { expect, type Page } from "./fixtures";
import { ESPACIO } from "./helpers";
import { celda, entrarComoLector, prepararDataset, rutaDe } from "./visor";

const SLUG = "con-variables";
const VALOR = "x-mixto-prueba-valor";

/** Which variables each widget's data uses. The test source writes them in its cell. */
const USA: Readonly<Record<string, readonly string[]>> = {
  por_region: ["region"],
  por_minimo: ["minimo"],
  de_los_dos: ["region", "minimo"],
  fijo: [],
  detalle: [],
};
const TITULOS: Readonly<Record<string, string>> = {
  por_region: "Por región",
  por_minimo: "Por mínimo",
  de_los_dos: "Región y mínimo",
  fijo: "Sin filtros",
  detalle: "Detalle",
};

const FILTROS = {
  region: { field: "tienda", op: "eq", value: { kind: "variable", name: "region" } },
  minimo: { field: "venta", op: "gte", value: { kind: "variable", name: "minimo" } },
} as const;

function widget(id: string, fila: number) {
  const caja = { x: 0, y: fila * 3, w: 12, h: 3 };
  const filtros = (USA[id] ?? []).map((n) => FILTROS[n as keyof typeof FILTROS]);
  return {
    id,
    type: VALOR,
    typeVersion: 1,
    title: TITULOS[id],
    layout: { phone: caja, tablet: caja, desktop: caja },
    options: {},
    data: {
      dataset: "ventas",
      params: {},
      shape: { groupBy: ["tienda"], ...(filtros.length > 0 ? { filters: filtros } : {}) },
      slots: { values: ["tienda"] },
    },
    ...(id === "detalle"
      ? { visibleWhen: [{ kind: "variable_in", name: "modo", values: ["detalle"] }] }
      : {}),
  };
}

async function publicar(page: Page): Promise<{ pageId: string; versionId: string }> {
  const dataset = await prepararDataset(page);
  const creada = await page.request.post(`/api/w/${ESPACIO.direccion}/pages`, {
    data: {
      name: "Ventas con filtros",
      slug: SLUG,
      document: {
        schemaVersion: 1,
        title: "Ventas con filtros",
        datasets: { ventas: { id: dataset } },
        variables: {
          region: { type: "choice", label: "Región", default: "Norte", remember: true },
          minimo: { type: "number", label: "Mínimo", default: 0 },
          modo: { type: "choice", label: "Modo", default: "resumen" },
        },
        widgets: Object.keys(USA).map(widget),
      },
    },
  });
  const cuerpo = (await creada.json()) as {
    page: { id: string };
    version: { id: string };
    check: { problems: unknown[] };
  };
  expect(creada.status(), JSON.stringify(cuerpo)).toBe(201);
  expect(cuerpo.check.problems).toEqual([]);
  const publicada = await page.request.post(
    `/api/w/${ESPACIO.direccion}/pages/${cuerpo.page.id}/versions/${cuerpo.version.id}/publish`,
    { data: {} },
  );
  expect(publicada.status(), await publicada.text()).toBe(200);
  return { pageId: cuerpo.page.id, versionId: cuerpo.version.id };
}

interface Pedido {
  readonly widgets: readonly string[];
  readonly variables: Readonly<Record<string, unknown>>;
}

/**
 * The test implementation of the data source (the route belongs to task 8): each widget receives a
 * row with the values its data uses, and each request is left in `window.__pedidosDeDatos`.
 */
async function fuenteQueRepite(page: Page): Promise<void> {
  await page.addInitScript((usa: Record<string, readonly string[]>) => {
    const pedidos: unknown[] = [];
    Reflect.set(window, "__pedidosDeDatos", pedidos);
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/pages\/[0-9a-f-]+\/data$/.test(url)) return original(input, init);
      const pedido = JSON.parse(String(init?.body)) as {
        widgets: string[];
        variables: Record<string, unknown>;
      };
      pedidos.push(pedido);
      const lineas = pedido.widgets.map((id) => {
        const usados = (usa[id] ?? []).map((n) => String(pedido.variables[n])).join(" y ");
        const texto = `${id}: ${usados === "" ? "todo" : usados}`;
        const main = {
          columns: [{ name: "tienda", type: "text", role: "dimension" }],
          rows: [[texto]],
          slots: { values: ["tienda"] },
          restRow: null,
          rowsBeforeLimit: 1,
          truncated: false,
        };
        return `${JSON.stringify({ widget: id, status: "ok", data: { main, extra: {} } })}\n`;
      });
      return new Response(lineas.join(""), {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    };
  }, USA);
}

const pedidos = (page: Page): Promise<Pedido[]> =>
  page.evaluate(() => Reflect.get(window, "__pedidosDeDatos") as Pedido[]);

/** The widgets of each request from number `desde` on. */
async function pedidosDesde(page: Page, desde: number): Promise<(readonly string[])[]> {
  return (await pedidos(page)).slice(desde).map((p) => p.widgets);
}

const consulta = (page: Page) => new URL(page.url()).search;

/** What a widget's cell says, with it on screen (ADR 0172). */
async function dice(page: Page, id: string, texto: string): Promise<void> {
  const lugar = celda(page, TITULOS[id] ?? id);
  await lugar.scrollIntoViewIfNeeded();
  await expect(lugar.getByRole("cell", { name: texto, exact: true })).toBeVisible();
}

/** The whole view: which widgets there are, in order, and what each says. */
async function vista(page: Page): Promise<string[]> {
  const celdas = page.locator("[data-mx-cell]");
  const ids = await celdas.evaluateAll((all) => all.map((c) => c.getAttribute("data-mx-cell")));
  const textos: string[] = [];
  for (const id of ids) {
    const lugar = page.locator(`[data-mx-cell="${id}"]`);
    await lugar.scrollIntoViewIfNeeded();
    await expect(lugar.getByRole("cell")).toHaveCount(1);
    textos.push(`${id} → ${await lugar.getByRole("cell").textContent()}`);
  }
  return textos;
}

const avisos = (page: Page) => page.locator("[data-mx-variables]").getByRole("status");
const volver = (page: Page) =>
  page.getByRole("button", { name: es.viewer.variables.reset, exact: true });

/** The whole path. Ana builds the view and shares the address; Beto, a viewer, opens it. */
export async function recorrerVariables(ana: Page, nuevaSesion: () => Promise<Page>) {
  const { pageId, versionId } = await publicar(ana);
  const beto = await entrarComoLector(ana, nuevaSesion);
  await fuenteQueRepite(ana);
  await fuenteQueRepite(beto);
  const ruta = rutaDe(SLUG);

  // Ana writes only the region: the rest comes from the page, and the address is completed.
  await ana.goto(`${ruta}?v.region=Sur`);
  await expect.poll(() => consulta(ana)).toBe("?v.minimo=0&v.modo=resumen&v.region=Sur");
  await dice(ana, "por_region", "por_region: Sur");
  await dice(ana, "de_los_dos", "de_los_dos: Sur y 0");
  await expect(celda(ana, "Detalle")).toHaveCount(0);
  expect(await pedidosDesde(ana, 0)).toEqual([["por_region", "por_minimo", "de_los_dos", "fijo"]]);

  // Changing a variable on the page asks again only for the widgets that use it, without reloading.
  await ana.evaluate(() => Reflect.set(window, "__sinRecargar", true));
  await volver(ana).click();
  await expect.poll(() => consulta(ana)).toBe("?v.minimo=0&v.modo=resumen&v.region=Norte");
  await dice(ana, "por_region", "por_region: Norte");
  await dice(ana, "de_los_dos", "de_los_dos: Norte y 0");
  await dice(ana, "por_minimo", "por_minimo: 0");
  expect(await pedidosDesde(ana, 1)).toEqual([["por_region", "de_los_dos"]]);
  await expect(volver(ana)).toHaveCount(0);

  // The back button returns to the previous value, also to the entry the viewer completed.
  await ana.goBack();
  await expect.poll(() => consulta(ana)).toBe("?v.minimo=0&v.modo=resumen&v.region=Sur");
  await dice(ana, "por_region", "por_region: Sur");
  await dice(ana, "de_los_dos", "de_los_dos: Sur y 0");
  expect(await pedidosDesde(ana, 2)).toEqual([["por_region", "de_los_dos"]]);
  await ana.goForward();
  await dice(ana, "por_region", "por_region: Norte");
  expect(await pedidosDesde(ana, 3)).toEqual([["por_region", "de_los_dos"]]);
  expect(await ana.evaluate(() => Reflect.get(window, "__sinRecargar"))).toBe(true);

  // A filtered view, with a widget that is only seen in it.
  await ana.goto(`${ruta}?v.region=Sur&v.minimo=15&v.modo=detalle`);
  await dice(ana, "detalle", "detalle: todo");
  const deAna = await vista(ana);
  expect(deAna).toEqual([
    "por_region → por_region: Sur",
    "por_minimo → por_minimo: 15",
    "de_los_dos → de_los_dos: Sur y 15",
    "fijo → fijo: todo",
    "detalle → detalle: todo",
  ]);
  const enlace = ana.url();
  const [pedidoDeAna] = await pedidos(ana);
  await sinDesbordeHorizontal(ana, "la vista filtrada de Ana");

  // Beto has a remembered region. There are no controls yet that choose it (task 17): it is saved
  // through the same route the page uses.
  const recordada = await beto.request.patch(`/api/w/${ESPACIO.direccion}/pages/${pageId}/state`, {
    data: { versionId, changes: { region: "Este" }, forget: [] },
  });
  expect(recordada.status(), await recordada.text()).toBe(204);
  const conLaSuya = "?v.minimo=0&v.modo=resumen&v.region=Este";
  const deFabrica = "?v.minimo=0&v.modo=resumen&v.region=Norte";
  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe(conLaSuya);
  await dice(beto, "por_region", "por_region: Este");
  // The preference belongs to the person: Ana, without an address, keeps seeing the page value.
  await ana.goto(ruta);
  await expect.poll(() => consulta(ana)).toBe(deFabrica);

  // Beto opens the same link and sees exactly the same as Ana, despite theirs.
  await beto.goto(enlace);
  expect(await vista(beto)).toEqual(deAna);
  expect(beto.url()).toBe(enlace);
  const [deBeto] = await pedidos(beto);
  expect(deBeto?.variables).toEqual({ region: "Sur", minimo: 15, modo: "detalle" });
  expect(deBeto?.variables).toEqual(pedidoDeAna?.variables);
  await sinDesbordeHorizontal(beto, "el enlace abierto por Beto");

  // Opening another person's link does not change what Beto had remembered.
  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe(conLaSuya);
  await beto.goto(enlace);
  expect(await vista(beto)).toEqual(deAna);

  // Going back to the page values hides the detail, and stops remembering what was chosen.
  const olvido = beto.waitForResponse(
    (r) => r.url().endsWith(`/pages/${pageId}/state`) && r.request().method() === "PATCH",
  );
  await volver(beto).click();
  expect((await olvido).status()).toBe(204);
  await expect(celda(beto, "Detalle")).toHaveCount(0);
  await dice(beto, "por_minimo", "por_minimo: 0");
  expect(await pedidosDesde(beto, 1)).toEqual([["por_region", "por_minimo", "de_los_dos"]]);
  await beto.goBack();
  // «Atrás» does not load another page: the app changes the view when it finds out. Each cell of
  // Ana's view is waited for before reading it whole.
  for (const linea of deAna) {
    const [id = "", texto = ""] = linea.split(" → ");
    await dice(beto, id, texto);
  }
  expect(await vista(beto)).toEqual(deAna);
  expect(await pedidosDesde(beto, 2)).toEqual([["por_region", "por_minimo", "de_los_dos"]]);

  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe(deFabrica);

  // Values that do not work and filters the page does not have: it opens with the page ones and
  // says so.
  await beto.goto(`${ruta}?v.region=&v.minimo=mucho&v.modo=detalle&v.secreto=oculto-123`);
  await expect(avisos(beto)).toContainText(
    es.viewer.variables.rejected.replace("{names}", "Mínimo, Región"),
  );
  await expect(avisos(beto)).toContainText(es.viewer.variables.unknown);
  await expect(beto.locator("main")).not.toContainText("mucho");
  await expect(beto.locator("main")).not.toContainText("oculto-123");
  await expect.poll(() => consulta(beto)).toBe("?v.minimo=0&v.modo=detalle&v.region=Norte");
  await dice(beto, "de_los_dos", "de_los_dos: Norte y 0");
  await dice(beto, "detalle", "detalle: todo");
  // Completing the address does not take the notice away: the person still has to read it.
  await expect(avisos(beto)).toContainText(es.viewer.variables.unknown);
  expect((await pedidos(beto))[0]?.variables).toEqual({
    region: "Norte",
    minimo: 0,
    modo: "detalle",
  });
  await sinDesbordeHorizontal(beto, "los avisos de la dirección");
}
