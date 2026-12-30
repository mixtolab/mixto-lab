/**
 * The behavior particular to SQL Server that the conformance suite does not look at: which accounts
 * are rejected for being able to write, the catalog with partial permissions, the exact numbers,
 * the texts in a database with a code page, the deadlines and cancellation. Against a real server
 * (`TEST_SQLSERVER_URL`).
 */
import { randomUUID } from "node:crypto";
import {
  type ConnectorSession,
  type ExecutionLimits,
  type QueryParam,
  type Row,
  SourceError,
  sourceErrorClass,
  toSourceErrorData,
} from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DATABASE_PERMISSIONS_SQL, inDatabase, SERVER_PERMISSIONS_SQL } from "./access";
import { readCatalog } from "./catalog";
import { connectDriver, dispose, ownQuery } from "./connection";
import { createSqlServerConnector } from "./connector";
import { MAX_PARAMETERS } from "./manifest";
import { OWNED_KINDS } from "./owned";
import { readerAccountCommands } from "./refusal";
import { testContext } from "./testing/admin";
import { createTestDatabase, type TestConfig, type TestDatabase } from "./testing/database";

const LIMITS: ExecutionLimits = {
  maxRows: 10_000,
  maxBatchRows: 500,
  timeoutMs: 30_000,
};

/** Names that, unquoted, the server reads as something else on asking for a permission. */
const HOSTILE_NAMES = ["a.b", "c]d", "e[f", 'g"h', "i'j"];
const bracket = (name: string) => `[${name.replaceAll("]", "]]")}]`;
const HOSTILE_COLUMNS = HOSTILE_NAMES.map((name) => `${bracket(name)} int`).join(", ");

/** Account that only reads: the starting point of the others. */
const reads = (user: string) => [`ALTER ROLE db_datareader ADD MEMBER ${user}`];

serviceSuite("sqlserver", ["TEST_SQLSERVER_URL"], "conector de SQL Server", () => {
  const connector = createSqlServerConnector();
  let db: TestDatabase;
  let reader: TestConfig;
  const open: ConnectorSession[] = [];

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.sql(`CREATE TABLE raras (id int, ${HOSTILE_COLUMNS})`);
    await db.sql("CREATE TABLE numeros (n int PRIMARY KEY)");
    await db.sql(
      "INSERT INTO numeros SELECT TOP (5000) ROW_NUMBER() OVER (ORDER BY (SELECT 1)) FROM sys.all_objects a, sys.all_objects b",
    );
    reader = await db.account(reads);
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((session) => session.close()));
  });

  afterAll(async () => {
    await db?.drop();
  });

  const session = async (config: TestConfig = reader): Promise<ConnectorSession> => {
    const opened = await connector.open(config, testContext());
    open.push(opened);
    return opened;
  };

  const rowsOf = async (
    on: ConnectorSession,
    sql: string,
    params: readonly QueryParam[] = [],
    { limits = LIMITS, signal = new AbortController().signal } = {},
  ): Promise<Row[]> => {
    if (!on.execute) throw new Error("no execute");
    const cursor = await on.execute({ sql, params, limits }, { signal });
    const rows: Row[] = [];
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
    await cursor.close();
    return rows;
  };

  const failureOf = (work: Promise<unknown>): Promise<string | null> =>
    work.then(() => "no error", sourceErrorClass);

  describe("qué cuentas se usan", () => {
    it("usa una que solo lee, aunque pueda ver definiciones y ejecutar una función", async () => {
      await db.sql("CREATE FUNCTION dbo.doble(@n int) RETURNS int AS BEGIN RETURN @n * 2 END");
      const config = await db.account((user) => [
        ...reads(user),
        `GRANT VIEW DEFINITION TO ${user}`,
        `GRANT EXECUTE ON dbo.doble TO ${user}`,
      ]);
      expect(await rowsOf(await session(config), "SELECT dbo.doble(21) AS n")).toEqual([[42]]);
    });

    it.each(HOSTILE_NAMES)("rechaza la que puede cambiar la columna %s", async (column) => {
      const config = await db.account((user) => [
        ...reads(user),
        `GRANT UPDATE (${bracket(column)}) ON raras TO ${user}`,
      ]);
      expect(await failureOf(session(config))).toBe("permission");
    });

    const writers: readonly (readonly [string, (user: string) => readonly string[]])[] = [
      ["está en db_datawriter", (u) => [...reads(u), `ALTER ROLE db_datawriter ADD MEMBER ${u}`]],
      [
        "puede suplantar a un usuario",
        (u) => [
          ...reads(u),
          "CREATE USER otro WITHOUT LOGIN",
          `GRANT IMPERSONATE ON USER::otro TO ${u}`,
        ],
      ],
      [
        "puede alterar un rol, por uno suyo",
        (u) => [
          ...reads(u),
          "CREATE ROLE ayudantes",
          "CREATE ROLE jefes",
          `ALTER ROLE ayudantes ADD MEMBER ${u}`,
          "GRANT ALTER ON ROLE::jefes TO ayudantes",
        ],
      ],
      [
        "puede tomar un esquema",
        (u) => [
          ...reads(u),
          "EXEC (N'CREATE SCHEMA aparte')",
          `GRANT TAKE OWNERSHIP ON SCHEMA::aparte TO ${u}`,
        ],
      ],
      [
        "es dueña de un rol",
        (u) => [...reads(u), "CREATE ROLE propio", `ALTER AUTHORIZATION ON ROLE::propio TO ${u}`],
      ],
      [
        "es dueña de una tabla",
        (u) => [
          ...reads(u),
          "CREATE TABLE suya (id int)",
          `ALTER AUTHORIZATION ON OBJECT::suya TO ${u}`,
        ],
      ],
      [
        "puede ejecutar un procedimiento",
        (u) => [
          ...reads(u),
          "EXEC (N'CREATE PROCEDURE dbo.agrega AS INSERT INTO numeros VALUES (-1)')",
          `GRANT EXECUTE ON dbo.agrega TO ${u}`,
        ],
      ],
    ];

    it.each(writers)("rechaza la que %s", async (_, grants) => {
      const config = await db.account(grants);
      expect(await failureOf(session(config))).toBe("permission");
    });

    it("rechaza la dueña de un rol del servidor, aunque no sea miembro", async () => {
      const config = await db.account(reads);
      const role = bracket(`rol_de_${config.user}`);
      await db.server(`CREATE SERVER ROLE ${role} AUTHORIZATION ${bracket(config.user)}`);
      try {
        expect(await failureOf(session(config))).toBe("permission");
      } finally {
        await db.server(`DROP SERVER ROLE ${role}`);
      }
    });

    /** In a system database, where the account enters with a user that is deleted on finishing. */
    const system: readonly (readonly [string, string, (user: string) => readonly string[]])[] = [
      ["db_owner en msdb", "msdb", (u) => [`ALTER ROLE db_owner ADD MEMBER ${u}`]],
      [
        "quien crea tareas programadas en msdb",
        "msdb",
        (u) => [`ALTER ROLE SQLAgentUserRole ADD MEMBER ${u}`],
      ],
      ["db_owner en model", "model", (u) => [`ALTER ROLE db_owner ADD MEMBER ${u}`]],
      [
        "quien puede escribir en una tabla de tempdb",
        "tempdb",
        (u) => [`GRANT INSERT ON SCHEMA::dbo TO ${u}`],
      ],
      [
        "quien puede escribir en una tabla de master",
        "master",
        (u) => [`GRANT INSERT ON SCHEMA::dbo TO ${u}`],
      ],
    ];

    it.each(system)("rechaza la de %s", async (_, database, grants) => {
      const config = await db.account(reads);
      const user = bracket(config.user);
      // Without staying inside (`USE`): with someone in `model` the server cannot create databases, and
      // if another test asks for one, while it waits it does not let the server permissions be read.
      const inside = (sql: string) => db.server(inDatabase(database, sql));
      await inside(`CREATE USER ${user} FOR LOGIN ${user}`);
      try {
        for (const grant of grants(user)) await inside(grant);
        expect(await failureOf(session(config))).toBe("permission");
      } finally {
        await inside(`DROP USER ${user}`);
      }
    });

    it("rechaza la que puede suplantar a una entrada del servidor", async () => {
      const other = await db.account(reads);
      const config = await db.account(reads);
      const grant = `IMPERSONATE ON LOGIN::${bracket(other.user)}`;
      await db.server(`GRANT ${grant} TO ${bracket(config.user)}`);
      try {
        expect(await failureOf(session(config))).toBe("permission");
      } finally {
        // A login with permissions given on it cannot be deleted.
        await db.server(`REVOKE ${grant} FROM ${bracket(config.user)}`);
      }
    });

    it("rechaza la que escribe en otra base a la que entra", async () => {
      const other = await createTestDatabase();
      try {
        const config = await db.account(reads);
        const user = bracket(config.user);
        await other.sql(`CREATE USER ${user} FOR LOGIN ${user}`);
        await other.sql(`ALTER ROLE db_datawriter ADD MEMBER ${user}`);
        expect(await failureOf(session(config))).toBe("permission");
      } finally {
        await other.drop();
      }
    });
  });

  /**
   * A separate database: what is created here does not change what the accounts of the other tests
   * see.
   */
  describe("las cuentas a las que se les esconde algo del examen", () => {
    let hidden: TestDatabase;
    let next = 0;

    beforeAll(async () => {
      hidden = await createTestDatabase();
      await hidden.sql("CREATE TABLE pedidos (id int, monto int)");
      await hidden.sql("CREATE PROCEDURE dbo.borra AS DELETE FROM pedidos WHERE 1 = 0");
    });

    afterAll(async () => {
      await hidden?.drop();
    });

    /**
     * It is not queried with it, the warning says why, and the connection test says it is not known.
     */
    const expectUnverified = async (config: TestConfig, says: string): Promise<SourceError> => {
      const error = await session(config).then(
        () => null,
        (reason: unknown) => reason,
      );
      if (!(error instanceof SourceError)) throw new Error("the account was accepted");
      expect(error.errorClass).toBe("permission");
      expect(error.help?.text.es).toContain("No se puede comprobar si esta cuenta solo lee");
      expect(error.help?.text.es).toContain(says);
      // The connection test gives the same warning: on skipping the check, or before if nothing is
      // seen.
      const report = await connector.test(config, testContext());
      expect(report.writeAccess).toBe("unknown");
      const last = report.steps.at(-1);
      expect(last?.step).toBe(report.ok ? "write_check" : "read");
      expect(last?.status).toBe(report.ok ? "skipped" : "failed");
      expect(last?.error?.help).toEqual(error.help);
      return error;
    };

    /** What lets it write, and a command that proves it. */
    const writes = [
      [
        "una tabla",
        (u: string) => `GRANT INSERT ON pedidos TO ${u}`,
        "INSERT INTO pedidos SELECT 1, 1",
      ],
      [
        "una columna",
        (u: string) => `GRANT UPDATE ON pedidos (monto) TO ${u}`,
        "UPDATE pedidos SET monto = 1",
      ],
      ["un esquema", (u: string) => `GRANT DELETE ON SCHEMA::dbo TO ${u}`, "DELETE FROM pedidos"],
      ["un procedimiento", (u: string) => `GRANT EXECUTE ON dbo.borra TO ${u}`, "EXEC dbo.borra"],
    ] as const;

    const denials: readonly (readonly [
      string,
      { inside?: (user: string) => readonly string[]; server?: (login: string) => string },
    ])[] = [
      ["ver definiciones en la base", { inside: (u) => [`DENY VIEW DEFINITION TO ${u}`] }],
      ["ver la seguridad de la base", { inside: (u) => [`DENY VIEW SECURITY DEFINITION TO ${u}`] }],
      [
        "ver definiciones, por un rol suyo",
        {
          inside: (u) => {
            const role = `ciego_${next++}`;
            return [
              `CREATE ROLE ${role}`,
              `DENY VIEW DEFINITION TO ${role}`,
              `ALTER ROLE ${role} ADD MEMBER ${u}`,
            ];
          },
        },
      ],
      ["ver definiciones en el servidor", { server: (l) => `DENY VIEW ANY DEFINITION TO ${l}` }],
      [
        "ver la seguridad del servidor",
        { server: (l) => `DENY VIEW ANY SECURITY DEFINITION TO ${l}` },
      ],
    ];

    describe.each(denials)("si se le negó %s", (_, { inside, server }) => {
      it.each(writes)("no usa la que escribe en %s", async (_name, grant, proof) => {
        const config = await hidden.account((u) => [...reads(u), grant(u), ...(inside?.(u) ?? [])]);
        if (server) await hidden.server(server(bracket(config.user)));
        // It really writes: with the same account, and without leaving anything.
        const own = await connectDriver(config, testContext(), new AbortController().signal);
        try {
          await ownQuery(own, `BEGIN TRANSACTION; ${proof}; ROLLBACK`);
        } finally {
          dispose(own);
        }
        const error = await expectUnverified(config, "se le negó ver sus propios permisos");
        expect(error.help?.code).toBe(readerAccountCommands(hidden.name));
      });

      it("tampoco usa la que solo lee: no hay cómo saberlo", async () => {
        const config = await hidden.account((u) => [...reads(u), ...(inside?.(u) ?? [])]);
        if (server) await hidden.server(server(bracket(config.user)));
        await expectUnverified(config, "se le negó ver sus propios permisos");
      });
    });

    it("si lo que ve ya deja escribir, dice eso y no que falta ver", async () => {
      const config = await hidden.account((u) => [
        ...reads(u),
        `GRANT INSERT TO ${u}`,
        `DENY VIEW SECURITY DEFINITION TO ${u}`,
      ]);
      const error = await session(config).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(SourceError);
      expect((error as SourceError).help?.text.es).toContain("tiene el permiso INSERT");
      expect((await connector.test(config, testContext())).writeAccess).toBe("detected");
    });

    it.each(["VIEW DEFINITION", "CONTROL"])(
      "no usa la dueña de algo que no ve, porque se le negó %s",
      async (permission) => {
        const schema = `aparte_${next++}`;
        const inSchema = await hidden.account((u) => [
          ...reads(u),
          `EXEC (N'CREATE SCHEMA ${schema}')`,
          `CREATE TABLE ${schema}.suya (id int)`,
          `ALTER AUTHORIZATION ON OBJECT::${schema}.suya TO ${u}`,
          `DENY ${permission} ON SCHEMA::${schema} TO ${u}`,
        ]);
        await expectUnverified(inSchema, `se le negó ${permission} sobre algo de la clase SCHEMA`);

        const role = `otro_${next++}`;
        const byRole = await hidden.account((u) => [
          ...reads(u),
          `CREATE TYPE ${role}_tipo FROM int`,
          `ALTER AUTHORIZATION ON TYPE::${role}_tipo TO ${u}`,
          `CREATE ROLE ${role}`,
          `ALTER ROLE ${role} ADD MEMBER ${u}`,
          `DENY ${permission} ON TYPE::${role}_tipo TO ${role}`,
        ]);
        await expectUnverified(byRole, `sobre algo de la clase TYPE (a «${role}»)`);
      },
    );

    it("no usa la dueña de un rol del servidor que no ve", async () => {
      const config = await hidden.account(reads);
      const [login, own, other] = ["", "_a", "_b"].map((end) => bracket(`${config.user}${end}`));
      await hidden.server(`CREATE SERVER ROLE ${own} AUTHORIZATION ${login}`);
      await hidden.server(`CREATE SERVER ROLE ${other}`);
      try {
        await hidden.server(`ALTER SERVER ROLE ${other} ADD MEMBER ${login}`);
        await hidden.server(`DENY VIEW DEFINITION ON SERVER ROLE::${own} TO ${other}`);
        await expectUnverified(config, "sobre algo de la clase SERVER_PRINCIPAL");
      } finally {
        await hidden.server(`ALTER SERVER ROLE ${other} DROP MEMBER ${login}`);
        await hidden.server(`DROP SERVER ROLE ${own}`);
        await hidden.server(`DROP SERVER ROLE ${other}`);
      }
    });

    it("no usa la que no ve las otras bases, y con la orden del aviso sí", async () => {
      const other = await createTestDatabase();
      try {
        const config = await hidden.account(reads);
        const user = bracket(config.user);
        await other.sql("CREATE TABLE cosas (id int)");
        await other.sql(`CREATE USER ${user} FOR LOGIN ${user}`);
        await other.sql(`GRANT INSERT ON cosas TO ${user}`);
        await hidden.server(`DENY VIEW ANY DATABASE TO ${user}`);
        const error = await expectUnverified(config, "no ve las otras bases");
        await hidden.server(error.help?.code ?? "");
        // Now it sees the other database, and it is known that it writes there.
        expect((await connector.test(config, testContext())).writeAccess).toBe("detected");
        await other.sql(`DROP USER ${user}`);
        expect(await rowsOf(await session(config), "SELECT 1 AS n")).toEqual([[1]]);
      } finally {
        await other.drop();
      }
    });

    it("no usa la que vive solo en la base: entra a otras sin verlas", async () => {
      const setting = "SELECT CAST(value_in_use AS int) FROM sys.configurations WHERE name = ";
      const name = "'contained database authentication'";
      const [[before] = []] = await hidden.server(`${setting}${name}`);
      await hidden.server(`EXEC sp_configure ${name}, 1; RECONFIGURE`);
      const contained = await createTestDatabase();
      const guests = await createTestDatabase();
      try {
        await contained.sql("ALTER DATABASE CURRENT SET CONTAINMENT = PARTIAL");
        const template = await contained.account(reads);
        const password = `Mxs-${randomUUID()}`;
        await contained.sql(`CREATE USER interna WITH PASSWORD = N'${password}'`);
        await contained.sql("ALTER ROLE db_datareader ADD MEMBER interna");
        await guests.sql("CREATE TABLE cosas (id int)");
        await guests.sql("GRANT CONNECT TO guest");
        // Only read: into a database open to guests also enters the account of the tests running at
        // the same time, and if it could write there, its exam would rightly reject it.
        await guests.sql("GRANT SELECT ON cosas TO guest");
        const config = { ...template, user: "interna", password };
        const own = await connectDriver(config, testContext(), new AbortController().signal);
        try {
          await ownQuery(own, `SELECT id FROM ${bracket(guests.name)}.dbo.cosas`);
        } finally {
          dispose(own);
        }
        const error = await expectUnverified(config, "no tiene entrada en el servidor");
        expect(error.help?.code).toBe(readerAccountCommands(contained.name));
      } finally {
        await contained.drop();
        await guests.drop();
        await hidden.server(`EXEC sp_configure ${name}, ${Number(before ?? 0)}; RECONFIGURE`);
      }
    });

    it("usa la que solo lee por roles dentro de roles, de la base y del servidor", async () => {
      const config = await hidden.account((u) => [
        "CREATE ROLE lectores",
        "CREATE ROLE equipo",
        "GRANT SELECT TO lectores",
        "ALTER ROLE lectores ADD MEMBER equipo",
        `ALTER ROLE equipo ADD MEMBER ${u}`,
        `DENY SELECT ON pedidos (monto) TO ${u}`,
      ]);
      const role = bracket(`${config.user}_mira`);
      await hidden.server(`CREATE SERVER ROLE ${role}`);
      try {
        await hidden.server(`ALTER SERVER ROLE ${role} ADD MEMBER ${bracket(config.user)}`);
        expect(await rowsOf(await session(config), "SELECT id FROM pedidos")).toEqual([]);
        expect((await connector.test(config, testContext())).writeAccess).toBe("not_detected");
      } finally {
        await hidden.server(`ALTER SERVER ROLE ${role} DROP MEMBER ${bracket(config.user)}`);
        await hidden.server(`DROP SERVER ROLE ${role}`);
      }
    });
  });

  describe("lo que es de la cuenta", () => {
    let owned: TestDatabase;

    beforeAll(async () => {
      owned = await createTestDatabase();
    });

    afterAll(async () => {
      await owned?.drop();
    });

    /** A table with its owner set by hand, inside a schema that is going to be given to another. */
    const schemaWithForeignTable = (schema: string) => [
      `EXEC (N'CREATE SCHEMA ${schema}')`,
      `CREATE TABLE ${schema}.t (id int)`,
      `ALTER AUTHORIZATION ON OBJECT::${schema}.t TO dbo`,
    ];
    const owns = (securable: string, user: string) =>
      `ALTER AUTHORIZATION ON ${securable} TO ${user}`;
    const password = "Aa1-clave-de-prueba";

    type Case = readonly [string, string, (user: string) => readonly string[]];
    const cases: readonly Case[] = [
      [
        "un esquema con una tabla de otra",
        "e_tabla",
        (u) => [...schemaWithForeignTable("e_tabla"), owns("SCHEMA::e_tabla", u)],
      ],
      [
        "un esquema, por un rol",
        "e_rol",
        (u) => [
          ...schemaWithForeignTable("e_rol"),
          "CREATE ROLE duenas",
          `ALTER ROLE duenas ADD MEMBER ${u}`,
          owns("SCHEMA::e_rol", "duenas"),
        ],
      ],
      // With nothing inside it can be deleted all the same.
      [
        "un esquema vacío",
        "e_vacio",
        (u) => ["EXEC (N'CREATE SCHEMA e_vacio')", owns("SCHEMA::e_vacio", u)],
      ],
      [
        "una función",
        "dbo.suya",
        (u) => [
          "EXEC (N'CREATE FUNCTION dbo.suya() RETURNS int AS BEGIN RETURN 1 END')",
          owns("OBJECT::dbo.suya", u),
        ],
      ],
      [
        "un sinónimo",
        "dbo.apodo",
        (u) => ["CREATE SYNONYM apodo FOR sys.objects", owns("OBJECT::apodo", u)],
      ],
      ["un tipo", "dbo.entero", (u) => ["CREATE TYPE entero FROM int", owns("TYPE::entero", u)]],
      [
        "una colección de esquemas XML",
        "dbo.formas",
        (u) => [
          `CREATE XML SCHEMA COLLECTION formas AS N'<schema xmlns="http://www.w3.org/2001/XMLSchema"><element name="a" type="string"/></schema>'`,
          owns("XML SCHEMA COLLECTION::formas", u),
        ],
      ],
      [
        "un certificado",
        "sello",
        (u) => [
          `CREATE CERTIFICATE sello ENCRYPTION BY PASSWORD = '${password}' WITH SUBJECT = 'prueba'`,
          owns("CERTIFICATE::sello", u),
        ],
      ],
      [
        "una clave asimétrica",
        "par",
        (u) => [
          `CREATE ASYMMETRIC KEY par WITH ALGORITHM = RSA_2048 ENCRYPTION BY PASSWORD = '${password}'`,
          owns("ASYMMETRIC KEY::par", u),
        ],
      ],
      [
        "una clave simétrica",
        "llave",
        (u) => [
          `CREATE SYMMETRIC KEY llave WITH ALGORITHM = AES_256 ENCRYPTION BY PASSWORD = '${password}'`,
          owns("SYMMETRIC KEY::llave", u),
        ],
      ],
      [
        "un tipo de mensaje",
        "aviso",
        (u) => ["CREATE MESSAGE TYPE aviso", owns("MESSAGE TYPE::aviso", u)],
      ],
      [
        "un contrato de mensajes",
        "trato",
        (u) => [
          "CREATE MESSAGE TYPE pedido",
          "CREATE CONTRACT trato (pedido SENT BY ANY)",
          owns("CONTRACT::trato", u),
        ],
      ],
      [
        "un servicio de mensajes",
        "ventanilla",
        (u) => [
          "CREATE QUEUE cola",
          "CREATE SERVICE ventanilla ON QUEUE cola",
          owns("SERVICE::ventanilla", u),
        ],
      ],
      [
        "una ruta",
        "camino",
        (u) => ["CREATE ROUTE camino WITH ADDRESS = 'LOCAL'", owns("ROUTE::camino", u)],
      ],
      [
        "un enlace a un servicio remoto",
        "atadura",
        (u) => [
          "CREATE USER remoto WITHOUT LOGIN",
          `CREATE CERTIFICATE suyo AUTHORIZATION remoto ENCRYPTION BY PASSWORD = '${password}' WITH SUBJECT = 'prueba'`,
          "CREATE REMOTE SERVICE BINDING atadura TO SERVICE 'alla' WITH USER = remoto",
          owns("REMOTE SERVICE BINDING::atadura", u),
        ],
      ],
      [
        "una lista de palabras de búsqueda",
        "omitidas",
        (u) => ["CREATE FULLTEXT STOPLIST omitidas;", owns("FULLTEXT STOPLIST::omitidas", u)],
      ],
      [
        "una lista de propiedades de búsqueda",
        "props",
        (u) => ["CREATE SEARCH PROPERTY LIST props;", owns("SEARCH PROPERTY LIST::props", u)],
      ],
    ];

    /** What the account creates while it had more permission, and stays in its name. */
    const createdByIt = (user: string, sql: string) => [
      `ALTER ROLE db_owner ADD MEMBER ${user}`,
      `EXECUTE AS USER = N'${user.slice(1, -1)}'; ${sql}; REVERT;`,
      `ALTER ROLE db_owner DROP MEMBER ${user}`,
    ];
    /** Things that do not admit `alter authorization`: they have to be deleted. */
    const kept: readonly Case[] = [
      [
        "una credencial de la base",
        "cred_suya",
        (u) => [
          "IF NOT EXISTS (SELECT 1 FROM sys.symmetric_keys WHERE name = '##MS_DatabaseMasterKey##') CREATE MASTER KEY ENCRYPTION BY PASSWORD = 'Aa1-clave-maestra'",
          ...createdByIt(u, "CREATE DATABASE SCOPED CREDENTIAL cred_suya WITH IDENTITY = 'a'"),
        ],
      ],
      [
        "un aviso de eventos",
        "aviso_suyo",
        (u) => [
          "CREATE QUEUE cola_de_avisos",
          "CREATE SERVICE buzon_de_avisos ON QUEUE cola_de_avisos ([http://schemas.microsoft.com/SQL/Notifications/PostEventNotification])",
          ...createdByIt(
            u,
            "CREATE EVENT NOTIFICATION aviso_suyo ON DATABASE FOR CREATE_TABLE TO SERVICE 'buzon_de_avisos', 'current database'",
          ),
        ],
      ],
    ];

    /** Opens with the account and delivers the warning with which it is rejected. */
    const refusalOf = async (config: TestConfig) => {
      const error: unknown = await session(config).then(
        () => null,
        (failure: unknown) => failure,
      );
      if (!(error instanceof SourceError) || !error.help?.code) throw new Error("no la rechazó");
      expect(error.errorClass).toBe("permission");
      return { text: error.help.text.es ?? "", code: error.help.code };
    };

    it.each(cases)(
      "rechaza la dueña de %s, y con lo que propone entra",
      async (_, name, grants) => {
        const config = await owned.account((u) => [...reads(u), ...grants(u)]);
        const { text, code } = await refusalOf(config);
        expect(text).toContain(`«${name}»`);
        await owned.sql(code);
        expect(await rowsOf(await session(config), "SELECT 1 AS n")).toEqual([[1]]);
      },
    );

    it.each(kept)("rechaza la dueña de %s y la nombra", async (_, name, grants) => {
      const config = await owned.account((u) => [...reads(u), ...grants(u)]);
      const { text, code } = await refusalOf(config);
      expect(text).toContain(`«${name}»`);
      expect(code).toContain("create login mixto_reader");
    });

    it("nombra el esquema vacío que deja sp_adduser, y sin él la cuenta entra", async () => {
      const other = await createTestDatabase();
      try {
        const config = await owned.account(reads);
        await other.sql(`EXEC sp_adduser N'${config.user}'`);
        await other.sql(`ALTER ROLE db_datareader ADD MEMBER ${bracket(config.user)}`);
        const there = { ...config, database: other.name };
        const { text, code } = await refusalOf(there);
        expect(text).toContain(`el esquema «${config.user}»`);
        expect(text).toContain("sp_adduser");
        await other.sql(code);
        expect(await rowsOf(await session(there), "SELECT 1 AS n")).toEqual([[1]]);
      } finally {
        await other.drop();
      }
    });

    it("rechaza la dueña de un aviso de eventos del servidor", async () => {
      const config = await owned.account(reads);
      const login = bracket(config.user);
      const id = config.user;
      await db.server(`USE master; GRANT CREATE DDL EVENT NOTIFICATION TO ${login}`);
      await db.server(`USE msdb; CREATE USER ${login} FOR LOGIN ${login}`);
      try {
        await db.server(
          `USE msdb; CREATE QUEUE cola_${id}; CREATE SERVICE buzon_${id} ON QUEUE cola_${id} ([http://schemas.microsoft.com/SQL/Notifications/PostEventNotification])`,
        );
        await db.server(
          `USE msdb; EXECUTE AS LOGIN = N'${id}'; CREATE EVENT NOTIFICATION aviso_${id} ON SERVER FOR CREATE_DATABASE TO SERVICE 'buzon_${id}', 'current database'; REVERT;`,
        );
        await db.server(`USE master; REVOKE CREATE DDL EVENT NOTIFICATION FROM ${login}`);
        const { text } = await refusalOf(config);
        expect(text).toContain(
          `En el servidor: tiene a su nombre el aviso de eventos del servidor «aviso_${id}»`,
        );
      } finally {
        await db.server(
          `USE master; IF EXISTS (SELECT 1 FROM sys.server_event_notifications WHERE name = 'aviso_${id}') DROP EVENT NOTIFICATION aviso_${id} ON SERVER`,
        );
        await db.server(
          `USE msdb; DROP USER ${login}; IF EXISTS (SELECT 1 FROM sys.services WHERE name = 'buzon_${id}') DROP SERVICE buzon_${id}; IF OBJECT_ID(N'cola_${id}') IS NOT NULL DROP QUEUE cola_${id}`,
        );
      }
    });

    /** The views with an owner column that does not need asking about, and why. */
    const NOT_ASKED: Readonly<Record<string, readonly string[]>> = {
      "son objetos: entran por sys.objects": [
        "all_objects",
        "all_views",
        "check_constraints",
        "default_constraints",
        "edge_constraints",
        "extended_procedures",
        "external_streaming_jobs",
        "external_streams",
        "external_tables",
        "foreign_keys",
        "internal_tables",
        "key_constraints",
        "procedures",
        "security_policies",
        "sequences",
        "service_queues",
        "synonyms",
        "system_objects",
        "system_views",
        "tables",
        "views",
      ],
      "son tipos: entran por sys.types": ["assembly_types", "table_types"],
      "son puntos de entrada: entran por sys.endpoints": [
        "database_mirroring_endpoints",
        "http_endpoints",
        "service_broker_endpoints",
        "soap_endpoints",
        "tcp_endpoints",
        "via_endpoints",
      ],
      "es la vista antigua de database_scoped_credentials": ["database_credentials"],
      "son estados de las bibliotecas: entran por sys.external_libraries": [
        "external_libraries_installed",
        "external_library_setup_errors",
      ],
      "dicen quién es la entrada o qué credencial usa, no de qué es dueña": [
        "login_token",
        "server_principal_credentials",
        "sql_logins",
        "user_token",
      ],
      "dice con quién es una conversación": ["conversation_endpoints"],
      "anota a sa, y quien creó la auditoría no la puede borrar": [
        "server_audits",
        "server_file_audits",
      ],
      "son estado interno del servidor": [
        "syscursortables",
        "syslockinfo",
        "system_internals_partitions",
      ],
    };

    it("pregunta por todo lo que el servidor anota con dueña", async () => {
      const rows = await db.server(
        `SELECT DISTINCT v.name FROM sys.all_views v
         JOIN sys.all_columns c ON c.object_id = v.object_id
         WHERE v.schema_id = SCHEMA_ID('sys') AND v.name NOT LIKE 'dm[_]%'
           AND (c.name = 'principal_id' OR c.name LIKE '%owner%' OR c.name LIKE '%owning%')`,
      );
      const known = new Set([...Object.keys(OWNED_KINDS), ...Object.values(NOT_ASKED).flat()]);
      expect(rows.map((row) => String(row[0])).filter((view) => !known.has(view))).toEqual([]);
      const asked = SERVER_PERMISSIONS_SQL + DATABASE_PERMISSIONS_SQL;
      for (const view of Object.keys(OWNED_KINDS)) expect(asked).toContain(`sys.${view}`);
    });

    it("usa la dueña de un esquema de los que vienen con la base, si no tiene nada", async () => {
      // It is marked unintentionally on giving the role; it cannot be deleted and inside there is
      // nothing to change.
      const config = await owned.account((u) => [...reads(u), owns("SCHEMA::db_datareader", u)]);
      expect(await rowsOf(await session(config), "SELECT 1 AS n")).toEqual([[1]]);
    });

    it("y la rechaza si ese esquema tiene algo dentro", async () => {
      const other = await createTestDatabase();
      try {
        await other.sql("CREATE TYPE db_datareader.entero FROM int");
        const config = await other.account(reads);
        const { text, code } = await refusalOf(config);
        expect(text).toContain("«db_datareader»");
        expect(text).toContain("solo si tiene algo dentro");
        expect(text).not.toContain("sp_adduser");
        await other.sql(code);
        expect(await rowsOf(await session(config), "SELECT 1 AS n")).toEqual([[1]]);
      } finally {
        await other.drop();
      }
    });

    it("rechaza la dueña de un tipo en otra base a la que entra", async () => {
      const config = await owned.account(reads);
      const user = bracket(config.user);
      const type = bracket(`tipo_${config.user}`);
      await db.server(`USE tempdb; CREATE USER ${user} FOR LOGIN ${user}`);
      try {
        await db.server(`USE tempdb; CREATE TYPE ${type} FROM int`);
        await db.server(`USE tempdb; ALTER AUTHORIZATION ON TYPE::${type} TO ${user}`);
        expect(await failureOf(session(config))).toBe("permission");
      } finally {
        await db.server(`USE tempdb; DROP TYPE IF EXISTS ${type}`);
        await db.server(`USE tempdb; DROP USER ${user}`);
      }
    });

    it("rechaza la dueña de una base, aunque esté apagada", async () => {
      const config = await owned.account(reads);
      const name = bracket(`base_${config.user}`);
      await db.server(`CREATE DATABASE ${name}`);
      try {
        await db.server(`ALTER AUTHORIZATION ON DATABASE::${name} TO ${bracket(config.user)}`);
        await db.server(`ALTER DATABASE ${name} SET OFFLINE`);
        expect(await failureOf(session(config))).toBe("permission");
      } finally {
        await db.server(`ALTER DATABASE ${name} SET ONLINE`);
        await db.server(`DROP DATABASE ${name}`);
      }
    });
  });

  describe("los enlaces a otros servidores", () => {
    it("sin permiso de la conexión no consulta, aunque el enlace le quede oculto", async () => {
      const link = `enlace_${randomUUID().slice(0, 8)}`;
      // The default link takes everyone with a fixed password. It connects nowhere.
      await db.server(
        `EXEC sp_addlinkedserver @server = N'${link}', @srvproduct = N'', @provider = N'MSOLEDBSQL', @datasrc = N'nadie.invalid'`,
      );
      try {
        await db.server(
          `EXEC sp_addlinkedsrvlogin @rmtsrvname = N'${link}', @useself = 'FALSE', @locallogin = NULL, @rmtuser = N'otra', @rmtpassword = N'Clave-de-prueba-1'`,
        );
        const config = await db.account(reads);
        const hidden = await rowsOf(
          await session(config),
          `SELECT COUNT(*) FROM sys.linked_logins l JOIN sys.servers s ON s.server_id = l.server_id
           WHERE s.name = N'${link}'`,
        );
        expect(hidden).toEqual([[0]]);

        const closed = { ...config, allowLinkedServers: false };
        await expect(session(closed)).rejects.toMatchObject({
          errorClass: "permission",
          help: {
            text: {
              es: expect.stringContaining("enlaces a otros servidores"),
            },
          },
        });
        const report = await connector.test(closed, testContext());
        expect(report.steps.at(-1)).toMatchObject({
          step: "read",
          status: "failed",
          error: { errorClass: "permission" },
        });
      } finally {
        await db.server(`EXEC sp_dropserver N'${link}', 'droplogins'`);
      }
    });
  });

  describe("lo que el servidor le da a la cuenta", () => {
    it("usa su idioma, su primer día de la semana y su orden de la fecha", async () => {
      const config = await db.account(reads);
      await db.server(`ALTER LOGIN ${bracket(config.user)} WITH DEFAULT_LANGUAGE = Spanish`);
      const rows = await rowsOf(
        await session(config),
        // Parameters go marked with their type, as the engine writes them.
        `SELECT @@LANGUAGE, @@DATEFIRST, DATENAME(month, CAST(@p1 AS date)),
           CAST(CAST(@p2 AS datetime2(7)) AS varchar(30))`,
        [
          { name: "p1", type: "date", value: "2027-03-04" },
          { name: "p2", type: "datetime", value: "2027-03-04T05:06:07" },
        ],
      );
      expect(rows).toEqual([["Español", 1, "Marzo", "2027-03-04 05:06:07.0000000"]]);
    });

    it("la clave de ejemplo de la ayuda no la acepta el servidor", async () => {
      const [create] = readerAccountCommands("ventas")
        .split("\n")
        .filter((line) => line.startsWith("create login"));
      if (!create) throw new Error("La ayuda no crea una entrada");
      // With another name, so as not to clash with an existing account.
      const name = `ejemplo_${randomUUID().slice(0, 8)}`;
      await expect(db.server(create.replace("mixto_reader", name))).rejects.toThrow();
    });
  });

  describe("el catálogo", () => {
    it("lista las columnas que la cuenta puede leer, aunque sus nombres sean raros", async () => {
      const config = await db.account((user) => [
        `GRANT SELECT ON raras (${HOSTILE_NAMES.map(bracket).join(", ")}) TO ${user}`,
      ]);
      const opened = await session(config);
      const catalog = await opened.introspect?.({ maxResources: 100 }, testContext());
      const found = catalog?.resources.map((resource) => [
        resource.path.join("."),
        resource.columns?.map((column) => column.name),
      ]);
      expect(found).toEqual([["dbo.raras", HOSTILE_NAMES]]);
    });

    it("da las mismas columnas que preguntando al servidor por cada una", async () => {
      const own = await createTestDatabase();
      try {
        // Each table, with what is given and denied to the account, its role or everyone.
        const cases: readonly ((table: string, user: string) => readonly string[])[] = [
          () => [],
          (t, u) => [`GRANT SELECT ON ${t} TO ${u}`],
          (t, u) => [`GRANT SELECT ON ${t}(b) TO ${u}`],
          (t) => [`GRANT SELECT ON ${t}(b) TO de_afuera`],
          (t, u) => [`GRANT SELECT ON ${t} TO ${u}`, `DENY SELECT ON ${t}(b) TO ${u}`],
          (t, u) => [`GRANT SELECT ON ${t} TO ${u}`, `DENY SELECT ON ${t}(b) TO de_afuera`],
          (t, u) => [`GRANT SELECT ON ${t} TO ${u}`, `DENY SELECT ON ${t}(b) TO public`],
          (t, u) => [`GRANT SELECT ON ${t} TO ${u}`, `DENY SELECT ON ${t}(a, b) TO de_afuera`],
          (t, u) => [`DENY SELECT ON ${t} TO ${u}`, `GRANT SELECT ON ${t}(a) TO ${u}`],
          (t, u) => [`GRANT VIEW DEFINITION ON ${t} TO ${u}`],
          (t, u) => [
            `GRANT VIEW DEFINITION ON ${t} TO ${u}`,
            `GRANT SELECT ON ${t}(a) TO de_afuera`,
          ],
        ];
        await own.sql("CREATE ROLE de_afuera");
        await own.sql("CREATE ROLE de_adentro");
        await own.sql("ALTER ROLE de_afuera ADD MEMBER de_adentro");
        await own.sql("CREATE SCHEMA abierto");
        await own.sql("CREATE TABLE abierto.entera (a int, b int)");
        await own.sql("CREATE TABLE abierto.parte (a int, b int)");
        await own.sql("GRANT SELECT ON SCHEMA::abierto TO de_afuera");
        await own.sql("DENY SELECT ON abierto.parte(a) TO de_adentro");
        for (const at of cases.keys()) await own.sql(`CREATE TABLE caso_${at} (a int, b int)`);
        await own.sql("CREATE VIEW vista AS SELECT a, b FROM caso_0");
        const config = await own.account((user) => [
          `ALTER ROLE de_adentro ADD MEMBER ${user}`,
          `GRANT SELECT ON vista(b) TO ${user}`,
          ...cases.flatMap((grants, at) => grants(`caso_${at}`, user)),
        ]);
        const opened = await session(config);
        const asked = await rowsOf(
          opened,
          `SELECT s.name + '.' + o.name, c.name FROM sys.objects o
           JOIN sys.schemas s ON s.schema_id = o.schema_id
           JOIN sys.columns c ON c.object_id = o.object_id
           WHERE o.type IN ('U', 'V') AND HAS_PERMS_BY_NAME(QUOTENAME(s.name) + '.' + QUOTENAME(o.name),
             'OBJECT', 'SELECT', QUOTENAME(c.name), 'COLUMN') = 1
           ORDER BY s.name, o.name, c.column_id`,
        );
        const catalog = await opened.introspect?.({ maxResources: 100 }, testContext());
        const listed = catalog?.resources.flatMap(({ path, columns = [] }) =>
          columns.map((column) => [path.join("."), column.name]),
        );
        expect(listed).toEqual(asked);
        // Eight cases with some column, the view and the two of the schema.
        expect(new Set(asked.map(([table]) => table)).size).toBe(11);
      } finally {
        await own.drop();
      }
    });

    /**
     * What is denied to it so it does not see its permissions: on the database, through a role of its
     * own or on the server.
     */
    const blind: readonly (readonly [
      string,
      { inside?: (user: string) => readonly string[]; server?: (login: string) => string },
    ])[] = [
      ["en la base", { inside: (u) => [`DENY VIEW SECURITY DEFINITION TO ${u}`] }],
      [
        "por un rol suyo",
        {
          inside: (u) => [
            "CREATE ROLE ciego",
            "DENY VIEW SECURITY DEFINITION TO ciego",
            `ALTER ROLE ciego ADD MEMBER ${u}`,
          ],
        },
      ],
      ["en el servidor", { server: (l) => `DENY VIEW ANY SECURITY DEFINITION TO ${l}` }],
      ["nada: los ve", {}],
    ];

    it.each(blind)(
      "lista las tablas que se leen en parte aunque no vea sus permisos (%s)",
      async (_, { inside, server }) => {
        const own = await createTestDatabase();
        try {
          for (const table of ["dada", "por_rol", "negada", "ajena"]) {
            await own.sql(`CREATE TABLE ${table} (a int, b int)`);
          }
          await own.sql("CREATE ROLE lectores");
          await own.sql("GRANT SELECT ON por_rol(b) TO lectores");
          const config = await own.account((u) => [
            `ALTER ROLE lectores ADD MEMBER ${u}`,
            `GRANT SELECT ON dada(a) TO ${u}`,
            `GRANT SELECT ON negada TO ${u}`,
            `DENY SELECT ON negada(a) TO ${u}`,
            `GRANT VIEW DEFINITION ON ajena TO ${u}`,
            ...(inside?.(u) ?? []),
          ]);
          if (server) await own.server(server(bracket(config.user)));
          // Without opening a session: the listing does not depend on whether the account is
          // accepted for querying.
          const connection = await connectDriver(
            config,
            testContext(),
            new AbortController().signal,
          );
          try {
            const { resources } = await readCatalog(connection, 100);
            expect(
              resources.map(({ path, columns }) => [path[1], columns?.map(({ name }) => name)]),
            ).toEqual([
              ["dada", ["a"]],
              ["negada", ["b"]],
              ["por_rol", ["b"]],
            ]);
          } finally {
            dispose(connection);
          }
        } finally {
          await own.drop();
        }
      },
    );

    it.each(blind)(
      "la prueba de conexión acepta la que solo lee una columna suelta (%s)",
      async (_, { inside, server }) => {
        const own = await createTestDatabase();
        try {
          await own.sql("CREATE TABLE parte (a int, b int)");
          const config = await own.account((u) => [
            `GRANT SELECT ON parte(a) TO ${u}`,
            ...(inside?.(u) ?? []),
          ]);
          if (server) await own.server(server(bracket(config.user)));
          const { steps } = await connector.test(config, testContext());
          expect(steps).toContainEqual({ step: "read", status: "passed" });
        } finally {
          await own.drop();
        }
      },
    );

    it("lista más tablas que las que pide de una vez, cada una con sus columnas", async () => {
      const own = await createTestDatabase();
      try {
        await own.sql(
          "DECLARE @n int = 0; WHILE @n < 1005 BEGIN EXEC (N'CREATE TABLE t' + @n + N' (c' + @n + N' int)'); SET @n += 1 END",
        );
        const opened = await session(await own.account(reads));
        const all = await opened.introspect?.({ maxResources: 5000 }, testContext());
        expect(all?.truncated).toBe(false);
        expect(all?.resources.length).toBe(1005);
        for (const { path, columns } of all?.resources ?? []) {
          expect(columns?.map(({ name }) => name)).toEqual([path[1]?.replace("t", "c")]);
        }
        const some = await opened.introspect?.({ maxResources: 3 }, testContext());
        expect(some?.truncated).toBe(true);
        expect(some?.resources).toEqual(all?.resources.slice(0, 3));
      } finally {
        await own.drop();
      }
    }, 60_000);
  });

  describe("los valores", () => {
    it("entrega los números exactos sin perder cifras", async () => {
      const rows = await rowsOf(
        await session(),
        `SELECT CAST('922337203685477.5807' AS money), CAST('-214748.3648' AS smallmoney),
           CAST('12345678901234567890.123456789' AS decimal(38,9)),
           CAST(CAST('922337203685477.5807' AS money) AS sql_variant)`,
      );
      expect(rows).toEqual([
        [
          "922337203685477.5807",
          "-214748.3648",
          "12345678901234567890.123456789",
          "922337203685477.5807",
        ],
      ]);
    });
  });

  describe("cuántos valores admite una consulta (ADR 0287)", () => {
    const listed = async (count: number) => {
      const params = Array.from(
        { length: count },
        (_, at): QueryParam => ({ name: `p${at + 1}`, type: "integer", value: at + 1 }),
      );
      const marks = params.map(({ name }) => `@${name}`).join(", ");
      return rowsOf(await session(), `SELECT n FROM numeros WHERE n IN (${marks})`, params);
    };

    it("caben justo los que el conector declara", async () => {
      expect(await listed(MAX_PARAMETERS)).toHaveLength(MAX_PARAMETERS);
      // One more and the server already rejects it: that is why the engine warns before.
      expect(await failureOf(listed(MAX_PARAMETERS + 1))).not.toBe("no error");
    });
  });

  describe("los textos en una base con página de códigos", () => {
    const WIDE = "Ñandú 縗 ✓";

    it("los parámetros llegan enteros, y un texto escrito necesita N", async () => {
      const paged = await createTestDatabase("Latin1_General_100_CI_AS");
      try {
        await paged.sql("CREATE TABLE t (id int, ancho nvarchar(50), angosto varchar(50))");
        await paged.sql(`INSERT INTO t VALUES (1, N'${WIDE}', 'niño')`);
        const on = await session(await paged.account(reads));
        const by = (column: string, value: string) =>
          rowsOf(on, `SELECT id FROM t WHERE ${column} = @p1`, [
            { name: "p1", type: "text", value },
          ]);
        expect(await by("ancho", WIDE)).toEqual([[1]]);
        expect(await by("angosto", "niño")).toEqual([[1]]);
        expect(await rowsOf(on, `SELECT id FROM t WHERE ancho = N'${WIDE}'`)).toEqual([[1]]);
        // That is how the server reads it: without `N`, what does not fit in the database's code
        // page is lost.
        expect(await rowsOf(on, `SELECT id FROM t WHERE ancho = '${WIDE}'`)).toEqual([]);
      } finally {
        await Promise.all(open.splice(0).map((opened) => opened.close()));
        await paged.drop();
      }
    });
  });

  describe("plazos, cancelación y tope de filas", () => {
    /** Billions of rows and none that comes out: it runs until it is cut. */
    const SILENT = "SELECT a.n FROM numeros a, numeros b, numeros c WHERE a.n + b.n + c.n = -1";
    const STREAM = "SELECT a.n FROM numeros a, numeros b, numeros c";

    const running = async () => {
      const rows = await db.server(
        `SELECT COUNT(*) FROM sys.dm_exec_requests r
         JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
         WHERE s.login_name = N'${reader.user}'`,
      );
      return Number(rows[0]?.[0]);
    };
    const untilRunning = (count: number) =>
      expect.poll(running, { timeout: 30_000, interval: 20 }).toBe(count);
    const usable = async (on: ConnectorSession) =>
      expect(await rowsOf(on, "SELECT COUNT(*) FROM numeros")).toEqual([[5000]]);

    it("pasado el plazo corta en la fuente y deja la sesión usable", async () => {
      const on = await session();
      const limits = { ...LIMITS, timeoutMs: 1000 };
      expect(await failureOf(rowsOf(on, SILENT, [], { limits }))).toBe("timeout");
      await untilRunning(0);
      await usable(on);
    });

    it.each([
      ["trabada", "la sesión", []],
      // The session clock never rings: the deadline is counted by the server.
      ["trabada_tarde", "el servidor", ["setTimeout"]],
    ] as const)(
      "esperando un candado (%s), el plazo lo da %s y es plazo vencido",
      async (table, _, stopped) => {
        await db.sql(`CREATE TABLE ${table} (id int)`);
        const on = await session();
        await db.sql("BEGIN TRANSACTION");
        try {
          await db.sql(`INSERT INTO ${table} VALUES (1)`);
          const limits = { ...LIMITS, timeoutMs: 1000 };
          if (stopped.length > 0) vi.useFakeTimers({ toFake: [...stopped] });
          const failure = failureOf(rowsOf(on, `SELECT id FROM ${table}`, [], { limits }));
          expect(await failure.finally(() => vi.useRealTimers())).toBe("timeout");
          await untilRunning(0);
        } finally {
          await db.sql("ROLLBACK TRANSACTION");
        }
        await usable(on);
      },
    );

    it("una consulta con dos errores está mal escrita, y la sesión sigue usable", async () => {
      const on = await session();
      const failure = await rowsOf(on, "SELECT nada, tampoco FROM numeros").catch(
        toSourceErrorData,
      );
      expect(failure).toMatchObject({
        errorClass: "syntax",
        sourceMessage: expect.stringMatching(/'nada'.*\n.*'tampoco'/),
      });
      await usable(on);
    });

    it("cancelar corta en la fuente y deja la sesión usable", async () => {
      const on = await session();
      const controller = new AbortController();
      const cancelled = expect(
        rowsOf(on, SILENT, [], { signal: controller.signal }),
      ).rejects.toThrow("basta");
      await untilRunning(1);
      controller.abort(new Error("basta"));
      await cancelled;
      await untilRunning(0);
      await usable(on);
    });

    /** A result whose first batch was read and nobody asks for more. */
    const stalled = async (on: ConnectorSession, timeoutMs: number, signal: AbortSignal) => {
      if (!on.execute) throw new Error("no execute");
      // Without a row cap that can be reached: only the cut ends it.
      const limits = {
        ...LIMITS,
        maxRows: Number.MAX_SAFE_INTEGER,
        timeoutMs,
      };
      const cursor = await on.execute({ sql: STREAM, params: [], limits }, { signal });
      expect(await cursor.next()).toHaveLength(limits.maxBatchRows);
      return cursor;
    };

    it("cancelar corta en la fuente aunque quien lee no pida más filas", async () => {
      const on = await session();
      const controller = new AbortController();
      const cursor = await stalled(on, LIMITS.timeoutMs, controller.signal);
      await untilRunning(1);
      controller.abort(new Error("basta"));
      await untilRunning(0);
      await expect(cursor.next()).rejects.toThrow("basta");
      await cursor.close();
      await usable(on);
    });

    it("el plazo corta en la fuente aunque quien lee no pida más filas", async () => {
      const on = await session();
      const cursor = await stalled(on, 2000, new AbortController().signal);
      await untilRunning(0);
      expect(await failureOf(cursor.next())).toBe("timeout");
      await cursor.close();
      await usable(on);
    });

    it("cerrar la sesión con una consulta en curso la corta en la fuente", async () => {
      const on = await session();
      const cut = expect(rowsOf(on, SILENT)).rejects.toThrow();
      await untilRunning(1);
      await on.close();
      await cut;
      await untilRunning(0);
    });

    it("el tope de filas corta lo que la fuente siga mandando", async () => {
      const on = await session();
      const rows = await rowsOf(on, STREAM, [], {
        limits: { ...LIMITS, maxRows: 3 },
      });
      expect(rows).toHaveLength(3);
      await untilRunning(0);
      await usable(on);
    });
  });

  describe("lo que no deja escribir", () => {
    it.each([
      "INSERT INTO numeros VALUES (0)",
      "SELECT 1 AS uno DELETE FROM numeros",
      "SELECT 1 AS uno; COMMIT; TRUNCATE TABLE numeros",
      "SELECT 1 AS uno; DROP TABLE numeros",
      "EXECUTE AS USER = 'dbo'; DELETE FROM numeros",
    ])("%s", async (sql) => {
      const on = await session();
      expect(await failureOf(rowsOf(on, sql))).not.toBe("no error");
      expect(await db.sql("SELECT COUNT(*) FROM numeros WHERE n > 0")).toEqual([[5000]]);
    });
  });
});
