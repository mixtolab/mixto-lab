/**
 * Lo común de los recorridos de las variables del visor (ADR 0178), en escritorio y en teléfono:
 * una página con variables, una fuente de datos de prueba que escribe en cada widget los valores
 * que sus datos usan, y el camino de dos personas con un mismo enlace. Todo es inventado.
 */
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { expect, type Page } from "./fixtures";
import { ESPACIO } from "./helpers";
import { celda, entrarComoLector, prepararDataset, rutaDe } from "./visor";

const SLUG = "con-variables";
const VALOR = "x-mixto-prueba-valor";

/** Qué variables usan los datos de cada widget. La fuente de prueba las escribe en su celda. */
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
 * La implementación de prueba de la fuente de datos (la ruta es de la tarea 8): cada widget recibe
 * una fila con los valores que sus datos usan, y cada petición queda en `window.__pedidosDeDatos`.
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

/** Los widgets de cada petición desde la número `desde`. */
async function pedidosDesde(page: Page, desde: number): Promise<(readonly string[])[]> {
  return (await pedidos(page)).slice(desde).map((p) => p.widgets);
}

const consulta = (page: Page) => new URL(page.url()).search;

/** Lo que dice la celda de un widget, con ella en pantalla (ADR 0172). */
async function dice(page: Page, id: string, texto: string): Promise<void> {
  const lugar = celda(page, TITULOS[id] ?? id);
  await lugar.scrollIntoViewIfNeeded();
  await expect(lugar.getByRole("cell", { name: texto, exact: true })).toBeVisible();
}

/** La vista entera: qué widgets hay, en orden, y qué dice cada uno. */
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

/** El camino entero. Ana arma la vista y comparte la dirección; Beto, lector, la abre. */
export async function recorrerVariables(ana: Page, nuevaSesion: () => Promise<Page>) {
  const { pageId, versionId } = await publicar(ana);
  const beto = await entrarComoLector(ana, nuevaSesion);
  await fuenteQueRepite(ana);
  await fuenteQueRepite(beto);
  const ruta = rutaDe(SLUG);

  // Ana escribe solo la región: lo demás sale de la página, y la dirección se completa.
  await ana.goto(`${ruta}?v.region=Sur`);
  await expect.poll(() => consulta(ana)).toBe("?v.minimo=0&v.modo=resumen&v.region=Sur");
  await dice(ana, "por_region", "por_region: Sur");
  await dice(ana, "de_los_dos", "de_los_dos: Sur y 0");
  await expect(celda(ana, "Detalle")).toHaveCount(0);
  expect(await pedidosDesde(ana, 0)).toEqual([["por_region", "por_minimo", "de_los_dos", "fijo"]]);

  // Cambiar una variable en la página vuelve a pedir solo los widgets que la usan, sin recargar.
  await ana.evaluate(() => Reflect.set(window, "__sinRecargar", true));
  await volver(ana).click();
  await expect.poll(() => consulta(ana)).toBe("?v.minimo=0&v.modo=resumen&v.region=Norte");
  await dice(ana, "por_region", "por_region: Norte");
  await dice(ana, "de_los_dos", "de_los_dos: Norte y 0");
  await dice(ana, "por_minimo", "por_minimo: 0");
  expect(await pedidosDesde(ana, 1)).toEqual([["por_region", "de_los_dos"]]);
  await expect(volver(ana)).toHaveCount(0);

  // El botón de atrás vuelve al valor anterior, también a la entrada que el visor completó.
  await ana.goBack();
  await expect.poll(() => consulta(ana)).toBe("?v.minimo=0&v.modo=resumen&v.region=Sur");
  await dice(ana, "por_region", "por_region: Sur");
  await dice(ana, "de_los_dos", "de_los_dos: Sur y 0");
  expect(await pedidosDesde(ana, 2)).toEqual([["por_region", "de_los_dos"]]);
  await ana.goForward();
  await dice(ana, "por_region", "por_region: Norte");
  expect(await pedidosDesde(ana, 3)).toEqual([["por_region", "de_los_dos"]]);
  expect(await ana.evaluate(() => Reflect.get(window, "__sinRecargar"))).toBe(true);

  // Una vista filtrada, con un widget que solo se ve en ella.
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

  // Beto tiene una región recordada. Todavía no hay controles que la elijan (tarea 17): se guarda
  // por la misma ruta que usa la página.
  const recordada = await beto.request.patch(`/api/w/${ESPACIO.direccion}/pages/${pageId}/state`, {
    data: { versionId, changes: { region: "Este" }, forget: [] },
  });
  expect(recordada.status(), await recordada.text()).toBe(204);
  const conLaSuya = "?v.minimo=0&v.modo=resumen&v.region=Este";
  const deFabrica = "?v.minimo=0&v.modo=resumen&v.region=Norte";
  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe(conLaSuya);
  await dice(beto, "por_region", "por_region: Este");
  // La preferencia es de la persona: Ana, sin dirección, sigue viendo el valor de la página.
  await ana.goto(ruta);
  await expect.poll(() => consulta(ana)).toBe(deFabrica);

  // Beto abre el mismo enlace y ve exactamente lo mismo que Ana, a pesar de la suya.
  await beto.goto(enlace);
  expect(await vista(beto)).toEqual(deAna);
  expect(beto.url()).toBe(enlace);
  const [deBeto] = await pedidos(beto);
  expect(deBeto?.variables).toEqual({ region: "Sur", minimo: 15, modo: "detalle" });
  expect(deBeto?.variables).toEqual(pedidoDeAna?.variables);
  await sinDesbordeHorizontal(beto, "el enlace abierto por Beto");

  // Abrir el enlace de otra persona no cambia lo que Beto tenía recordado.
  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe(conLaSuya);
  await beto.goto(enlace);
  expect(await vista(beto)).toEqual(deAna);

  // Volver a los valores de la página oculta el detalle, y deja de recordar lo elegido.
  const olvido = beto.waitForResponse(
    (r) => r.url().endsWith(`/pages/${pageId}/state`) && r.request().method() === "PATCH",
  );
  await volver(beto).click();
  expect((await olvido).status()).toBe(204);
  await expect(celda(beto, "Detalle")).toHaveCount(0);
  await dice(beto, "por_minimo", "por_minimo: 0");
  expect(await pedidosDesde(beto, 1)).toEqual([["por_region", "por_minimo", "de_los_dos"]]);
  await beto.goBack();
  // «Atrás» no carga otra página: la app cambia la vista cuando se entera. Se espera cada celda de
  // la vista de Ana antes de leerla entera.
  for (const linea of deAna) {
    const [id = "", texto = ""] = linea.split(" → ");
    await dice(beto, id, texto);
  }
  expect(await vista(beto)).toEqual(deAna);
  expect(await pedidosDesde(beto, 2)).toEqual([["por_region", "por_minimo", "de_los_dos"]]);

  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe(deFabrica);

  // Valores que no sirven y filtros que la página no tiene: abre con los de la página y lo dice.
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
  // Completar la dirección no se lleva el aviso: la persona todavía tiene que leerlo.
  await expect(avisos(beto)).toContainText(es.viewer.variables.unknown);
  expect((await pedidos(beto))[0]?.variables).toEqual({
    region: "Norte",
    minimo: 0,
    modo: "detalle",
  });
  await sinDesbordeHorizontal(beto, "los avisos de la dirección");
}
