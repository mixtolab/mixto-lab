/** Sales abroad: what it brings on purpose, and that its answers come from the rows. */
import { beforeAll, describe, expect, it } from "vitest";
import { BASE_CURRENCY, CURRENCIES, SITES, UNKNOWN_SITE_CODE } from "./international";
import { scaled } from "./international-totals";
import { tallyOf } from "./testing/international";
import { type Run, runInMemory, SHORT_CONFIG, type TableRecord, TEST_CONFIG } from "./testing/run";

let run: Run;
let orders: readonly TableRecord[];
beforeAll(async () => {
  run = await runInMemory(TEST_CONFIG);
  orders = run.records("pedidos_exterior");
}, 60_000);

const siteOf = (order: TableRecord) =>
  SITES.find((site) => site.code === String(order.sucursal_codigo).trim().toUpperCase());

describe("venta en el exterior", () => {
  it("las respuestas anunciadas salen de las filas entregadas, en cualquier orden", () => {
    const reversed = <T>(items: readonly T[]): T[] => [...items].reverse();
    const totals = tallyOf(
      {
        sucursales_exterior: reversed(run.records("sucursales_exterior")),
        tipos_cambio: reversed(run.records("tipos_cambio")),
        productos: run.records("productos"),
        pedidos_exterior: reversed(orders),
      },
      2,
    );
    expect(totals).toEqual(run.manifest.totals.international);
    expect(totals.orders).toBe(orders.length);
  });

  it("el día local no es el día UTC, y agrupar por el de UTC cambia las cifras", () => {
    const { international } = run.manifest.totals;
    expect(international.ordersOnAnotherUtcDate).toBeGreaterThan(orders.length / 10);
    expect(international.byUtcMonth).not.toEqual(international.byLocalMonth);
  });

  it("la sucursal austral adelanta su hora en su verano, que cruza el cambio de año", () => {
    const offsets = new Map<string, Set<number>>();
    for (const order of orders.filter((o) => o.sucursal_codigo === "EX-03")) {
      const instant = Date.parse(String(order.vendido_en));
      const day = Date.parse(`${String(order.fecha_local)}T00:00:00Z`);
      const offsetHours =
        (((Number(order.hora_local) - new Date(instant).getUTCHours()) % 24) + 24) % 24;
      const month = String(order.fecha_local).slice(5, 7);
      expect(Math.abs(day - instant)).toBeLessThan(2 * 86_400_000);
      offsets.set(month, (offsets.get(month) ?? new Set()).add(offsetHours));
    }
    expect([...(offsets.get("01") ?? [])]).toEqual([21]);
    expect([...(offsets.get("07") ?? [])]).toEqual([20]);
  });

  it("hay códigos escritos distinto, uno que no existe, productos que no calzan y nulos", () => {
    const { international } = run.manifest.totals;
    for (const count of [
      international.irregularSiteCodes,
      international.unknownSite,
      international.withoutCurrency,
      international.withoutProduct,
      international.unknownProduct,
    ]) {
      expect(count).toBeGreaterThan(0);
    }
    expect(orders.filter((o) => o.sucursal_codigo === UNKNOWN_SITE_CODE)).toHaveLength(
      international.unknownSite,
    );
    // Without a noted currency there is always a branch that says it.
    expect(orders.filter((o) => o.moneda === null).every((o) => siteOf(o) !== undefined)).toBe(
      true,
    );
    expect(orders.some((o) => Number(o.unidades) < 0)).toBe(true);
  });

  // The tests that follow do not use the generator rules: they look at what the delivered tables
  // say about themselves and demand that the orders match.
  const declared = (table: "sucursales_exterior" | "productos" | "monedas", code: unknown) =>
    run.records(table).find((row) => row.codigo === code);
  const declaredSite = (order: TableRecord) =>
    declared("sucursales_exterior", String(order.sucursal_codigo).trim().toUpperCase());

  it("el día y la hora locales son el instante corrido por el desfase de su sucursal", () => {
    const wrong = orders.filter((order) => {
      const site = declaredSite(order);
      if (site === undefined) return false;
      const month = Number(String(order.fecha_local).slice(5, 7));
      const standard = Number(site.desfase_minutos);
      const summer = site.desfase_verano_minutos;
      // The only one with daylight saving has it from September to April; in the two months in
      // which it changes either of the two is valid.
      let offsets = [standard];
      if (summer !== null) {
        if (month === 4 || month === 9) offsets = [standard, Number(summer)];
        else if (month > 9 || month < 4) offsets = [Number(summer)];
      }
      return !offsets.some((offset) => {
        const local = new Date(Date.parse(String(order.vendido_en)) + offset * 60_000);
        return (
          local.toISOString().slice(0, 10) === order.fecha_local &&
          local.getUTCHours() === order.hora_local
        );
      });
    });
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  it("cada pedido calza con las tablas: moneda, decimales, signo y precio del producto", () => {
    expect(
      Object.fromEntries(run.records("monedas").map((row) => [row.codigo, row.decimales])),
    ).toEqual({ [BASE_CURRENCY]: 2, XQB: 0, XCC: 3, XDD: 2 });
    const rateOn = (currency: unknown, date: string): number =>
      currency === BASE_CURRENCY
        ? 1
        : Number(
            run
              .records("tipos_cambio")
              .filter((row) => row.moneda === currency && String(row.fecha) <= date)
              .at(-1)?.por_unidad,
          );
    for (const order of orders) {
      const site = declaredSite(order);
      if (site !== undefined && order.moneda !== null) expect(order.moneda).toBe(site.moneda);
      expect(Math.sign(Number(order.importe))).toBe(Math.sign(Number(order.unidades)));
    }
    // The unit price, converted to the base currency, hovers around the list price: a decimals or
    // currency error moves it away ten times or more.
    const priced = orders.filter((order) => declared("productos", order.producto_codigo));
    for (const order of priced.filter((_, i) => i % 50 === 0)) {
      const currency = order.moneda ?? declaredSite(order)?.moneda;
      const unit = Number(order.importe) / Number(order.unidades);
      const ratio =
        (unit * rateOn(currency, String(order.fecha_local))) /
        Number(declared("productos", order.producto_codigo)?.precio_lista);
      expect(ratio, String(order.pedido_id)).toBeGreaterThan(0.5);
      expect(ratio, String(order.pedido_id)).toBeLessThan(2);
    }
  });

  it("faltan tipos de cambio en fines de semana y la moneda base no tiene ninguno", () => {
    const rates = run.records("tipos_cambio");
    const withRate = new Set(rates.map((r) => `${r.moneda} ${r.fecha}`));
    expect(rates.some((r) => r.moneda === BASE_CURRENCY)).toBe(false);
    const orphan = orders.filter(
      (o) => o.moneda !== null && !withRate.has(`${o.moneda} ${o.fecha_local}`),
    );
    expect(orphan.filter((o) => o.moneda !== BASE_CURRENCY).length).toBeGreaterThan(0);
    // And they change over time.
    expect(
      new Set(rates.filter((r) => r.moneda === "XCC").map((r) => r.por_unidad)).size,
    ).toBeGreaterThan(100);
  });

  it("ninguna moneda inventada usa un código de la serie X que ya esté asignado", () => {
    // ISO 4217, looked at on 26-Dec-2026: shared currencies, units of account, metals and tests.
    const assigned =
      "XAD XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XEU XFO XFU XOF XPD XPF XPT XRE XSU XTS XUA XXX";
    for (const { code } of CURRENCIES) {
      expect(code).toMatch(/^X[A-Z]{2}$/);
      expect(assigned.split(" ")).not.toContain(code);
    }
  });

  it("cada moneda lleva sus decimales", () => {
    const shape: Record<string, RegExp> = {
      XQB: /^-?\d+$/,
      XCC: /^-?\d+\.\d{3}$/,
      XDD: /^-?\d+\.\d{2}$/,
      [BASE_CURRENCY]: /^-?\d+\.\d{2}$/,
    };
    for (const order of orders) {
      const currency = String(order.moneda ?? siteOf(order)?.currency);
      expect(String(order.importe)).toMatch(shape[currency] ?? /^$/);
    }
  });

  it("un corte posterior trae los mismos pedidos y tipos, y suma los que llegaron", async () => {
    const before = await runInMemory(SHORT_CONFIG);
    const after = await runInMemory({ ...SHORT_CONFIG, cutoff: "2026-10-09T14:30:00Z" });
    for (const table of ["pedidos_exterior", "tipos_cambio"] as const) {
      const later = new Set(after.rows(table).map((row) => JSON.stringify(row)));
      const missing = before.rows(table).filter((row) => !later.has(JSON.stringify(row)));
      expect(missing, table).toEqual([]);
      expect(after.rows(table).length).toBeGreaterThan(before.rows(table).length);
    }
    const cutoff = Date.parse(SHORT_CONFIG.cutoff);
    expect(
      before.records("pedidos_exterior").every((o) => Date.parse(String(o.cargado_en)) <= cutoff),
    ).toBe(true);
  }, 30_000);

  it("un importe que no cabe en los decimales de su moneda se rechaza, no se redondea", () => {
    expect(scaled("12.50", 2)).toBe(1250);
    expect(scaled(12.5, 3)).toBe(12_500);
    expect(scaled("-0.00", 2)).toBe(0);
    expect(() => scaled("12.505", 2)).toThrow("No es un importe");
    expect(() => scaled(null, 2)).toThrow("No es un importe");
  });
});
