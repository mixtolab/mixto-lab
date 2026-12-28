/**
 * El modelo de las pruebas, sobre los datos de referencia (inventados): lo usan las del motor contra
 * una fuente y las que comparan la fuente con sus copias guardadas.
 */
import type { DatasetColumn } from "@mixto/core";
import { type DataModel, serializeDataModel, validateDataModel } from "@mixto/core/data-model";
import { TABLES, type TableName } from "@mixto/reference-data";

export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("falta un valor en la prueba");
  return value;
}

export const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const SOURCES = [
  "ventas",
  "venta_lineas",
  "tiendas",
  "tiendas_cadena",
  "cadenas",
  "marcas",
  "clientes",
  "calendario",
  "presupuestos",
  "inventario",
  "pedidos_exterior",
  "sucursales_exterior",
  "tipos_cambio",
] as const satisfies readonly TableName[];
export type Source = (typeof SOURCES)[number];
/** El número de un dataset en las pruebas del motor, que no lo leen de ninguna parte. */
export const idOf = (source: Source) => uuidOf(SOURCES.indexOf(source) + 1);

export function columnsOf(source: Source): DatasetColumn[] {
  return TABLES[source].columns.map((column) => ({
    name: column.name,
    type: column.type === "numeric" ? "decimal" : column.type,
    label: null,
    format: null,
    decimals: null,
    currency: null,
    unit: null,
    role: "dimension",
  }));
}

export interface Config {
  zone: string;
  weekStart: number;
  yearStartMonth: number;
  currency: string;
}

export const local = (column: string, grain = "day") => ({ column, kind: "local" as const, grain });
export const relation = (
  from: string,
  to: string,
  on: readonly (readonly [string, string])[],
  byDefault = false,
) => ({
  from,
  to,
  on: on.map(([a, b]) => ({ from: a, to: b })),
  cardinality: "many_to_one" as const,
  default: byDefault,
});

/** `datasetOf`: qué dataset lee cada tabla. */
export function buildModel(
  config: Config,
  change: (model: DataModel) => void = () => {},
  datasetOf: (source: Source) => string = idOf,
): DataModel {
  const table = (source: Source) => ({ kind: "rows" as const, datasetId: datasetOf(source) });
  const sum = (on: string, column: string, currency?: string) => ({
    table: on,
    value: { kind: "aggregate" as const, agg: "sum" as const, column },
    ...(currency === undefined
      ? {}
      : { format: { kind: "currency" as const, currency: { kind: "fixed" as const, currency } } }),
  });
  const stock = (overTime: "last" | "first" | "average") => ({
    ...sum("inventario", "existencias"),
    overTime,
  });
  const built: DataModel = {
    tables: {
      ventas: {
        ...table("ventas"),
        key: ["venta_id"],
        date: local("fecha_negocio"),
        otherDates: { momento: { column: "vendido_en", kind: "instant", grain: "day" } },
      },
      lineas: {
        ...table("venta_lineas"),
        key: ["venta_id", "linea"],
        date: local("fecha_negocio"),
      },
      tiendas: { ...table("tiendas"), key: ["tienda_id"] },
      asignaciones: table("tiendas_cadena"),
      cadenas: table("cadenas"),
      marcas: table("marcas"),
      clientes: table("clientes"),
      calendario: table("calendario"),
      presupuestos: { ...table("presupuestos"), date: local("mes", "month") },
      inventario: {
        kind: "snapshot",
        datasetId: datasetOf("inventario"),
        key: ["tienda_id", "variante_id"],
        date: local("fecha"),
        gaps: "none",
      },
      pedidos: { ...table("pedidos_exterior"), date: local("fecha_local") },
      sucursales: table("sucursales_exterior"),
      tasas: table("tipos_cambio"),
    },
    relations: {
      linea_venta: relation("lineas", "ventas", [["venta_id", "venta_id"]]),
      linea_tienda: relation("lineas", "tiendas", [["tienda_id", "tienda_id"]], true),
      venta_tienda: relation("ventas", "tiendas", [["tienda_id", "tienda_id"]]),
      venta_cliente: relation("ventas", "clientes", [["cliente_id", "cliente_id"]]),
      linea_marca: relation("lineas", "marcas", [["marca_id", "marca_id"]]),
      linea_cadena: {
        ...relation("lineas", "asignaciones", [["tienda_id", "tienda_id"]]),
        validity: {
          since: "desde",
          until: "hasta",
          kind: "local",
          at: { column: "fecha_negocio", kind: "local" },
        },
      },
      asignacion_cadena: relation("asignaciones", "cadenas", [["cadena_id", "cadena_id"]]),
      inventario_tienda: relation("inventario", "tiendas", [["tienda_id", "tienda_id"]]),
      presupuesto_marca: relation("presupuestos", "marcas", [["marca", "nombre"]]),
      pedido_sucursal: relation("pedidos", "sucursales", [["sucursal_codigo", "codigo"]]),
    },
    dimensions: {
      region: { table: "tiendas", column: "region" },
      tienda: { table: "tiendas", column: "nombre" },
      cadena: { table: "cadenas", column: "nombre" },
      marca: { table: "marcas", column: "nombre" },
      canal: { table: "lineas", column: "canal_id" },
      evento: { table: "calendario", column: "evento" },
      cliente: { table: "clientes", column: "nombre" },
    },
    hierarchies: {},
    measures: {
      venta: sum("lineas", "importe_neto", "XAA"),
      unidades: {
        ...sum("lineas", "unidades"),
        format: { kind: "number", unit: "un" },
      },
      lineas: { table: "lineas", value: { kind: "aggregate", agg: "count_rows" } },
      boletas: {
        table: "lineas",
        value: { kind: "aggregate", agg: "count_distinct", column: "venta_id" },
      },
      compradores: {
        table: "lineas",
        value: {
          kind: "aggregate",
          agg: "count_distinct",
          column: "cliente_id",
          columnTable: "ventas",
        },
      },
      promedio: {
        table: "lineas",
        value: { kind: "aggregate", agg: "avg", column: "importe_neto" },
      },
      mayor: { table: "lineas", value: { kind: "aggregate", agg: "max", column: "importe_neto" } },
      boletas_total: sum("ventas", "total", "XAA"),
      presupuesto: sum("presupuestos", "importe", "XAA"),
      existencias: stock("last"),
      iniciales: stock("first"),
      existencias_medias: stock("average"),
      variantes: {
        table: "inventario",
        value: { kind: "aggregate", agg: "count_distinct", column: "variante_id" },
        overTime: "average",
      },
      pedidos: {
        table: "pedidos",
        value: { kind: "aggregate", agg: "sum", column: "importe" },
        format: {
          kind: "currency",
          currency: {
            kind: "column",
            columns: [
              { table: "pedidos", column: "moneda" },
              { table: "sucursales", column: "moneda" },
            ],
          },
        },
      },
    },
    time: {
      dimension: "fecha",
      zone: config.zone,
      weekStart: config.weekStart,
      yearStartMonth: config.yearStartMonth,
      calendar: {
        table: "calendario",
        dayColumn: "fecha",
        levels: [
          { name: "anio_comercial", column: "anio_comercial" },
          { name: "periodo_comercial", column: "periodo_comercial" },
        ],
      },
    },
    rates: {
      table: "tasas",
      dateColumn: "fecha",
      dateKind: "local",
      currencyColumn: "moneda",
      valueColumn: "por_unidad",
      baseCurrency: "XAA",
      maxAgeDays: 7,
    },
    openTables: [],
  };
  change(built);
  const read = validateDataModel(serializeDataModel(built));
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  return read.model;
}

// ── Azar ───────────────────────────────────────────────────────────────────────────────

/** Azar con semilla: la misma corrida cada vez. */
export function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  const pick = <T>(list: readonly T[]) => must(list[Math.floor(next() * list.length)]);
  const some = <T>(list: readonly T[], most: number) => {
    const rest = [...list];
    const out: T[] = [];
    const count = Math.floor(next() * (most + 1));
    while (out.length < count && rest.length > 0) {
      out.push(...rest.splice(Math.floor(next() * rest.length), 1));
    }
    return out;
  };
  return { next, pick, some };
}
