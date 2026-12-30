/**
 * The reference page (#27): twelve widgets over the reference data, with a filter that moves them.
 * The walk checks that it shows the same numbers as the source, and `measure-page.ts` says how long
 * it takes to open and to filter. Both use this one, so what is measured is what is checked.
 *
 * Sales are three years of lines, 89,120: close to the rows per query of the small size
 * (`docs/size-targets.md`). Visits and budget come from two other datasets, as in a real page.
 */
import { type DatasetColumnType, plainColumn } from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import { type Config, loadIntoPostgres, type Manifest, SIZES } from "@mixto/reference-data";
import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";
import { cambiarFuente, conectarFuente, crearFuente, type Fuente } from "./fuente";
import { ESPACIO } from "./helpers";

const API = `/api/w/${ESPACIO.direccion}`;

export const REFERENCE_PAGE = "pagina-de-referencia";
/** The filter of the page, and the column all three datasets have. */
export const FILTER = "cadena";

/** Three years of the small size, always the same: what the generator announces is the whole page. */
const CONFIG: Config = {
  seed: "referencia",
  from: "2023-11-01",
  cutoff: "2026-11-01T18:30:00Z",
  clock: { offsetMinutes: 60 },
  currencyDecimals: 2,
  size: SIZES.chico,
};
interface DatasetSource {
  readonly name: string;
  readonly columns: Readonly<Record<string, DatasetColumnType>>;
  /** `data` is the schema of the reference data. */
  readonly query: (data: string) => string;
}

/** The chain a store had that day: some change of chain halfway. */
const CHAIN = (data: string, store: string, day: string) =>
  `left join ${data}.tiendas_cadena h on h.tienda_id = ${store} and ${day} >= h.desde ` +
  `and (h.hasta is null or ${day} <= h.hasta) left join ${data}.cadenas c on c.cadena_id = h.cadena_id`;

/**
 * The same name written in several ways («TDA. GALERIA NANDU» and «Galería Ñandú»): without case,
 * accents or extra spaces, five letters are enough to tell apart those of the small size.
 */
const FOLDED = (name: string) =>
  `regexp_replace(translate(lower(btrim(${name})), 'áéíóúñü', 'aeiounu'), '^tda[.] *| +', '', 'g')`;
const sameStart = (a: string, b: string) => `left(${FOLDED(a)}, 5) = left(${FOLDED(b)}, 5)`;
const sameEnd = (a: string, b: string) => `right(${FOLDED(a)}, 5) = right(${FOLDED(b)}, 5)`;

export const DATASETS = {
  ventas: {
    name: "Ventas por línea",
    columns: {
      fecha: "date",
      mes: "date",
      dia: "integer",
      tienda: "text",
      cadena: "text",
      canal: "text",
      categoria: "text",
      marca: "text",
      producto: "text",
      unidades: "integer",
      venta: "decimal",
    },
    query: (data) =>
      `select l.fecha_negocio as fecha, date_trunc('month', l.fecha_negocio)::date as mes, ` +
      `extract(isodow from l.fecha_negocio)::integer as dia, coalesce(t.nombre, 'Sin tienda') as tienda, ` +
      `coalesce(c.nombre, 'Sin tienda') as cadena, k.nombre as canal, ` +
      `coalesce(s.categoria, 'Sin categoría') as categoria, m.nombre as marca, p.nombre as producto, ` +
      `l.unidades, l.importe_neto as venta from ${data}.venta_lineas l ` +
      `join ${data}.canales k on k.canal_id = l.canal_id join ${data}.marcas m on m.marca_id = l.marca_id ` +
      `join ${data}.productos p on p.producto_id = l.producto_id ` +
      `left join ${data}.subcategorias s on s.subcategoria_id = p.subcategoria_id ` +
      `left join ${data}.tiendas t on t.tienda_id = l.tienda_id ` +
      `${CHAIN(data, "l.tienda_id", "l.fecha_negocio")}`,
  },
  visitas: {
    name: "Visitas por día",
    columns: { mes: "date", tienda: "text", cadena: "text", visitas: "integer" },
    // The traffic brings repeated loads on purpose: the last one of each hour counts.
    query: (data) =>
      `select date_trunc('month', v.fecha)::date as mes, t.nombre as tienda, c.nombre as cadena, ` +
      `sum(v.visitas)::integer as visitas from (select distinct on (tienda, fecha, hora) * ` +
      `from ${data}.trafico order by tienda, fecha, hora, cargado_en desc) v ` +
      `join ${data}.tiendas t on ${sameStart("t.nombre", "v.tienda")} ` +
      `${CHAIN(data, "t.tienda_id", "v.fecha")} group by v.fecha, t.nombre, c.nombre`,
  },
  presupuesto: {
    name: "Presupuesto por mes",
    columns: { mes: "date", cadena: "text", marca: "text", presupuesto: "decimal" },
    // Its chains and brands are written in another way than in the sales.
    query: (data) =>
      `select b.mes, c.nombre as cadena, m.nombre as marca, b.importe as presupuesto ` +
      `from ${data}.presupuestos b join ${data}.cadenas c on ${sameEnd("c.nombre", "b.cadena")} ` +
      `join ${data}.marcas m on ${sameStart("m.nombre", "b.marca")}`,
  },
} as const satisfies Record<string, DatasetSource>;
export type ReferenceDataset = keyof typeof DATASETS;
/** The table with the rows of a dataset as Postgres gives them, for whoever checks the figures. */
const rowsOf = (dataset: string) => `filas_de_${dataset}`;

const sum = (field: string) => ({ name: field, agg: "sum", field });
const by = (field: string, direction: "asc" | "desc" = "asc") => ({ field, direction });
const byChain = { field: FILTER, op: "eq", value: { kind: "variable", name: FILTER } };

type Box = readonly [x: number, y: number, w: number, h: number];

interface Shape {
  readonly filters?: readonly object[];
  readonly groupBy?: readonly string[];
  readonly measures?: readonly { readonly name: string }[];
  readonly sort?: readonly object[];
  readonly limit?: { readonly count: number; readonly rest: true };
}
interface ExtraData {
  readonly shape: Shape;
  readonly slots: object;
}

/** A widget with the filter of the page. */
function widget(
  id: string,
  type: string,
  typeVersion: number,
  title: string,
  [x, y, w, h]: Box,
  dataset: ReferenceDataset,
  shape: Shape,
  slots: object,
  rest: {
    readonly options?: object;
    readonly extra?: Readonly<Record<string, ExtraData>>;
    readonly interactions?: object;
  } = {},
) {
  const { options = {}, extra, interactions } = rest;
  const place = { x, y, w, h };
  return {
    id,
    type,
    typeVersion,
    title,
    layout: { phone: { x: 0, y: y * 4 + x, w: 12, h }, tablet: place, desktop: place },
    options,
    data: { dataset, params: {}, shape, slots, ...(extra ? { extra } : {}) },
    ...(interactions ? { interactions } : {}),
  };
}
const filtered = (shape: Shape): Shape => ({ filters: [byChain], ...shape });

export const REFERENCE_WIDGETS = [
  widget(
    FILTER,
    "control-select",
    2,
    "Cadena",
    [0, 0, 3, 2],
    "presupuesto",
    { groupBy: ["cadena"], sort: [by("cadena")] },
    { value: ["cadena"] },
    { interactions: [{ on: "change", action: "set_variable", variable: FILTER }] },
  ),
  widget(
    "resumen",
    "kpi-row",
    2,
    "Resumen",
    [3, 0, 9, 2],
    "ventas",
    filtered({ measures: [sum("venta"), sum("unidades")] }),
    { values: ["venta", "unidades"] },
    { options: { showChange: false } },
  ),
  widget(
    "meses",
    "line-chart",
    3,
    "Ventas por mes",
    [0, 2, 8, 4],
    "ventas",
    filtered({ groupBy: ["mes"], measures: [sum("venta")], sort: [by("mes")] }),
    { axis: ["mes"], values: ["venta"] },
  ),
  widget(
    "canales",
    "donut",
    1,
    "Ventas por canal",
    [8, 2, 4, 4],
    "ventas",
    filtered({ groupBy: ["canal"], measures: [sum("venta")], sort: [by("venta", "desc")] }),
    { category: ["canal"], value: ["venta"] },
  ),
  widget(
    "tiendas",
    "table",
    6,
    "Ventas por tienda",
    [0, 6, 6, 5],
    "ventas",
    filtered({
      groupBy: ["tienda"],
      measures: [sum("venta"), sum("unidades")],
      sort: [by("venta", "desc")],
    }),
    { columns: ["tienda", "venta", "unidades"] },
  ),
  widget(
    "productos",
    "ranking-list",
    3,
    "Los productos que más venden",
    [6, 6, 6, 5],
    "ventas",
    filtered({
      groupBy: ["producto"],
      measures: [sum("venta")],
      sort: [by("venta", "desc")],
      limit: { count: 10, rest: true },
    }),
    { label: ["producto"], value: ["venta"] },
  ),
  widget(
    "categorias",
    "bar-chart",
    2,
    "Ventas por categoría",
    [0, 11, 6, 4],
    "ventas",
    filtered({ groupBy: ["categoria"], measures: [sum("venta")], sort: [by("venta", "desc")] }),
    { axis: ["categoria"], values: ["venta"] },
  ),
  widget(
    "reparto",
    "percent-bars",
    1,
    "Canal en cada categoría",
    [6, 11, 6, 4],
    "ventas",
    filtered({
      groupBy: ["categoria", "canal"],
      measures: [sum("unidades")],
      sort: [by("categoria"), by("canal")],
    }),
    { category: ["categoria"], series: ["canal"], values: ["unidades"] },
  ),
  widget(
    "dias",
    "heatmap",
    1,
    "Día de la semana en cada tienda",
    [0, 15, 6, 5],
    "ventas",
    filtered({
      groupBy: ["dia", "tienda"],
      measures: [sum("venta")],
      sort: [by("dia"), by("tienda")],
    }),
    { x: ["dia"], y: ["tienda"], value: ["venta"] },
  ),
  widget(
    "marcas",
    "combo-chart",
    1,
    "Venta y unidades por marca",
    [6, 15, 6, 5],
    "ventas",
    filtered({
      groupBy: ["marca"],
      measures: [sum("venta"), sum("unidades")],
      sort: [by("marca")],
    }),
    { axis: ["marca"], bars: ["venta"], lines: ["unidades"] },
  ),
  widget(
    "visitas",
    "kpi-card",
    3,
    "Visitas",
    [0, 20, 4, 3],
    "visitas",
    filtered({ measures: [sum("visitas")] }),
    { value: ["visitas"] },
    {
      options: { showChange: false },
      extra: {
        trend: {
          shape: filtered({ groupBy: ["mes"], measures: [sum("visitas")], sort: [by("mes")] }),
          slots: { axis: ["mes"], values: ["visitas"] },
        },
      },
    },
  ),
  widget(
    "presupuesto",
    "bar-chart",
    2,
    "Presupuesto por marca",
    [4, 20, 8, 3],
    "presupuesto",
    filtered({ groupBy: ["marca"], measures: [sum("presupuesto")], sort: [by("marca")] }),
    { axis: ["marca"], values: ["presupuesto"] },
  ),
];

export interface ReferencePage {
  readonly pageId: string;
  readonly manifest: Manifest;
  readonly datasets: Readonly<Record<ReferenceDataset, string>>;
  /** The schema with the tables as they were generated, to ask the source on the side. */
  readonly data: string;
}

async function read<T>(
  response: Awaited<ReturnType<APIRequestContext["fetch"]>>,
  what: string,
): Promise<T> {
  if (!response.ok()) {
    throw new Error(`${what}: ${response.status()} ${(await response.text()).slice(0, 800)}`);
  }
  return (await response.json()) as T;
}

/**
 * Loads the reference data next to the installation, and publishes over it the three datasets and
 * the page. `source` is dropped with `borrarFuente`, which takes with it the schema of the data.
 */
export async function publishReferencePage(
  request: APIRequestContext,
  source: Fuente,
): Promise<ReferencePage> {
  await crearFuente(source, {});
  const data = `${source.nombre}_datos`;
  const manifest = await loadIntoPostgres(CONFIG, {
    connectionString: ADMIN_DATABASE_URL,
    schema: data,
  });
  await cambiarFuente(source, `grant usage on schema ${data} to ${source.nombre}`);
  await cambiarFuente(source, `grant select on all tables in schema ${data} to ${source.nombre}`);
  await cambiarFuente(source, `analyze`);
  // The rows each figure is compared with, once: the account of the connection cannot read them.
  for (const [key, { query }] of Object.entries(DATASETS)) {
    await cambiarFuente(source, `create table ${data}.${rowsOf(key)} as ${query(data)}`);
  }
  const connectionId = await conectarFuente(request, source, "Datos de referencia");
  const publish = async ({ name, columns, query }: DatasetSource): Promise<string> => {
    const { id } = await read<{ id: string }>(
      await request.post(`${API}/datasets`, { data: { connectionId, name } }),
      name,
    );
    const definition = {
      parameters: [],
      columns: Object.entries(columns).map(([column, type]) => plainColumn(column, type)),
      references: [],
      summaryOf: null,
    };
    await read(
      await request.put(`${API}/datasets/${id}/draft`, {
        data: { query: query(data), definition, expectedRevision: 1 },
      }),
      `${name}, draft`,
    );
    await read(
      await request.post(`${API}/datasets/${id}/versions`, { data: { publish: true } }),
      `${name}, version`,
    );
    return id;
  };
  const datasets = {
    ventas: await publish(DATASETS.ventas),
    visitas: await publish(DATASETS.visitas),
    presupuesto: await publish(DATASETS.presupuesto),
  };
  const created = await read<{
    page: { id: string };
    version: { id: string };
    check: { problems: unknown[] };
  }>(
    await request.post(`${API}/pages`, {
      data: {
        name: "Página de referencia",
        slug: REFERENCE_PAGE,
        document: {
          schemaVersion: 1,
          title: "Página de referencia",
          datasets: Object.fromEntries(Object.entries(datasets).map(([key, id]) => [key, { id }])),
          variables: { [FILTER]: { type: "choice", label: "Cadena", default: null } },
          widgets: REFERENCE_WIDGETS,
        },
      },
    }),
    "page",
  );
  if (created.check.problems.length > 0) {
    throw new Error(`The page has problems: ${JSON.stringify(created.check.problems)}`);
  }
  await read(
    await request.post(`${API}/pages/${created.page.id}/versions/${created.version.id}/publish`, {
      data: {},
    }),
    "publish the page",
  );
  return { pageId: created.page.id, manifest, datasets, data };
}

/** How the page gets its rows. */
export type ServedFrom = "source" | "cache" | "copy";

/** Puts the three datasets to be read from their source, from the cache or from a saved copy. */
export async function serveFrom(
  request: APIRequestContext,
  datasets: ReferencePage["datasets"],
  from: ServedFrom,
): Promise<void> {
  for (const [key, id] of Object.entries(datasets)) {
    const policy = from === "cache" ? { kind: "duration", seconds: 86_400 } : { kind: "none" };
    await read(
      await request.put(`${API}/datasets/${id}/cache`, { data: { policy } }),
      `${key}, cache`,
    );
    await read(
      await request.put(`${API}/datasets/${id}/saved`, {
        data: {
          enabled: from === "copy",
          maxRows: null,
          maxBytes: null,
          expectedSeconds: null,
          fallback: "source",
        },
      }),
      `${key}, saved`,
    );
    if (from !== "copy") continue;
    const refreshed = await request.post(`${API}/datasets/${id}/saved/refresh`, { data: {} });
    const last = (await refreshed.text()).trim().split("\n").at(-1) ?? "";
    if (!refreshed.ok() || !last.includes('"saved"')) {
      throw new Error(`${key}, refresh: ${refreshed.status()} ${last.slice(0, 400)}`);
    }
  }
}

// ── The figures ───────────────────────────────────────────────────────────────

/**
 * The pages of this context keep what the data route answers them. It is kept inside the page, and
 * whole before the viewer reads it: the viewer cuts the request as soon as it finishes reading, and
 * whoever reads it at the same time (Playwright, a clone) loses it. It is for checking the figures;
 * with it, the page does not take what it really takes.
 */
export async function keepAnswers(context: BrowserContext): Promise<void> {
  await context.addInitScript(`(() => {
    const original = window.fetch.bind(window);
    const answers = [];
    window.__answers = answers;
    window.fetch = async (...asked) => {
      const response = await original(...asked);
      if (!/\\/pages\\/[^/]+\\/data$/.test(response.url)) return response;
      const text = await response.text();
      answers.push(text);
      return new Response(text, { status: response.status, headers: response.headers });
    };
  })()`);
}

/** What the page received on doing something that asks for its data, once. */
export async function answerTo(page: Page, act: () => Promise<unknown>): Promise<string> {
  await act();
  const answer: unknown = await page.evaluate(`(async () => {
    while (window.__answers.length === 0) await new Promise((next) => setTimeout(next, 10));
    return window.__answers.shift();
  })()`);
  return String(answer);
}

interface Result {
  readonly columns: readonly { readonly name: string }[];
  readonly rows: readonly (readonly unknown[])[];
  /** Which of the rows adds up those the limit left out. */
  readonly restRow: number | null;
}
interface Part {
  readonly widget: string;
  readonly status: string;
  readonly data?: { readonly main: Result; readonly extra: Readonly<Record<string, Result>> };
}

/** The figures of a group, written the same whether they arrive as a number or as a text. */
const written = (values: readonly unknown[]) => values.map((v) => Number(v).toFixed(2)).join(" ");

/**
 * What the answer of the data route has different from the source: nothing, if the page is right.
 * `answer` is what the browser received and `chain` the one chosen in the filter.
 *
 * Every widget is compared with the same grouping done by Postgres over the tables as they were
 * generated: there the engine, the cache and the saved copy take no part. And what the generator
 * announced it wrote (`Manifest`) says that the queries of the datasets lose or repeat nothing.
 */
export async function differencesWithSource(
  answer: string,
  { data, manifest }: ReferencePage,
  chain: string | null,
): Promise<string[]> {
  const parts = new Map(
    answer
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Part)
      .map((part) => [part.widget, part]),
  );
  const out: string[] = [];
  const same = (what: string, shown: string, expected: string) => {
    if (shown !== expected) out.push(`${what}: the page has ${shown} and the source ${expected}`);
  };
  const db = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    for (const { id, data: asked } of REFERENCE_WIDGETS) {
      const part = parts.get(id);
      // On filtering, only what the filter changes is asked for again.
      if (chain !== null && asked.shape.filters === undefined) {
        if (part !== undefined) out.push(`${id}: it does not change and it was asked for again`);
        continue;
      }
      if (part?.data === undefined) {
        out.push(`${id}: ${part?.status ?? "it did not come"}`);
        continue;
      }
      const results = [
        { name: id, shape: asked.shape, shown: part.data.main },
        ...Object.entries(asked.extra ?? {}).map(([name, { shape }]) => ({
          name: `${id}/${name}`,
          shape,
          shown: part.data?.extra[name],
        })),
      ];
      for (const { name, shape, shown } of results) {
        const { groupBy = [], measures = [], filters = [], limit } = shape;
        const figures = measures.map((m) => m.name);
        const columns = [...groupBy.map((g) => `${g}::text`), ...figures.map((f) => `sum(${f})`)];
        const where = filters.length > 0 && chain !== null ? `where ${FILTER} = '${chain}'` : "";
        const group = groupBy.length > 0 ? `group by ${groupBy.join(", ")}` : "";
        const { rows } = await db.execute<Record<string, unknown>>(
          sql.raw(
            `select json_build_array(${columns.join(", ")}) as r from ` +
              `${data}.${rowsOf(asked.dataset)} ${where} ${group}`,
          ),
        );
        const split = (row: readonly unknown[]) =>
          [row.slice(0, groupBy.length).join(" · "), row.slice(groupBy.length)] as const;
        const source = new Map(rows.map((row) => split(row.r as unknown[])));
        const received = shown?.rows ?? [];
        const restRow = shown?.restRow ?? null;
        const page = new Map(received.filter((_, at) => at !== restRow).map(split));
        if (limit !== undefined && source.size > limit.count) {
          // The first ones, and the rest in a single row.
          const sorted = [...source].sort(([, [a]], [, [b]]) => Number(b) - Number(a));
          const rest = sorted.splice(limit.count).reduce((sum, [, [v]]) => sum + Number(v), 0);
          source.clear();
          for (const [key, values] of sorted) source.set(key, values);
          same(`${name}, the rest`, written([received[restRow ?? -1]?.at(-1)]), written([rest]));
        }
        same(`${name}, groups`, String(page.size), String(source.size));
        for (const [key, values] of source) {
          same(`${name}, ${key || "total"}`, written(page.get(key) ?? []), written(values));
        }
      }
    }
  } finally {
    await closeDatabase(db);
  }
  const figure = (id: string, at: number) =>
    written([(parts.get(id)?.data?.main.rows ?? []).reduce((sum, r) => sum + Number(r[at]), 0)]);
  const { sales, traffic, budgets } = manifest.totals;
  const announced = chain === null ? sales.all : sales.byChain[chain];
  same("announced sales", figure("resumen", 0), written([announced?.net]));
  same("announced units", figure("resumen", 1), written([announced?.units]));
  if (chain === null) {
    same("announced visits", figure("visitas", 0), written([traffic.visits]));
    same("announced budget", figure("presupuesto", 1), written([budgets.amount]));
    const shown = parts.get("meses")?.data?.main.rows ?? [];
    for (const [month, { net }] of Object.entries(sales.byMonth)) {
      const row = shown.find(([day]) => String(day).startsWith(month));
      same(`announced sales of ${month}`, written([row?.[1]]), written([net]));
    }
  }
  return out;
}
