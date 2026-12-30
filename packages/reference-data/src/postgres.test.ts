/**
 * Parity: the totals the generator announces against direct queries to what was loaded. And the
 * loader: either everything stays or nothing does, and it never writes over a schema that already
 * exists.
 */
import { serviceSuite } from "@mixto/connectors/testing/services";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MANIFEST_VERSION, type Manifest } from "./generate";
import { loadIntoPostgres, MANIFEST_TABLE } from "./postgres-sink";
import { TABLE_NAMES } from "./schema";
import { SHORT_CONFIG, TEST_CONFIG } from "./testing/run";
import type { SalesMeasures } from "./totals";

const SCHEMA = "referencia";
const MEASURES = `
  count(*)::int as lines, sum(l.unidades)::int as units, sum(l.importe_neto)::text as net,
  sum(l.descuento_linea)::text as "lineDiscount", sum(l.descuento_boleta)::text as "ticketDiscount"`;

serviceSuite("postgres", ["TEST_DATABASE_URL"], "carga en Postgres", () => {
  let database: TestDatabase;
  let client: Client;
  let manifest: Manifest;

  beforeAll(async () => {
    database = await createTestDatabase();
    manifest = await loadIntoPostgres(TEST_CONFIG, {
      connectionString: database.url,
      schema: SCHEMA,
    });
    client = new Client({ connectionString: database.url, query_timeout: 30_000 });
    await client.connect();
    await client.query(`set search_path to ${SCHEMA}`);
  }, 180_000);

  afterAll(async () => {
    await client?.end();
    await database?.drop();
  });

  /** The sales totals grouped by an expression, with whatever joins are needed. */
  async function salesBy(key: string, joins = ""): Promise<Record<string, SalesMeasures>> {
    const result = await client.query(
      `select ${key} as key, ${MEASURES} from venta_lineas l ${joins} group by 1`,
    );
    return Object.fromEntries(result.rows.map(({ key: name, ...measures }) => [name, measures]));
  }

  const one = async (query: string): Promise<unknown> => (await client.query(query)).rows[0];

  describe("la venta en el exterior, calculada en SQL", () => {
    // The rule of `international-totals.ts` written again, in the database: last exchange rate with
    // a date equal to or before the local day, and the branch by its normalized code.
    const CONVERTED = `
      with pedidos as (
        select p.*, coalesce(p.moneda, s.moneda) as moneda_del_pedido, s.sucursal_id,
               to_char(p.vendido_en at time zone 'UTC', 'YYYY-MM-DD') as dia_utc
        from pedidos_exterior p
        left join sucursales_exterior s on s.codigo = upper(btrim(p.sucursal_codigo))
      ), convertidos as (
        select p.*, round(
          p.importe * case when p.moneda_del_pedido = 'XAA' then 1 else t.por_unidad end, 2
        ) as base
        from pedidos p
        left join lateral (
          select c.por_unidad from tipos_cambio c
          where c.moneda = p.moneda_del_pedido and c.fecha <= p.fecha_local
          order by c.fecha desc limit 1
        ) t on true
      )`;

    const grouped = async (key: string, columns: string) => {
      const result = await client.query(
        `${CONVERTED} select ${key} as key, ${columns} from convertidos group by 1`,
      );
      return Object.fromEntries(result.rows.map(({ key: name, ...rest }) => [name, rest]));
    };
    const MONTH = `count(*)::int as orders, sum(base)::text as "baseAmount"`;

    it("por moneda, con sus propios decimales y en la moneda base", async () => {
      expect(
        await grouped(
          "moneda_del_pedido",
          `count(*)::int as orders, sum(unidades)::int as units, sum(importe)::text as amount,
           sum(base)::text as "baseAmount"`,
        ),
      ).toEqual(manifest.totals.international.byCurrency);
    });

    it("el total de todos los pedidos", async () => {
      const total = await one(`${CONVERTED}
        select count(*)::int as orders, sum(unidades)::int as units, sum(base)::text as "baseAmount"
        from convertidos`);
      expect(manifest.totals.international).toMatchObject(total as object);
    });

    it("por mes del día local y por mes del día UTC, que no dan lo mismo", async () => {
      const local = await grouped("to_char(fecha_local, 'YYYY-MM')", MONTH);
      const utc = await grouped("left(dia_utc, 7)", MONTH);
      expect(local).toEqual(manifest.totals.international.byLocalMonth);
      expect(utc).toEqual(manifest.totals.international.byUtcMonth);
    });

    it("cuenta lo que no calza y lo que viene nulo", async () => {
      const counts = await client.query(`${CONVERTED}
        select count(*) filter (where to_char(fecha_local, 'YYYY-MM-DD') <> dia_utc)::int
                 as "ordersOnAnotherUtcDate",
               count(*) filter (where sucursal_id is null)::int as "unknownSite",
               count(*) filter (where sucursal_id is not null
                 and sucursal_codigo <> upper(btrim(sucursal_codigo)))::int as "irregularSiteCodes",
               count(*) filter (where moneda is null)::int as "withoutCurrency",
               count(*) filter (where producto_codigo is null)::int as "withoutProduct",
               count(*) filter (where producto_codigo is not null and not exists (
                 select 1 from productos pr where pr.codigo = producto_codigo))::int
                 as "unknownProduct"
        from convertidos`);
      expect(manifest.totals.international).toMatchObject(counts.rows[0]);
    });

    it("una unión por dentro con el tipo de cambio del día pierde pedidos", async () => {
      const inner = await client.query(`select count(*)::int as orders from pedidos_exterior p
        join tipos_cambio t on t.moneda = p.moneda and t.fecha = p.fecha_local`);
      expect(inner.rows[0].orders).toBeLessThan(manifest.totals.international.orders * 0.7);
    });
  });

  describe("los totales anunciados son los de la consulta directa", () => {
    it("cada tabla tiene las filas que el manifiesto dice", async () => {
      const counted: Record<string, number> = {};
      for (const table of TABLE_NAMES) {
        const row = await client.query(`select count(*)::int as rows from "${table}"`);
        counted[table] = row.rows[0].rows;
      }
      expect(counted).toEqual(
        Object.fromEntries(TABLE_NAMES.map((name) => [name, manifest.tables[name].rows])),
      );
    });

    it("venta: el total, por tipo y por mes", async () => {
      expect(await salesBy("'total'")).toEqual({ total: manifest.totals.sales.all });
      expect(await salesBy("l.tipo")).toEqual(manifest.totals.sales.byKind);
      expect(await salesBy("to_char(l.fecha_negocio, 'YYYY-MM')")).toEqual(
        manifest.totals.sales.byMonth,
      );
      expect(await one("select count(*)::int as documents from ventas")).toEqual({
        documents: manifest.totals.sales.documents,
      });
    });

    it("venta: la suma de las cabeceras es la de las líneas", async () => {
      expect(await one("select sum(total)::text as net from ventas")).toEqual({
        net: manifest.totals.sales.all.net,
      });
    });

    it("venta: por canal, por marca y por año comercial, uniendo con sus tablas", async () => {
      expect(await salesBy("c.nombre", "join canales c using (canal_id)")).toEqual(
        manifest.totals.sales.byChannel,
      );
      expect(await salesBy("m.nombre", "join marcas m using (marca_id)")).toEqual(
        manifest.totals.sales.byBrand,
      );
      expect(
        await salesBy("d.anio_comercial::text", "join calendario d on d.fecha = l.fecha_negocio"),
      ).toEqual(manifest.totals.sales.byFiscalYear);
    });

    it("venta: por la cadena que la tienda tenía ese día", async () => {
      expect(
        await salesBy(
          "c.nombre",
          `join tiendas_cadena h on h.tienda_id = l.tienda_id
             and l.fecha_negocio >= h.desde and (h.hasta is null or l.fecha_negocio <= h.hasta)
           join cadenas c on c.cadena_id = h.cadena_id`,
        ),
      ).toEqual(manifest.totals.sales.byChain);
    });

    it("las otras fuentes: tráfico (con y sin repetidos), dotación, inventario y presupuesto", async () => {
      expect(
        await one(`select
          (select sum(visitas)::int from trafico) as "visitsAsLoaded",
          (select sum(v)::int from
            (select min(visitas) as v from trafico group by tienda, fecha, hora) u) as visits`),
      ).toEqual(manifest.totals.traffic);
      expect(await one(`select sum(personas)::int as "personHours" from dotacion`)).toEqual(
        manifest.totals.staffing,
      );
      expect(await one(`select sum(existencias)::int as "stockUnits" from inventario`)).toEqual(
        manifest.totals.inventory,
      );
      expect(await one("select sum(importe)::text as amount from presupuestos")).toEqual(
        manifest.totals.budgets,
      );
    });

    it("el manifiesto queda guardado junto a los datos, con su versión", async () => {
      const stored = await client.query(`select version, contenido from ${MANIFEST_TABLE}`);
      expect(stored.rows).toEqual([{ version: MANIFEST_VERSION, contenido: manifest }]);
    });

    it("los permisos de prueba filtran la venta por marca y por tienda, y sin permiso no sale nada", async () => {
      const seenBy = async (email: string): Promise<{ brands: number; stores: number }> =>
        (
          await client.query(
            `select count(distinct l.marca_id)::int as brands, count(distinct l.tienda_id)::int as stores
             from venta_lineas l join marcas m using (marca_id) join tiendas t using (tienda_id)
             where exists (select 1 from permisos_prueba p where p.correo = $1 and p.atributo = 'marca'
                             and p.valor in ('*', m.nombre))
               and exists (select 1 from permisos_prueba p where p.correo = $1 and p.atributo = 'tienda'
                             and p.valor in ('*', t.codigo))`,
            [email],
          )
        ).rows[0];
      expect(await seenBy("gerencia@ejemplo.test")).toEqual({ brands: 6, stores: 10 });
      expect(await seenBy("marca.una@ejemplo.test")).toEqual({ brands: 1, stores: 10 });
      expect(await seenBy("tienda.zona@ejemplo.test")).toEqual({ brands: 6, stores: 2 });
      expect(await seenBy("sin.permiso@ejemplo.test")).toEqual({ brands: 0, stores: 0 });
    });
  });

  describe("el cargador", () => {
    const schemas = async (name: string): Promise<number> =>
      (await client.query("select 1 from pg_namespace where nspname = $1", [name])).rowCount ?? 0;

    it("no escribe sobre un esquema que ya existe", async () => {
      await expect(
        loadIntoPostgres(SHORT_CONFIG, { connectionString: database.url, schema: SCHEMA }),
      ).rejects.toThrow("already exists");
      expect(await one("select count(*)::int as rows from ventas")).toEqual({
        rows: manifest.tables.ventas.rows,
      });
    }, 60_000);

    it("no se mete en un esquema ajeno, aunque ninguna tabla suya choque", async () => {
      await client.query("create schema ajeno");
      await client.query("create table ajeno.cosas (id int)");
      await expect(
        loadIntoPostgres(SHORT_CONFIG, { connectionString: database.url, schema: "ajeno" }),
      ).rejects.toThrow('schema "ajeno" already exists');
      const tables = await client.query(
        "select tablename from pg_tables where schemaname = 'ajeno'",
      );
      expect(tables.rows).toEqual([{ tablename: "cosas" }]);
    }, 60_000);

    it("una carga que falla al final no deja nada", async () => {
      await expect(
        loadIntoPostgres(SHORT_CONFIG, {
          connectionString: database.url,
          schema: "cortada",
          beforeCommit: async () => {
            throw new Error("se cortó");
          },
        }),
      ).rejects.toThrow("se cortó");
      expect(await schemas("cortada")).toBe(0);
    }, 60_000);

    it("de dos cargas al mismo esquema a la vez, la segunda espera a la primera y falla", async () => {
      let arrived: () => void = () => {};
      const ready = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const target = { connectionString: database.url, schema: "disputado" };
      const winner = loadIntoPostgres(SHORT_CONFIG, {
        ...target,
        beforeCommit: () => {
          arrived();
          return held;
        },
      });
      await ready;
      const second = loadIntoPostgres({ ...SHORT_CONFIG, seed: "otra" }, target).then(
        () => "cargó",
        (error: Error) => error.message,
      );
      try {
        // The second is stopped at a lock of the first, which has not committed yet.
        await vi.waitFor(
          async () => {
            const waiting = await client.query(
              `select 1 from pg_stat_activity where datname = current_database()
                 and wait_event_type = 'Lock' and query like 'create schema%'`,
            );
            expect(waiting.rowCount).toBe(1);
          },
          { timeout: 20_000, interval: 50 },
        );
      } finally {
        release();
      }
      const loaded = await winner;
      expect(await second).toMatch(/already exists|duplicate key/);
      const rows = await client.query("select contenido from disputado.manifiesto");
      expect(rows.rows).toEqual([{ contenido: loaded }]);
    }, 90_000);

    it("la espera de un candado tiene plazo", async () => {
      const holder = new Client({ connectionString: database.url, query_timeout: 30_000 });
      await holder.connect();
      try {
        await holder.query("begin");
        await holder.query("create schema retenido");
        await expect(
          loadIntoPostgres(SHORT_CONFIG, {
            connectionString: database.url,
            schema: "retenido",
            lockTimeoutMs: 200,
          }),
        ).rejects.toThrow("lock timeout");
      } finally {
        await holder.end();
      }
    }, 60_000);

    it("rechaza un nombre de esquema que no es un identificador simple", async () => {
      await expect(
        loadIntoPostgres(SHORT_CONFIG, {
          connectionString: database.url,
          schema: 'x"; drop schema referencia cascade; --',
        }),
      ).rejects.toThrow("solo minúsculas");
      expect(await schemas(SCHEMA)).toBe(1);
    });
  });
});
