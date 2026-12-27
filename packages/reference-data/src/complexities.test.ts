/**
 * Una sección por cada fila de la tabla de complejidades de "Datos de referencia"
 * (el registro interno). El ADR 0152 remite a estas pruebas, área por área.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { easterSunday } from "./calendar";
import { SIZES } from "./config";
import { BRANDS, CHAINS, STORE_EVENTS } from "./dimensions";
import { generate } from "./generate";
import { isLoaded } from "./sales";
import { TABLE_NAMES, TABLES } from "./schema";
import { createContext, runPartitions } from "./testing/partitions";
import { minorUnits, type Run, runInMemory, type TableRecord, TEST_CONFIG } from "./testing/run";
import { createClock, formatDate, formatInstant, parseDate, parseInstant } from "./time";

let run: Run;
beforeAll(async () => {
  run = await runInMemory(TEST_CONFIG);
}, 120_000);

const text = (value: unknown): string => String(value);
const minutes = (value: unknown): number => parseInstant(String(value).replace(/:\d\dZ$/, ":00Z"));
const day = (value: unknown): number => parseDate(String(value));
const lines = () => run.records("venta_lineas");
const sales = () => run.records("ventas");
const first = parseDate(TEST_CONFIG.from);

function groupBy(records: readonly TableRecord[], key: (r: TableRecord) => string) {
  const groups = new Map<string, TableRecord[]>();
  for (const record of records) {
    const group = groups.get(key(record));
    if (group) group.push(record);
    else groups.set(key(record), [record]);
  }
  return groups;
}

describe("Ventas", () => {
  it("cada canal cumple sus reglas, y las reglas se usan", () => {
    const rules = new Map(run.records("canales").map((c) => [c.canal_id, c]));
    expect(rules.size).toBe(4);
    const seen = new Map<unknown, Set<string>>();
    for (const sale of sales()) {
      const channel = rules.get(sale.canal_id);
      const kinds = seen.get(sale.canal_id) ?? new Set<string>();
      seen.set(sale.canal_id, kinds);
      kinds.add(text(sale.tipo));
      if (minorUnits(sale.descuento_boleta) !== 0) kinds.add("descuento_boleta");
      if (channel?.con_tienda !== (sale.tienda_id !== null)) throw new Error("tienda y canal");
    }
    for (const [id, channel] of rules) {
      const kinds = seen.get(id) ?? new Set();
      expect([
        kinds.has("descuento_boleta"),
        kinds.has("devolucion"),
        kinds.has("nota_credito"),
      ]).toEqual([
        channel.admite_descuento_boleta,
        channel.admite_devolucion,
        channel.admite_nota_credito,
      ]);
    }
  });

  it("las devoluciones van en negativo, también dentro de una venta, y las notas de crédito sin unidades", () => {
    const byKind = groupBy(lines(), (l) => text(l.tipo));
    expect(byKind.get("devolucion")?.every((l) => Number(l.unidades) < 0)).toBe(true);
    expect(byKind.get("devolucion")?.every((l) => minorUnits(l.importe_neto) < 0)).toBe(true);
    expect(
      byKind.get("nota_credito")?.every((l) => l.unidades === 0 && minorUnits(l.importe_neto) < 0),
    ).toBe(true);
    expect(byKind.get("venta")?.some((l) => Number(l.unidades) < 0)).toBe(true);
    const ids = new Set(sales().map((s) => s.venta_id));
    const dependents = sales().filter((s) => s.tipo !== "venta");
    expect(dependents.every((s) => s.venta_origen_id !== null)).toBe(true);
    // Casi todas apuntan a una venta que está; las que no, son del día que nunca llegó o de un
    // envío atrasado que todavía no entra.
    const dangling = dependents.filter((s) => !ids.has(s.venta_origen_id));
    expect(dangling.length / dependents.length).toBeLessThan(0.02);
  });

  it("hay descuento por línea y por boleta, y la cabecera cuadra con sus líneas", () => {
    expect(lines().some((l) => minorUnits(l.descuento_linea) > 0)).toBe(true);
    expect(sales().some((s) => minorUnits(s.descuento_boleta) > 0)).toBe(true);
    const bySale = groupBy(lines(), (l) => text(l.venta_id));
    const wrong = sales().filter((sale) => {
      const own = bySale.get(text(sale.venta_id)) ?? [];
      const net = own.reduce((sum, l) => sum + minorUnits(l.importe_neto), 0);
      const discount = own.reduce((sum, l) => sum + minorUnits(l.descuento_boleta), 0);
      return (
        own.length === 0 ||
        net !== minorUnits(sale.total) ||
        discount !== minorUnits(sale.descuento_boleta)
      );
    });
    expect(wrong).toEqual([]);
    const broken = lines().filter(
      (l) =>
        l.tipo !== "nota_credito" &&
        minorUnits(l.importe_neto) !==
          Number(l.unidades) * minorUnits(l.precio_unitario) -
            minorUnits(l.descuento_linea) -
            minorUnits(l.descuento_boleta),
    );
    expect(broken).toEqual([]);
  });

  it("el grano es por hora: la hora local sale del instante y de la regla de la hora", () => {
    const clock = createClock(TEST_CONFIG.clock);
    const wrong = sales().filter((s) => {
      const local = clock.local(minutes(s.vendido_en));
      // Una corrección lleva el instante y el día de la venta que corrige.
      return local.hour !== s.hora_local || formatDate(local.day) !== s.fecha_negocio;
    });
    expect(wrong).toEqual([]);
    expect(new Set(sales().map((s) => s.hora_local)).size).toBe(24);
  });
});

describe("Tiempo", () => {
  it("trae cuatro años de venta", () => {
    const dates = sales()
      .map((s) => text(s.fecha_negocio))
      .sort();
    expect(dates[0]).toBe("2022-11-01");
    expect(dates.at(-1)).toBe("2026-11-01");
  });

  it("el calendario comercial tiene un año de 53 semanas, y la misma semana deja de ser 364 días antes", () => {
    const calendar = run.records("calendario");
    const long = calendar.filter((d) => d.semanas_del_anio === 53 && d.semana_comercial === 53);
    expect(long.length).toBe(7);
    expect(long.every((d) => d.fecha_misma_semana_anio_anterior === null)).toBe(true);
    const shifted = calendar.filter(
      (d) =>
        d.fecha_misma_semana_anio_anterior !== null &&
        d.fecha_misma_semana_anio_anterior !== d.fecha_364_dias_antes,
    );
    expect(shifted.length).toBeGreaterThan(300);
  });

  it("los feriados móviles cambian de fecha cada año", () => {
    // Domingos de Pascua conocidos.
    expect([2023, 2024, 2025, 2026].map((y) => formatDate(easterSunday(y)))).toEqual([
      "2023-04-09",
      "2024-03-31",
      "2025-04-20",
      "2026-04-05",
    ]);
    const fridays = run.records("calendario").filter((d) => d.feriado === "Viernes de Pascua");
    expect(new Set(fridays.map((d) => text(d.fecha).slice(5))).size).toBe(fridays.length);
    expect(fridays.length).toBeGreaterThanOrEqual(4);
  });

  it("los eventos de alta venta venden bastante más que la semana anterior", () => {
    const eventDays = run
      .records("calendario")
      .filter(
        (d) => text(d.evento).includes("Semana Violeta") && day(d.fecha) <= parseDate("2026-01-01"),
      );
    // Cuatro ediciones de cuatro días.
    expect(eventDays.length).toBe(16);
    const perDay = groupBy(
      sales().filter((s) => s.tipo === "venta"),
      (s) => text(s.fecha_negocio),
    );
    const count = (offset: number) =>
      eventDays.reduce(
        (sum, d) => sum + (perDay.get(formatDate(day(d.fecha) + offset))?.length ?? 0),
        0,
      );
    expect(count(0)).toBeGreaterThan(count(-7) * 2);
  });

  it("con el cambio de hora hay días de 23 y 25 horas: una hora local no existe y otra se repite", () => {
    const calendar = run.records("calendario");
    const short = calendar.filter((d) => d.minutos_del_dia === 1380).map((d) => text(d.fecha));
    const long = calendar.filter((d) => d.minutos_del_dia === 1500).map((d) => text(d.fecha));
    expect(short).toContain("2023-03-26");
    expect(long).toContain("2023-10-29");
    const online = sales().filter((s) => s.tienda_id === null && s.tipo === "venta");
    expect(
      online.filter((s) => short.includes(text(s.fecha_negocio)) && s.hora_local === 2),
    ).toEqual([]);
    // La hora repetida: la misma hora local desde dos horas distintas en UTC. Con muchas boletas
    // solo ese día, para que las dos tengan venta.
    const busy = createContext({
      ...TEST_CONFIG,
      size: { ...SIZES.chico, ticketsPerStoreDay: 500 },
    });
    const repeated = runPartitions(busy, [parseDate("2023-10-29")]).filter(
      (s) => s.store === null && s.kind === "venta" && s.localHour === 2,
    );
    expect(new Set(repeated.map((s) => formatInstant(s.soldAt).slice(11, 13)))).toEqual(
      new Set(["00", "01"]),
    );
  });
});

describe("Llegada de datos", () => {
  it("nada de lo que hay llegó después del corte, y la hora en curso está incompleta", () => {
    const cutoff = parseInstant(TEST_CONFIG.cutoff);
    expect(sales().every((s) => minutes(s.cargado_en) <= cutoff)).toBe(true);
    // El corte cae a las 18:30 locales (ya sin horario de verano). Con muchas boletas solo ese
    // día: de la hora en curso llegó una parte, y de la anterior, todo lo que no viene atrasado.
    const busy = createContext({
      ...TEST_CONFIG,
      size: { ...SIZES.chico, ticketsPerStoreDay: 500 },
    });
    const today18 = runPartitions(busy, [parseDate("2026-11-01")]).filter(
      (s) => s.kind === "venta" && s.localHour === 18,
    );
    const loaded = today18.filter((s) => isLoaded(busy.resolved, s));
    // Ha pasado media hora, menos lo que tarda en llegar: entre un décimo y la mitad.
    expect(loaded.length / today18.length).toBeGreaterThan(0.1);
    expect(loaded.length / today18.length).toBeLessThan(0.5);
    expect(sales().some((s) => s.fecha_negocio === "2026-11-01" && Number(s.hora_local) > 18)).toBe(
      false,
    );
    const today = run
      .records("cargas")
      .find((c) => c.fuente === "ventas" && c.fecha === "2026-11-01");
    expect(today?.estado).toBe("en_curso");
  });

  it("hay datos que llegan tarde y correcciones que cambian días cerrados", () => {
    const lag = (s: TableRecord) => minutes(s.cargado_en) - minutes(s.vendido_en);
    expect(sales().some((s) => s.tipo === "venta" && lag(s) > 1440)).toBe(true);
    const corrections = sales().filter((s) => s.tipo === "correccion");
    expect(corrections.length).toBeGreaterThan(50);
    expect(corrections.every((s) => lag(s) >= 2 * 1440 && minorUnits(s.total) !== 0)).toBe(true);
  });

  it("un corte posterior trae lo mismo, sin cambiar una fila, y además lo que llegó después", async () => {
    const earlier = await runInMemory({ ...TEST_CONFIG, cutoff: "2026-10-20T12:00:00Z" });
    for (const table of [
      "ventas",
      "venta_lineas",
      "trafico",
      "dotacion",
      "inventario",
      "presupuestos",
    ] as const) {
      const later = new Set(run.rows(table).map((row) => JSON.stringify(row)));
      const lost = earlier.rows(table).filter((row) => !later.has(JSON.stringify(row)));
      expect({ table, lost: lost.length }).toEqual({ table, lost: 0 });
    }
    // Un día que ya estaba cerrado en el primer corte cambia después.
    const closed = (r: Run) =>
      r
        .records("venta_lineas")
        .filter(
          (l) => text(l.fecha_negocio) >= "2026-10-01" && text(l.fecha_negocio) <= "2026-10-18",
        ).length;
    expect(closed(run)).toBeGreaterThan(closed(earlier));
  }, 120_000);

  it("hay un día sin carga: ni una venta, y la tabla de cargas lo dice", () => {
    const missing = run.manifest.missingDay;
    expect(missing).toBe(formatDate(first + 1400));
    expect(sales().filter((s) => s.fecha_negocio === missing)).toEqual([]);
    expect(sales().some((s) => s.fecha_negocio === formatDate(first + 1399))).toBe(true);
    const load = run.records("cargas").find((c) => c.fuente === "ventas" && c.fecha === missing);
    expect([load?.estado, load?.filas, load?.cargado_hasta]).toEqual(["sin_carga", 0, null]);
  });
});

describe("Tiendas", () => {
  const datesOf = (store: number) =>
    sales()
      .filter((s) => s.tienda_id === store && s.tipo === "venta")
      .map((s) => day(s.fecha_negocio) - first);

  it("hay aperturas, cierres y remodelaciones, sin venta fuera de ellas", () => {
    expect(Math.min(...datesOf(10))).toBe(STORE_EVENTS.laterOpening);
    expect(Math.max(...datesOf(9))).toBeLessThanOrEqual(STORE_EVENTS.closing);
    expect(Math.max(...datesOf(9))).toBeGreaterThan(STORE_EVENTS.closing - 3);
    const remodeled = datesOf(2);
    expect(
      remodeled.filter((d) => d >= STORE_EVENTS.remodelFrom && d <= STORE_EVENTS.remodelTo),
    ).toEqual([]);
    expect(remodeled.some((d) => d > STORE_EVENTS.remodelTo)).toBe(true);
    expect(run.records("remodelaciones").length).toBe(1);
    expect(run.records("tiendas").filter((t) => t.cierra !== null).length).toBe(1);
  });

  it("hay tiendas que cambian de cadena, con su historia sin huecos", () => {
    const history = groupBy(run.records("tiendas_cadena"), (r) => text(r.tienda_id));
    const changed = [...history.values()].filter((spans) => spans.length > 1);
    expect(changed.length).toBe(2);
    for (const [before, after] of changed) {
      expect(before?.cadena_id).not.toBe(after?.cadena_id);
      expect(day(after?.desde)).toBe(day(before?.hasta) + 1);
    }
  });

  it("el nombre de una tienda y el de una cadena se escriben distinto entre tablas", () => {
    const names = new Set(run.records("tiendas").map((t) => t.nombre));
    const inTraffic = new Set(run.records("trafico").map((t) => t.tienda));
    expect(inTraffic.size).toBe(10);
    expect([...inTraffic].filter((name) => names.has(name))).toEqual([]);
    const chains = new Set<string>(CHAINS);
    const inBudget = new Set(run.records("presupuestos").map((b) => text(b.cadena)));
    expect([...inBudget].filter((name) => chains.has(name))).toEqual([]);
  });
});

describe("Productos", () => {
  it("hay jerarquía, color y medida, productos sin clasificar e imágenes, algunas faltan", () => {
    const tree = run.records("subcategorias");
    expect(new Set(tree.map((s) => s.departamento)).size).toBe(3);
    expect(new Set(tree.map((s) => s.categoria)).size).toBe(7);
    const variants = run.records("variantes");
    expect(new Set(variants.map((v) => v.color)).size).toBeGreaterThan(4);
    expect(new Set(variants.map((v) => v.medida)).size).toBeGreaterThan(6);
    const products = run.records("productos");
    expect(products.some((p) => p.subcategoria_id === null)).toBe(true);
    expect(products.some((p) => p.imagen_url === null)).toBe(true);
    expect(products.some((p) => text(p.imagen_url).startsWith("https://"))).toBe(true);
  });

  it("las colecciones cambian con el tiempo, sin que un producto esté en dos a la vez", () => {
    const history = groupBy(run.records("productos_coleccion"), (r) => text(r.producto_id));
    expect(history.size).toBe(60);
    const changed = [...history.values()].filter((spans) => spans.length > 1);
    expect(changed.length).toBeGreaterThan(10);
    for (const spans of changed) {
      for (const [index, span] of spans.slice(1).entries()) {
        expect(day(span.desde)).toBe(day(spans[index]?.hasta) + 1);
      }
    }
  });
});

describe("Metas", () => {
  it("el presupuesto es mensual por cadena y marca: no trae día ni tienda", () => {
    expect(TABLES.presupuestos.columns.map((c) => c.name)).toEqual([
      "mes",
      "cadena",
      "marca",
      "importe",
      "unidades",
      "cargado_en",
    ]);
    const budgets = run.records("presupuestos");
    expect(budgets.every((b) => text(b.mes).endsWith("-01"))).toBe(true);
    // De noviembre de 2022 a diciembre de 2026: 50 meses por 3 cadenas y 6 marcas.
    expect(budgets.length).toBe(50 * CHAINS.length * BRANDS.length);
    const total = budgets.reduce((sum, b) => sum + minorUnits(b.importe), 0);
    expect(total).toBe(minorUnits(run.manifest.totals.budgets.amount));
    // Es una meta de la venta con tienda: del mismo orden, no igual.
    const storeNet = Object.values(run.manifest.totals.sales.byChain).reduce(
      (sum, m) => sum + minorUnits(m.net),
      0,
    );
    expect(total / storeNet).toBeGreaterThan(0.5);
    expect(total / storeNet).toBeLessThan(2);
  });
});

describe("Otras fuentes", () => {
  it("tráfico, dotación e inventario tienen cada uno su frescura", () => {
    const latest = (source: string) =>
      run
        .records("cargas")
        .filter((c) => c.fuente === source && c.estado !== "sin_datos")
        .map((c) => text(c.fecha))
        .sort()
        .at(-1);
    // La venta va al día; el tráfico y el inventario, a ayer; la dotación, a la semana pasada.
    expect([latest("ventas"), latest("trafico"), latest("inventario"), latest("dotacion")]).toEqual(
      ["2026-11-01", "2026-10-31", "2026-10-31", "2026-10-25"],
    );
  });

  it("el tráfico permite calcular conversión, y el inventario es una foto diaria", () => {
    const visits = run.manifest.totals.traffic.visits;
    const tickets = sales().filter((s) => s.tipo === "venta" && s.tienda_id !== null).length;
    expect(tickets / visits).toBeGreaterThan(0.05);
    expect(tickets / visits).toBeLessThan(0.6);
    const photo = run.records("inventario").filter((i) => i.fecha === "2026-10-31");
    // Nueve tiendas abiertas (una cerró) por tres variantes cada una.
    expect(photo.length).toBe(9 * 3);
    expect(run.records("dotacion").every((d) => Number(d.personas) > 0)).toBe(true);
  });
});

describe("Permisos", () => {
  it("hay usuarios que ven una marca, una tienda, todo o nada", () => {
    const grants = groupBy(run.records("permisos_prueba"), (g) => text(g.correo));
    const of = (email: string, attribute: string) =>
      (grants.get(email) ?? []).filter((g) => g.atributo === attribute).map((g) => g.valor);
    expect(of("marca.una@ejemplo.test", "marca")).toEqual([BRANDS[0]]);
    expect(of("tienda.una@ejemplo.test", "tienda")).toEqual(["001"]);
    expect(of("gerencia@ejemplo.test", "marca")).toEqual(["*"]);
    expect(grants.get("sin.permiso@ejemplo.test")).toBeUndefined();
    expect(run.records("usuarios_prueba").length).toBe(6);
  });

  it("las columnas con datos personales están marcadas, y son estas", () => {
    const personal = TABLE_NAMES.flatMap((name) =>
      TABLES[name].columns.filter((c) => c.personal).map((c) => `${name}.${c.name}`),
    );
    expect(personal).toEqual([
      "clientes.nombre",
      "clientes.correo",
      "clientes.telefono",
      "clientes.documento",
      "clientes.nacimiento",
      "empleados.nombre",
      "empleados.correo",
      "empleados.documento",
      "empleados.sueldo_base",
      "usuarios_prueba.correo",
      "usuarios_prueba.nombre",
      "permisos_prueba.correo",
    ]);
    const emails = [...run.records("clientes"), ...run.records("empleados")]
      .map((p) => p.correo)
      .filter((e) => e !== null);
    expect(emails.every((e) => text(e).toLowerCase().endsWith("@ejemplo.test"))).toBe(true);
  });
});

describe("Volumen", () => {
  it("las líneas crecen en proporción a las boletas por tienda y día, que es la perilla del tamaño", async () => {
    let doubled = 0;
    const manifest = await generate(
      { ...TEST_CONFIG, size: { ...SIZES.chico, ticketsPerStoreDay: 6 } },
      {
        async write(table, rows) {
          if (table === "venta_lineas") doubled += rows.length;
        },
      },
    );
    expect(doubled).toBe(manifest.totals.sales.all.lines);
    const ratio = doubled / lines().length;
    expect(ratio).toBeGreaterThan(1.85);
    expect(ratio).toBeLessThan(2.15);
    // El tamaño completo pide al menos veinte veces las boletas por día de este, en doce veces las
    // tiendas. La cifra medida está en el ADR 0152.
    expect(SIZES.completo.stores * SIZES.completo.ticketsPerStoreDay).toBeGreaterThan(
      300 * SIZES.chico.stores * SIZES.chico.ticketsPerStoreDay,
    );
  }, 120_000);
});

describe("Suciedad", () => {
  it("hay valores nulos donde un sistema real los deja", () => {
    for (const [table, column] of [
      ["ventas", "cliente_id"],
      ["ventas", "empleado_id"],
      ["trafico", "visitas"],
      ["dotacion", "horas_trabajadas"],
      ["clientes", "correo"],
      ["variantes", "color"],
      ["variantes", "medida"],
      ["productos", "descripcion"],
    ] as const) {
      expect({ table, column, any: run.records(table).some((r) => r[column] === null) }).toEqual({
        table,
        column,
        any: true,
      });
    }
  });

  it("el tráfico trae envíos repetidos, y los clientes personas repetidas escritas distinto", () => {
    const { visits, visitsAsLoaded } = run.manifest.totals.traffic;
    expect(visitsAsLoaded).toBeGreaterThan(visits);
    const hours = groupBy(run.records("trafico"), (t) => `${t.tienda}|${t.fecha}|${t.hora}`);
    let unique = 0;
    for (const [first] of hours.values()) unique += Number(first?.visitas ?? 0);
    expect(unique).toBe(visits);
    const customers = run.records("clientes");
    const [original, twin] = [customers[23], customers[24]];
    expect(twin?.nombre).not.toBe(original?.nombre);
    expect(text(twin?.nombre).trim().toLowerCase()).toBe(text(original?.nombre).toLowerCase());
  });

  it("hay tipos que no calzan: códigos, medidas y horas escritas como texto", () => {
    expect(run.records("tiendas")[0]?.codigo).toBe("001");
    expect(run.records("dotacion")[0]?.codigo_tienda).toMatch(/^T-\d{3}$/);
    const worked = run.records("dotacion").map((d) => text(d.horas_trabajadas));
    expect(worked.some((w) => /^\d+$/.test(w))).toBe(true);
    expect(worked.some((w) => /^\d+,\d\d$/.test(w))).toBe(true);
    const sizes = new Set(run.records("variantes").map((v) => v.medida));
    expect(
      ["M", "M ", "s", "S", "6 mm", "12,5 mm"].filter((s) => sizes.has(s)).length,
    ).toBeGreaterThanOrEqual(5);
  });

  it("hay texto con caracteres especiales y una descripción vacía que no es nula", () => {
    const names = run
      .records("productos")
      .map((p) => text(p.nombre))
      .join("|");
    for (const odd of [
      '"',
      "'",
      ",",
      ";",
      "\n",
      "\t",
      "\\",
      "<b>",
      "&",
      "%",
      "_",
      "🚀",
      "庭",
      "ñ",
    ]) {
      expect(names).toContain(odd);
    }
    expect(names).toContain("=SUMA(1;1)");
    expect(run.records("productos").some((p) => p.descripcion === "")).toBe(true);
  });
});
