/**
 * The behavior particular to MySQL and MariaDB that the conformance suite does not look at: which
 * writes are rejected, the deadlines, the row cap, the types, the catalog with partial permissions
 * and the connection test. Against real servers (`TEST_MYSQL_URL`, `TEST_MARIADB_URL`).
 */
import {
  type ConnectorSession,
  type ExecutionLimits,
  type QueryParam,
  type ResultCursor,
  type Row,
  sourceErrorClass,
} from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { readCatalog } from "./catalog";
import {
  connectDriver,
  dispose,
  ownQuery,
  resolveEndpoint,
  serverInfo,
  settingsOf,
} from "./connection";
import { createMariadbConnector, createMysqlConnector } from "./connector";
import { RowFeed } from "./rows";
import { createTestDatabase, type TestDatabase, testContext } from "./testing/database";

const SERVERS = [
  ["mysql", "TEST_MYSQL_URL"],
  ["mariadb", "TEST_MARIADB_URL"],
] as const;

const readFields = RowFeed.prototype.fields;

const LIMITS: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 30_000 };

for (const [service, variable] of SERVERS) {
  serviceSuite(service, [variable], `conector sobre ${service}`, () => {
    const connector = service === "mariadb" ? createMariadbConnector() : createMysqlConnector();
    let db: TestDatabase;
    const open: ConnectorSession[] = [];

    beforeAll(async () => {
      db = await createTestDatabase(variable);
      const { admin } = db;
      await admin.query(
        "CREATE TABLE ventas (id INT PRIMARY KEY, monto DECIMAL(12,2)) ENGINE=InnoDB",
      );
      await admin.query("INSERT INTO ventas VALUES (1, 10.50), (2, 20.00)");
      await admin.query("CREATE TABLE notas (id INT) ENGINE=MyISAM");
      await admin.query("INSERT INTO notas VALUES (1)");
      await admin.query("CREATE TABLE numeros (n INT PRIMARY KEY, t TIMESTAMP NULL)");
      await admin.query("SET SESSION cte_max_recursion_depth = 100000").catch(() => {});
      await admin.query("SET SESSION max_recursive_iterations = 100000").catch(() => {});
      await admin.query(
        "INSERT INTO numeros WITH RECURSIVE s (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 20000) SELECT n, '2031-03-04 08:00:00' FROM s",
      );
      await admin.query("SET GLOBAL log_bin_trust_function_creators = 1").catch(() => {});
      await admin.query(
        "CREATE FUNCTION borra() RETURNS INT MODIFIES SQL DATA BEGIN DELETE FROM ventas; RETURN 1; END",
      );
      await admin.query(
        "CREATE FUNCTION cambia_zona() RETURNS INT DETERMINISTIC NO SQL BEGIN SET @@SESSION.time_zone = '+05:00'; RETURN 1; END",
      );
      await admin.query("CREATE PROCEDURE agrega() INSERT INTO ventas VALUES (9, 9)");
    });

    afterEach(async () => {
      await Promise.all(open.splice(0).map((session) => session.close()));
    });

    afterAll(async () => {
      await db?.drop();
    });

    const session = async (config = db.owner): Promise<ConnectorSession> => {
      const opened = await connector.open(config, testContext());
      open.push(opened);
      return opened;
    };

    const execute = (
      on: ConnectorSession,
      sql: string,
      params: readonly QueryParam[] = [],
      limits: ExecutionLimits = LIMITS,
      signal = new AbortController().signal,
    ): Promise<ResultCursor> => {
      if (!on.execute) throw new Error("no execute");
      return on.execute({ sql, params, limits }, { signal });
    };

    const rowsOf = async (cursor: ResultCursor): Promise<Row[]> => {
      const rows: Row[] = [];
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows.push(...batch);
      }
      await cursor.close();
      return rows;
    };

    const query = async (on: ConnectorSession, sql: string, limits = LIMITS): Promise<Row[]> =>
      rowsOf(await execute(on, sql, [], limits));

    /** The class of the error with which the query fails, on asking for it or on reading it. */
    const failureOf = async (on: ConnectorSession, sql: string): Promise<string | null> => {
      try {
        await query(on, sql);
      } catch (error) {
        return sourceErrorClass(error);
      }
      return "no error";
    };

    const untouched = async () => {
      const row = await db.one(
        "SELECT (SELECT COUNT(*) FROM ventas) AS v, (SELECT COUNT(*) FROM notas) AS n, (SELECT COUNT(*) FROM numeros) AS m",
      );
      return [Number(row.v), Number(row.n), Number(row.m)];
    };

    describe("solo lectura, con una cuenta que puede escribir", () => {
      const writes = [
        "INSERT INTO ventas VALUES (3, 1)",
        "UPDATE ventas SET monto = 0",
        "DELETE FROM ventas",
        "DELETE FROM notas",
        "REPLACE INTO ventas VALUES (1, 1)",
        "TRUNCATE TABLE ventas",
        "DROP TABLE ventas",
        "CREATE TABLE otra (a INT)",
        "CREATE TEMPORARY TABLE otra (a INT)",
        "ALTER TABLE ventas ADD COLUMN x INT",
        "RENAME TABLE ventas TO otra",
        "OPTIMIZE TABLE ventas",
        "ANALYZE TABLE ventas",
        "REPAIR TABLE notas",
        "CHECK TABLE ventas",
        "CALL agrega()",
        "SELECT borra()",
        "SELECT * FROM ventas FOR UPDATE",
        "SELECT * FROM ventas INTO OUTFILE '/tmp/mxt'",
        "LOAD DATA INFILE '/tmp/mxt' INTO TABLE ventas",
        "SET SESSION TRANSACTION READ WRITE",
        "SET @a = 1",
        "COMMIT",
        "/*! DELETE FROM ventas */",
        "-- nota\n DELETE FROM ventas",
        "WITH a AS (SELECT 1 AS id) DELETE FROM ventas WHERE id IN (SELECT id FROM a)",
      ];

      it.each(writes)("rechaza %s", async (sql) => {
        const on = await session();
        // Each server names what it does not understand differently; what matters is that it does
        // not run.
        expect(["permission", "syntax"]).toContain(await failureOf(on, sql));
        expect(await untouched()).toEqual([2, 1, 20000]);
        // The session keeps working.
        expect(await query(on, "SELECT COUNT(*) FROM ventas")).toEqual([[2]]);
      });

      it("una escritura bien escrita es falta de permiso", async () => {
        const on = await session();
        expect(await failureOf(on, "DELETE FROM ventas")).toBe("permission");
        expect(await failureOf(on, "SELECT borra()")).toBe("permission");
      });

      it("rechaza lo que MariaDB sí ejecutaría", async () => {
        const on = await session();
        // MySQL does not know most of them and says so as a syntax error; none gets to run.
        const rejections = db.mariadb ? ["permission"] : ["permission", "syntax"];
        for (const sql of [
          "ANALYZE DELETE FROM ventas",
          "ANALYZE FORMAT=JSON DELETE FROM notas",
          "DELETE FROM ventas WHERE id = 1 RETURNING *",
          "SET STATEMENT tx_read_only = 0 FOR OPTIMIZE TABLE ventas",
          "SET STATEMENT max_statement_time = 0 FOR SELECT 1",
          "CACHE INDEX notas IN default",
        ]) {
          expect(rejections, sql).toContain(await failureOf(on, sql));
        }
        expect(await untouched()).toEqual([2, 1, 20000]);
      });

      it("deja pasar las lecturas", async () => {
        const on = await session(db.reader);
        expect(await query(on, "(SELECT 1) UNION (SELECT 2)")).toEqual([[1], [2]]);
        expect(await query(on, "WITH a AS (SELECT 3 AS n) SELECT n FROM a")).toEqual([[3]]);
        expect(await query(on, "/* nota */ select 4")).toEqual([[4]]);
        expect((await query(on, "SHOW TABLES")).length).toBeGreaterThan(0);
      });

      it("no lee archivos del servidor, aunque la cuenta tenga permiso para hacerlo", async () => {
        const { config } = await db.account("SELECT ON {db}.*", "FILE ON *.*");
        const on = await session(config);
        for (const sql of [
          "SELECT LOAD_FILE('/etc/passwd')",
          "select `load_file`('/etc/passwd') as x",
          "SELECT id, Load_File ('/etc/passwd') FROM ventas",
          "(SELECT /*!load_file*/('/etc/passwd'))",
        ]) {
          expect(await failureOf(on, sql), sql).toBe("syntax");
        }
        expect(await query(on, "SELECT COUNT(*) FROM ventas")).toEqual([[2]]);
      });

      it("suelta los candados con nombre que tomó una consulta", async () => {
        const on = await session();
        await query(on, "SELECT GET_LOCK('mxt_candado', 0)");
        const row = await db.one("SELECT IS_FREE_LOCK('mxt_candado') AS libre");
        expect(Number(row.libre)).toBe(1);
      });
    });

    describe("los ajustes con que se escriben los valores", () => {
      it("un instante sale en UTC, tenga el servidor la zona que tenga", async () => {
        const on = await session();
        expect(await query(on, "SELECT t FROM numeros WHERE n = 1")).toEqual([
          ["2031-03-04T08:00:00Z"],
        ]);
      });

      it("una función que cambia la zona horaria hace fallar el resultado", async () => {
        const on = await session();
        expect(await failureOf(on, "SELECT cambia_zona(), t FROM numeros WHERE n < 3")).toBe(
          "syntax",
        );
        // The next query goes back to UTC.
        expect(await query(on, "SELECT t FROM numeros WHERE n = 1")).toEqual([
          ["2031-03-04T08:00:00Z"],
        ]);
      });

      it("rechaza la indicación SET_VAR, que cambia la zona sin dejar rastro", async () => {
        const on = await session();
        const sql = "SELECT /*+ SET_VAR(time_zone = '+03:00') */ t FROM numeros WHERE n = 1";
        expect(await failureOf(on, sql)).toBe("syntax");
      });
    });

    describe("tope de filas, plazos y cancelación", () => {
      it("con menos filas pedidas que las que hay, entrega las pedidas y sigue sirviendo", async () => {
        const on = await session();
        for (const maxRows of [1, 1500]) {
          const rows = await query(on, "SELECT n, t FROM numeros ORDER BY n", {
            ...LIMITS,
            maxRows,
          });
          expect(rows.length).toBe(maxRows);
        }
        expect(await query(on, "SELECT COUNT(*) FROM ventas")).toEqual([[2]]);
      });

      it("corta en el tope aunque la cuenta no pueda abrir otra conexión para pedirlo", async () => {
        const { user, config } = await db.account("SELECT ON {db}.*");
        await db.admin.query(`ALTER USER '${user}'@'%' WITH MAX_USER_CONNECTIONS 1`);
        const on = await session(config);
        const [[id] = []] = await query(on, "SELECT CONNECTION_ID()");
        const rows = await query(on, "SELECT a.n, b.n FROM numeros a JOIN numeros b ON b.n <= 10", {
          ...LIMITS,
          maxRows: 5,
        });
        expect(rows.length).toBe(5);
        // The same connection, which keeps working.
        expect(await query(on, "SELECT CONNECTION_ID()")).toEqual([[id]]);
      });

      it("entrega todas las filas aunque quien lee vaya más lento que la fuente", async () => {
        const on = await session();
        const cursor = await execute(on, "SELECT n FROM numeros ORDER BY n", [], {
          ...LIMITS,
          maxBatchRows: 700,
        });
        let seen = 0;
        for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
          for (const row of batch) expect(row[0]).toBe(++seen);
          // Whoever reads falls one turn behind per batch: the source keeps sending meanwhile.
          await new Promise((resolve) => setImmediate(resolve));
        }
        await cursor.close();
        expect(seen).toBe(20000);
      });

      it("soltar un resultado a medias deja la sesión libre", async () => {
        const on = await session();
        const cursor = await execute(on, "SELECT n FROM numeros", [], {
          ...LIMITS,
          maxBatchRows: 10,
        });
        await cursor.next();
        await cursor.close();
        expect(await query(on, "SELECT COUNT(*) FROM ventas")).toEqual([[2]]);
      });

      const running = async () => {
        const row = await db.one(
          `SELECT COUNT(*) AS n FROM information_schema.processlist WHERE db = '${db.name}' AND command <> 'Sleep' AND info LIKE '%SLEEP(%' AND info NOT LIKE '%processlist%'`,
        );
        return Number(row.n);
      };

      /**
       * It asks until the server shows what is asked. Without a deadline of its own: the test cap
       * cuts it, which is less than what the slow queries below last.
       */
      const untilRunning = async (count: number): Promise<void> => {
        while ((await running()) !== count);
      };

      it.each([
        ["una sola fila", "SELECT SLEEP(20) AS s"],
        ["varias filas", "SELECT n, SLEEP(0.05) AS s FROM numeros"],
        // The hint lengthens the server's deadline; the session's cuts just the same.
        [
          "una indicación que alarga el plazo",
          "SELECT /*+ MAX_EXECUTION_TIME(100000000) */ n, SLEEP(0.05) AS s FROM numeros",
        ],
      ])("pasado el plazo corta en la fuente (%s)", async (_, sql) => {
        const on = await session();
        await expect(query(on, sql, { ...LIMITS, timeoutMs: 700 })).rejects.toSatisfy(
          (error) => sourceErrorClass(error) === "timeout",
        );
        await untilRunning(0);
        expect(await query(on, "SELECT 1")).toEqual([[1]]);
      });

      it("cancelar corta en la fuente y deja la sesión usable", async () => {
        const on = await session();
        const controller = new AbortController();
        const cancelled = expect(
          execute(on, "SELECT SLEEP(20) AS s", [], LIMITS, controller.signal).then(rowsOf),
        ).rejects.toThrow("basta");
        // It is cancelled when the server is already running it.
        await untilRunning(1);
        controller.abort(new Error("basta"));
        await cancelled;
        await untilRunning(0);
        expect(await query(on, "SELECT 1")).toEqual([[1]]);
      });

      it("cerrar la sesión con una consulta en curso la corta en la fuente", async () => {
        const on = await session();
        const cut = expect(query(on, "SELECT SLEEP(20) AS s")).rejects.toThrow("session is closed");
        await untilRunning(1);
        await on.close();
        await cut;
        await untilRunning(0);
      });

      it("cerrar con un resultado a medio leer corta lo que se está leyendo", async () => {
        const on = await session();
        // The first rows come out at once and the rest little by little: the result stays open.
        const cursor = await execute(
          on,
          "SELECT n, IF(n > 3000, SLEEP(0.05), 0) AS s FROM numeros ORDER BY n",
          [],
          { ...LIMITS, maxBatchRows: 20_000 },
        );
        const cut = expect(cursor.next()).rejects.toThrow("session is closed");
        await untilRunning(1);
        await on.close();
        await cut;
        await untilRunning(0);
      });

      // The turns of the task queue go through all the gaps between the columns arriving and the
      // result being delivered.
      it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
        "cerrar justo cuando llegan las columnas termina de cerrar (%i vueltas después)",
        async (turns) => {
          const on = await session();
          let closing: Promise<void> | undefined;
          const spy = vi.spyOn(RowFeed.prototype, "fields").mockImplementation(async function (
            this: RowFeed,
          ) {
            const fields = await readFields.call(this);
            let left = turns;
            const later = () => {
              if (left-- > 0) queueMicrotask(later);
              else closing = on.close();
            };
            later();
            return fields;
          });
          // Also if the test is cut by the cap: the spy cannot move on to the next one.
          onTestFinished(() => spy.mockRestore());
          const cursor = await execute(on, "SELECT 1 AS n UNION ALL SELECT 2").catch(
            () => undefined,
          );
          while (closing === undefined) await Promise.resolve();
          await closing;
          await cursor?.close();
          await expect(query(on, "SELECT 1")).rejects.toThrow("session is closed");
        },
      );

      it("cerrar mientras se abre una conexión nueva no la deja suelta", async () => {
        const { user, config } = await db.account("SELECT ON {db}.*");
        const connections = async () => {
          const row = await db.one(
            `SELECT COUNT(*) AS n FROM information_schema.processlist WHERE user = '${user}'`,
          );
          return Number(row.n);
        };
        const on = await session(config);
        // The expired deadline leaves the session without a connection: the next call opens
        // another.
        await expect(
          query(on, "SELECT SLEEP(20) AS s", { ...LIMITS, timeoutMs: 200 }),
        ).rejects.toSatisfy((error) => sourceErrorClass(error) === "timeout");
        const cut = expect(query(on, "SELECT 1")).rejects.toThrow("session is closed");
        await on.close();
        await cut;
        // The server takes a while to remove a closed connection from the list: the test has its
        // cap.
        while ((await connections()) !== 0);
      });

      it("si el servidor cierra la conexión, la consulta siguiente abre otra", async () => {
        const on = await session();
        const [[id] = []] = await query(on, "SELECT CONNECTION_ID()");
        await db.admin.query(`KILL ${Number(id)}`);
        // The next request can go out before the cut reaches here: then it fails as unavailable,
        // and the one after already uses a new connection.
        const first = await query(on, "SELECT 1").then(() => "answered", sourceErrorClass);
        expect(["answered", "unavailable"]).toContain(first);
        const [[next] = []] = await query(on, "SELECT CONNECTION_ID()");
        expect(next).not.toBe(id);
      });
    });

    describe("un servidor con un tope de filas global", () => {
      it("no recorta el catálogo ni lo que se pregunta al conectar", async () => {
        const settings = settingsOf(db.owner);
        const endpoint = await resolveEndpoint(settings, testContext());
        const connection = await connectDriver(settings, endpoint, new AbortController().signal);
        try {
          // The connection is born with the global cap; here it is set on it alone.
          await ownQuery(connection, "SET SESSION sql_select_limit = 0");
          const info = await serverInfo(connection);
          const catalog = await readCatalog(connection, 100, info.mariadb);
          const numeros = catalog.resources.find((resource) => resource.path[1] === "numeros");
          expect(numeros?.columns?.map((column) => column.name)).toEqual(["n", "t"]);
          expect(catalog.truncated).toBe(false);
        } finally {
          dispose(connection);
        }
      });
    });

    describe("tipos", () => {
      beforeAll(async () => {
        await db.admin.query(`CREATE TABLE tipos (
          chico TINYINT(1), bit1 BIT(1), bits BIT(10), grande BIGINT UNSIGNED,
          corto FLOAT, duracion TIME(3), anio YEAR, opcion ENUM('a','b'), varias SET('x','y'),
          punto POINT, crudo VARBINARY(4), texto_latin VARCHAR(10) CHARACTER SET latin1,
          doc JSON, dia DATE, hora DATETIME(6))`);
        await db.admin.query("SET SESSION sql_mode = ''");
        await db.admin.query(
          `INSERT INTO tipos VALUES (5, b'1', b'1010101010', 18446744073709551615, 1.1, '-838:59:59.000',
            2031, 'b', 'x,y', ST_GeomFromText('POINT(1 2)'), x'00ff', 'ñandú', '{"a":[1,null]}',
            '0000-00-00', '0000-00-00 00:00:00')`,
        );
      });

      it("cada tipo de la fuente llega en su tipo común, sin perder nada", async () => {
        const on = await session(db.reader);
        const cursor = await execute(on, "SELECT * FROM tipos");
        expect(cursor.columns.map((c) => c.type)).toEqual([
          "integer",
          "boolean",
          "binary",
          "integer",
          "float",
          "text",
          "integer",
          "text",
          "text",
          "binary",
          "binary",
          "text",
          "json",
          "date",
          "datetime",
        ]);
        const [row = []] = await rowsOf(cursor);
        expect(row.slice(0, 9)).toEqual([
          5,
          true,
          "Aqo=",
          "18446744073709551615",
          1.1,
          "-838:59:59.000",
          2031,
          "b",
          "x,y",
        ]);
        expect(typeof row[9]).toBe("string");
        // Zero dates are not dates: they arrive null.
        expect(row.slice(10)).toEqual(["AP8=", "ñandú", { a: [1, null] }, null, null]);
      });

      it("el catálogo dice los mismos tipos que el resultado", async () => {
        const on = await session(db.reader);
        const cursor = await execute(on, "SELECT * FROM tipos");
        const types = cursor.columns.map((column) => [column.name, column.type]);
        await cursor.close();
        const catalog = await on.introspect?.(
          { maxResources: 100 },
          { signal: AbortSignal.timeout(5000) },
        );
        const table = catalog?.resources.find((resource) => resource.path[1] === "tipos");
        expect(table?.columns?.map((column) => [column.name, column.type])).toEqual(types);
      });

      it.each([
        ["decimal", "1234567890123456789012345678901234567.5"],
        ["decimal", "0.1234567890123456789012345678901"],
        ["integer", "1".repeat(66)],
      ] as const)("rechaza un %s que la fuente recortaría (%s)", async (type, value) => {
        const on = await session(db.reader);
        const error = await execute(on, `SELECT CAST(? AS DECIMAL(65,30))`, [
          { name: "p1", type, value },
        ]).then(rowsOf, (thrown: unknown) => thrown);
        expect(sourceErrorClass(error)).toBe("syntax");
      });
    });

    describe("catálogo y prueba de conexión con permisos a medias", () => {
      it("lista solo las tablas y las columnas que la cuenta puede leer", async () => {
        await db.admin.query("CREATE VIEW ventas_vista AS SELECT id FROM ventas");
        const { config } = await db.account("SELECT (id) ON {db}.ventas");
        const on = await session(config);
        const catalog = await on.introspect?.(
          { maxResources: 100 },
          { signal: AbortSignal.timeout(5000) },
        );
        expect(catalog?.resources.map((r) => [r.path[1], r.columns?.map((c) => c.name)])).toEqual([
          ["ventas", ["id"]],
        ]);
      });

      it("advierte que puede escribir, también si el permiso es de una columna", async () => {
        const { config } = await db.account("SELECT ON {db}.*", "UPDATE (monto) ON {db}.ventas");
        const report = await connector.test(config, testContext());
        expect(report).toMatchObject({ ok: true, writeAccess: "detected" });
        expect(report.sourceVersion).toMatch(db.mariadb ? /^MariaDB \d/ : /^MySQL \d/);
      });

      it("una cuenta que solo lee no se advierte", async () => {
        const report = await connector.test(db.reader, testContext());
        expect(report).toMatchObject({ ok: true, writeAccess: "not_detected" });
      });

      it("un rol que no está activo deja la escritura sin saber", async () => {
        const { user, config } = await db.account("SELECT ON {db}.*");
        const role = `mxt_rol_${db.name.slice(4)}`;
        await db.admin.query(`CREATE ROLE ${role}`);
        try {
          await db.admin.query(`GRANT INSERT ON ${db.name}.ventas TO ${role}`);
          await db.admin.query(`GRANT ${role} TO '${user}'@'%'`);
          const report = await connector.test(config, testContext());
          expect(report).toMatchObject({ ok: true, writeAccess: "unknown" });
        } finally {
          await db.admin.query(`DROP ROLE ${role}`);
        }
      });

      it("una base que la cuenta no puede usar es falta de permiso de lectura", async () => {
        const report = await connector.test({ ...db.reader, database: "mysql" }, testContext());
        expect(report.steps.at(-1)).toMatchObject({
          step: "read",
          status: "failed",
          error: { errorClass: "permission" },
        });
      });

      it("un servidor del otro tipo: la prueba lo avisa y la conexión no abre", async () => {
        const other = db.mariadb ? createMysqlConnector() : createMariadbConnector();
        const notice = db.mariadb ? /es MariaDB:.*is MariaDB:/ : /no es MariaDB:.*is not MariaDB:/;
        const report = await other.test(db.reader, testContext());
        expect(report.ok).toBe(false);
        expect(report.steps.at(-1)).toMatchObject({
          step: "read",
          status: "failed",
          error: { errorClass: "configuration", sourceMessage: expect.stringMatching(notice) },
        });
        expect(report.sourceVersion).toMatch(db.mariadb ? /^MariaDB \d/ : /^MySQL \d/);
        await expect(other.open(db.reader, testContext())).rejects.toSatisfy(
          (error) => sourceErrorClass(error) === "configuration",
        );
      });
    });
  });
}
