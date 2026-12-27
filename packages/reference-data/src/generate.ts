/**
 * Una corrida: produce todas las tablas, las entrega al destino por lotes y devuelve el
 * manifiesto, con las filas, la suma de control de cada tabla y los totales. En memoria quedan
 * las dimensiones, un lote por tabla y los totales por llave: no crece con las líneas de venta.
 */
import { createHash, type Hash } from "node:crypto";
import { chooseFiscalEndMonth, eventsOn, fiscalDay, holidayOn } from "./calendar";
import { type Config, type ResolvedConfig, resolveConfig } from "./config";
import {
  BRANDS,
  buildCatalog,
  buildCollectionSpans,
  buildStores,
  CHAINS,
  CHANNELS,
  COLLECTIONS,
  chainOn,
  EMPLOYEES_PER_STORE,
  employeeIdOf,
  inventPerson,
  type Store,
  SUBCATEGORIES,
} from "./dimensions";
import { currencyRows, internationalOrders, rateRows, siteRows } from "./international";
import { InternationalTally, type InternationalTotals } from "./international-totals";
import { formatMoney } from "./money";
import { rngFor } from "./rng";
import { type SalesContext, type SalesDocument, salesDocuments } from "./sales";
import { type Row, TABLE_NAMES, TABLES, type TableName } from "./schema";
import { budgetMonth, budgetMonths, inventoryDay, staffingDay, trafficDay } from "./sources";
import { civilDate, createClock, dayNumber, formatDate, formatInstant, weekday } from "./time";
import { exact, SalesBreakdown, type Totals } from "./totals";

/** Filas que se juntan por tabla antes de entregarlas: el tope de lo que espera en memoria. */
export const BATCH_ROWS = 2000;

export interface Sink {
  /** Recibe un lote de una tabla. La corrida espera a que termine antes de seguir. */
  write(table: TableName, rows: readonly Row[]): Promise<void>;
}

export interface TableSummary {
  readonly rows: number;
  /** SHA-256 de las filas, una por línea como JSON, en el orden en que salen. */
  readonly sha256: string;
}

/**
 * La versión del manifiesto. La 2 suma las tablas y los totales de la venta en el exterior
 * (ADR 0219). La configuración sigue en su versión 1.
 */
export const MANIFEST_VERSION = 2;

export interface Manifest {
  readonly schemaVersion: typeof MANIFEST_VERSION;
  readonly config: Config;
  readonly fiscalEndMonth: number;
  readonly missingDay: string;
  readonly tables: Record<TableName, TableSummary>;
  readonly totals: Totals;
  /** SHA-256 de las sumas de todas las tablas: si dos corridas la comparten, son iguales. */
  readonly checksum: string;
}

/** Las tablas que no existían en un manifiesto de la versión 1. */
const ADDED_IN_2: readonly TableName[] = [
  "monedas",
  "sucursales_exterior",
  "tipos_cambio",
  "pedidos_exterior",
];

/**
 * La versión 1 era de una corrida sin venta en el exterior: sus tablas quedan con cero filas y
 * sus totales en cero. La suma de control sigue siendo la que se anunció entonces.
 */
function fromVersion1(stored: Manifest): Manifest {
  const empty = { rows: 0, sha256: createHash("sha256").digest("hex") };
  return {
    ...stored,
    schemaVersion: MANIFEST_VERSION,
    tables: { ...stored.tables, ...Object.fromEntries(ADDED_IN_2.map((name) => [name, empty])) },
    totals: {
      ...stored.totals,
      international: new InternationalTally(stored.config.currencyDecimals).result(),
    },
  };
}

/** Lee un manifiesto guardado y lo deja en la versión actual. De otra no adivina nada. */
export function parseManifest(text: string): Manifest {
  const value: unknown = JSON.parse(text);
  const version =
    typeof value === "object" && value !== null && "schemaVersion" in value
      ? value.schemaVersion
      : undefined;
  if (version === 1) return fromVersion1(value as Manifest);
  if (version !== MANIFEST_VERSION) {
    throw new Error(
      `Versión de manifiesto no conocida: ${String(version)} (se lee la ${MANIFEST_VERSION} y la 1)`,
    );
  }
  return value as Manifest;
}

class Emitter {
  private readonly buffers = new Map<TableName, Row[]>();
  private readonly hashes = new Map<TableName, Hash>(
    TABLE_NAMES.map((name) => [name, createHash("sha256")]),
  );
  private readonly counts = new Map<TableName, number>(TABLE_NAMES.map((name) => [name, 0]));

  constructor(private readonly sink: Sink) {}

  async add(table: TableName, rows: Iterable<Row>): Promise<void> {
    let buffer = this.buffers.get(table) ?? [];
    this.buffers.set(table, buffer);
    for (const row of rows) {
      this.hashes.get(table)?.update(`${JSON.stringify(row)}\n`);
      this.counts.set(table, (this.counts.get(table) ?? 0) + 1);
      buffer.push(row);
      if (buffer.length >= BATCH_ROWS) {
        await this.sink.write(table, buffer);
        buffer = [];
        this.buffers.set(table, buffer);
      }
    }
  }

  async finish(): Promise<Record<TableName, TableSummary>> {
    for (const [table, buffer] of this.buffers) {
      if (buffer.length > 0) await this.sink.write(table, buffer);
    }
    this.buffers.clear();
    return Object.fromEntries(
      TABLE_NAMES.map((name) => [
        name,
        { rows: this.counts.get(name) ?? 0, sha256: this.hashes.get(name)?.digest("hex") ?? "" },
      ]),
    ) as Record<TableName, TableSummary>;
  }
}

function calendarRows(context: SalesContext, endMonth: number): Row[] {
  const { resolved, clock } = context;
  const end = dayNumber(civilDate(resolved.lastDay).year, 12, 31);
  const rows: Row[] = [];
  for (let day = resolved.firstDay; day <= end; day += 1) {
    const fiscal = fiscalDay(day, endMonth);
    rows.push([
      formatDate(day),
      fiscal.year,
      fiscal.period,
      fiscal.week,
      fiscal.weeksInYear,
      weekday(day) + 1,
      formatDate(day - 364),
      fiscal.sameWeekLastYear === null ? null : formatDate(fiscal.sameWeekLastYear),
      holidayOn(day)?.name ?? null,
      eventsOn(day)
        .map((event) => event.name)
        .join(" + ") || null,
      clock.dayStart(day + 1) - clock.dayStart(day),
    ]);
  }
  return rows;
}

/** Lo que ya pasó al corte: una tienda no anuncia su cierre antes de cerrar. */
const past = (day: number | null, lastDay: number): string | null =>
  day === null || day > lastDay ? null : formatDate(day);

async function emitStores(emit: Emitter, context: SalesContext): Promise<void> {
  const { lastDay, firstDay } = context.resolved;
  const known = context.stores.filter((store) => store.opens <= lastDay);
  await emit.add(
    "tiendas",
    known.map((s) => [
      s.id,
      s.code,
      s.name,
      s.city,
      s.region,
      formatDate(s.opens),
      past(s.closes, lastDay),
    ]),
  );
  await emit.add(
    "tiendas_cadena",
    known.flatMap((s): Row[] => {
      const since = formatDate(Math.min(s.opens, firstDay));
      if (s.change === null || s.change.day > lastDay) return [[s.id, s.chain, since, null]];
      return [
        [s.id, s.chain, since, formatDate(s.change.day - 1)],
        [s.id, s.change.chain, formatDate(s.change.day), null],
      ];
    }),
  );
  await emit.add(
    "remodelaciones",
    known.flatMap((s): Row[] =>
      s.remodel === null || s.remodel.from > lastDay
        ? []
        : // El fin de una obra se sabe de antemano: es su plan.
          [[s.id, formatDate(s.remodel.from), formatDate(s.remodel.to)]],
    ),
  );
}

async function emitPeople(emit: Emitter, context: SalesContext): Promise<void> {
  const { config, firstDay } = context.resolved;
  const customers = function* (): Generator<Row> {
    for (let id = 1; id <= config.size.customers; id += 1) {
      // Uno de cada veinticinco es la misma persona que el anterior, escrita de otra forma.
      const twin = id % 25 === 0;
      const person = inventPerson(config.seed, "cliente", twin ? id - 1 : id, firstDay);
      const rng = rngFor(config.seed, "ficha", id);
      yield [
        id,
        twin ? `  ${person.name.toUpperCase()}` : person.name,
        rng.chance(80) ? null : twin ? person.email.toUpperCase() : person.email,
        rng.chance(120) ? null : person.phone,
        rng.chance(50) ? null : person.document,
        rng.chance(150) ? null : formatDate(person.birth),
      ];
    }
  };
  await emit.add("clientes", customers());
  const employees: Row[] = [];
  for (const store of context.stores) {
    for (let position = 0; position < EMPLOYEES_PER_STORE; position += 1) {
      const id = employeeIdOf(store.id, position);
      const person = inventPerson(config.seed, "empleado", id, firstDay);
      const salary =
        rngFor(config.seed, "sueldo", id).int(900, 2600) * 10 ** config.currencyDecimals;
      employees.push([
        id,
        store.id,
        person.name,
        person.email,
        person.document,
        formatMoney(salary, config.currencyDecimals),
      ]);
    }
  }
  await emit.add("empleados", employees);
}

/** Las personas con que se prueban los permisos: qué marcas o qué tiendas ve cada una. */
export function testUsers(stores: readonly Store[]): { users: Row[]; grants: Row[] } {
  const users: [string, string, string, [string, string][]][] = [
    [
      "gerencia@ejemplo.test",
      "Gerencia de prueba",
      "todo",
      [
        ["marca", "*"],
        ["tienda", "*"],
      ],
    ],
    [
      "marca.una@ejemplo.test",
      "Una marca",
      "marca",
      [
        ["marca", BRANDS[0]],
        ["tienda", "*"],
      ],
    ],
    [
      "marca.dos@ejemplo.test",
      "Dos marcas",
      "marca",
      [
        ["marca", BRANDS[1]],
        ["marca", BRANDS[2]],
        ["tienda", "*"],
      ],
    ],
    [
      "tienda.una@ejemplo.test",
      "Una tienda",
      "tienda",
      [
        ["marca", "*"],
        ["tienda", stores[0]?.code ?? ""],
      ],
    ],
    [
      "tienda.zona@ejemplo.test",
      "Dos tiendas",
      "tienda",
      [
        ["marca", "*"],
        ["tienda", stores[1]?.code ?? ""],
        ["tienda", stores[2]?.code ?? ""],
      ],
    ],
    // Sin ningún permiso: no debe ver ninguna fila.
    ["sin.permiso@ejemplo.test", "Sin permisos", "ninguno", []],
  ];
  return {
    users: users.map(([email, name, role]) => [email, name, role]),
    grants: users.flatMap(([email, , , grants]) =>
      grants.map(([attribute, value]): Row => [email, attribute, value]),
    ),
  };
}

interface SalesTotals {
  documents: number;
  readonly all: SalesBreakdown;
  readonly byKind: SalesBreakdown;
  readonly byChannel: SalesBreakdown;
  readonly byMonth: SalesBreakdown;
  readonly byFiscalYear: SalesBreakdown;
  readonly byBrand: SalesBreakdown;
  readonly byChain: SalesBreakdown;
}

/** La fila de una fuente en un día, para la tabla de cargas. */
interface Loads {
  rows: number;
  upTo: number;
}

const SOURCES = ["ventas", "trafico", "dotacion", "inventario"] as const;
type Source = (typeof SOURCES)[number];

class LoadLog {
  private readonly loads = new Map<string, Loads>();

  add(source: Source, day: number, rows: number, loadedAt: number): void {
    if (rows === 0) return;
    const key = `${source} ${day}`;
    const entry = this.loads.get(key) ?? { rows: 0, upTo: loadedAt };
    entry.rows += rows;
    entry.upTo = Math.max(entry.upTo, loadedAt);
    this.loads.set(key, entry);
  }

  /**
   * Una fila por fuente y día: `cargado`, `en_curso` (la venta del día del corte), `sin_carga`
   * (el día que nunca llegó) o `sin_datos` (todavía no llega, o no hubo nada que cargar).
   */
  rows({ firstDay, lastDay, missingDay }: ResolvedConfig): Row[] {
    const rows: Row[] = [];
    for (const source of SOURCES) {
      for (let day = firstDay; day <= lastDay; day += 1) {
        const entry = this.loads.get(`${source} ${day}`);
        const status =
          source === "ventas" && day === missingDay
            ? "sin_carga"
            : source === "ventas" && day === lastDay
              ? "en_curso"
              : entry === undefined
                ? "sin_datos"
                : "cargado";
        rows.push([
          source,
          formatDate(day),
          status,
          entry?.rows ?? 0,
          entry === undefined ? null : formatInstant(entry.upTo),
        ]);
      }
    }
    return rows;
  }
}

async function emitSales(
  emit: Emitter,
  context: SalesContext,
  endMonth: number,
  totals: SalesTotals,
  loads: LoadLog,
): Promise<void> {
  const decimals = context.resolved.config.currencyDecimals;
  const money = (value: number): string => formatMoney(value, decimals);
  const header = (document: SalesDocument): Row => [
    document.id,
    document.kind,
    document.channel,
    document.store,
    formatInstant(document.soldAt),
    formatDate(document.businessDay),
    document.localHour,
    document.origin,
    document.customer,
    document.employee,
    money(document.lines.reduce((sum, line) => sum + line.ticketDiscount, 0)),
    money(document.lines.reduce((sum, line) => sum + line.net, 0)),
    formatInstant(document.loadedAt),
  ];
  // A lo más una entrada por día de la historia (3660, el tope de la configuración).
  const fiscalYears = new Map<number, string>();
  const fiscalYearOf = (day: number): string => {
    const known = fiscalYears.get(day) ?? String(fiscalDay(day, endMonth).year);
    fiscalYears.set(day, known);
    return known;
  };
  for (const documents of salesDocuments(context)) {
    const lineRows: Row[] = [];
    for (const document of documents) {
      totals.documents += 1;
      const date = formatDate(document.businessDay);
      const fiscalYear = fiscalYearOf(document.businessDay);
      const channel = CHANNELS[document.channel - 1]?.name ?? "";
      const store = document.store === null ? undefined : context.stores[document.store - 1];
      loads.add("ventas", document.businessDay, document.lines.length, document.loadedAt);
      for (const [index, line] of document.lines.entries()) {
        totals.all.add("total", line);
        totals.byKind.add(document.kind, line);
        totals.byChannel.add(channel, line);
        totals.byMonth.add(date.slice(0, 7), line);
        totals.byFiscalYear.add(fiscalYear, line);
        totals.byBrand.add(BRANDS[line.brand - 1] ?? "", line);
        if (store !== undefined) {
          totals.byChain.add(CHAINS[chainOn(store, document.businessDay) - 1] ?? "", line);
        }
        lineRows.push([
          document.id,
          index + 1,
          document.kind,
          document.channel,
          document.store,
          date,
          line.variant,
          line.product,
          line.brand,
          line.units,
          money(line.unitPrice),
          money(line.lineDiscount),
          money(line.ticketDiscount),
          money(line.net),
          formatInstant(document.loadedAt),
        ]);
      }
    }
    await emit.add("ventas", documents.map(header));
    await emit.add("venta_lineas", lineRows);
  }
}

/** Una fila como objeto, con el nombre de cada columna. */
const record = (table: TableName, row: Row): Record<string, Row[number]> =>
  Object.fromEntries(TABLES[table].columns.map((column, i) => [column.name, row[i] ?? null]));

async function emitInternational(
  emit: Emitter,
  context: SalesContext,
): Promise<InternationalTotals> {
  const { resolved, catalog } = context;
  const decimals = resolved.config.currencyDecimals;
  const tally = new InternationalTally(decimals);
  const sites = siteRows();
  const rates = rateRows(resolved);
  for (const site of sites) tally.addSite(record("sucursales_exterior", site));
  for (const rate of rates) tally.addRate(record("tipos_cambio", rate));
  for (const product of catalog.products) tally.addProduct({ codigo: product.code });
  await emit.add("monedas", currencyRows(decimals));
  await emit.add("sucursales_exterior", sites);
  await emit.add("tipos_cambio", rates);
  for (const orders of internationalOrders(resolved, catalog)) {
    for (const order of orders) tally.addOrder(record("pedidos_exterior", order));
    await emit.add("pedidos_exterior", orders);
  }
  return tally.result();
}

export function createContext(resolved: ResolvedConfig): SalesContext {
  return {
    resolved,
    clock: createClock(resolved.config.clock),
    stores: buildStores(resolved),
    catalog: buildCatalog(resolved),
  };
}

export async function generate(config: Config, sink: Sink): Promise<Manifest> {
  const resolved = resolveConfig(config);
  const context = createContext(resolved);
  const { firstDay, lastDay } = resolved;
  const { catalog, stores } = context;
  const decimals = config.currencyDecimals;
  const endMonth = chooseFiscalEndMonth(firstDay, lastDay);
  const emit = new Emitter(sink);

  await emit.add("calendario", calendarRows(context, endMonth));
  await emit.add(
    "cadenas",
    CHAINS.map((name, i) => [i + 1, name]),
  );
  await emit.add(
    "marcas",
    BRANDS.map((name, i) => [i + 1, name]),
  );
  await emitStores(emit, context);
  await emit.add(
    "canales",
    CHANNELS.map((c) => [
      c.id,
      c.name,
      c.hasStore,
      c.ticketDiscount,
      c.returns,
      c.creditNotes,
      c.commissionPerMil,
    ]),
  );
  await emit.add(
    "subcategorias",
    SUBCATEGORIES.map((s) => [s.id, s.name, s.category, s.department]),
  );
  await emit.add(
    "productos",
    catalog.products.map((p) => [
      p.id,
      p.code,
      p.name,
      p.brand,
      p.subcategory,
      formatMoney(p.price, decimals),
      p.image,
      p.description,
    ]),
  );
  await emit.add(
    "variantes",
    catalog.variants.map((v) => [v.id, v.product, v.sku, v.color, v.size]),
  );
  await emit.add(
    "colecciones",
    COLLECTIONS.map((name, i) => [i + 1, name]),
  );
  await emit.add(
    "productos_coleccion",
    buildCollectionSpans(resolved).map((span) => [
      span.product,
      span.collection,
      formatDate(span.from),
      past(span.to, lastDay),
    ]),
  );
  await emitPeople(emit, context);
  const { users, grants } = testUsers(stores);
  await emit.add("usuarios_prueba", users);
  await emit.add("permisos_prueba", grants);

  const sales: SalesTotals = {
    documents: 0,
    all: new SalesBreakdown(),
    byKind: new SalesBreakdown(),
    byChannel: new SalesBreakdown(),
    byMonth: new SalesBreakdown(),
    byFiscalYear: new SalesBreakdown(),
    byBrand: new SalesBreakdown(),
    byChain: new SalesBreakdown(),
  };
  const loads = new LoadLog();
  await emitSales(emit, context, endMonth, sales, loads);

  let visitsAsLoaded = 0;
  let visits = 0;
  let personHours = 0;
  let stockUnits = 0;
  for (let day = firstDay; day <= lastDay; day += 1) {
    for (const store of stores) {
      const traffic = trafficDay(context, store, day);
      for (const row of traffic.rows) visitsAsLoaded += Number(row[3] ?? 0);
      visits += traffic.uniqueVisits;
      loads.add("trafico", day, traffic.rows.length, context.clock.dayStart(day + 1) + 7 * 60);
      await emit.add("trafico", traffic.rows);

      const staffing = staffingDay(context, store, day);
      personHours += staffing.personHours;
      loads.add("dotacion", day, staffing.rows.length, staffing.loadedAt);
      await emit.add("dotacion", staffing.rows);

      const inventory = inventoryDay(context, store, day);
      stockUnits = exact(stockUnits + inventory.units);
      loads.add("inventario", day, inventory.rows.length, context.clock.dayStart(day + 1) + 5 * 60);
      await emit.add("inventario", inventory.rows);
    }
  }

  let budget = 0;
  for (const { year, month } of budgetMonths(firstDay, lastDay)) {
    const result = budgetMonth(context, year, month);
    budget = exact(budget + result.amount);
    await emit.add("presupuestos", result.rows);
  }
  await emit.add("cargas", loads.rows(resolved));
  const international = await emitInternational(emit, context);

  const tables = await emit.finish();
  const totals: Totals = {
    sales: {
      documents: sales.documents,
      all: sales.all.result(decimals).total ?? {
        lines: 0,
        units: 0,
        net: formatMoney(0, decimals),
        lineDiscount: formatMoney(0, decimals),
        ticketDiscount: formatMoney(0, decimals),
      },
      byKind: sales.byKind.result(decimals),
      byChannel: sales.byChannel.result(decimals),
      byMonth: sales.byMonth.result(decimals),
      byFiscalYear: sales.byFiscalYear.result(decimals),
      byBrand: sales.byBrand.result(decimals),
      byChain: sales.byChain.result(decimals),
    },
    traffic: { visitsAsLoaded, visits },
    staffing: { personHours },
    inventory: { stockUnits },
    budgets: { amount: formatMoney(budget, decimals) },
    international,
  };
  return {
    schemaVersion: MANIFEST_VERSION,
    config,
    fiscalEndMonth: endMonth,
    missingDay: formatDate(resolved.missingDay),
    tables,
    totals,
    checksum: createHash("sha256")
      .update(TABLE_NAMES.map((name) => `${name} ${tables[name].sha256}`).join("\n"))
      .digest("hex"),
  };
}
