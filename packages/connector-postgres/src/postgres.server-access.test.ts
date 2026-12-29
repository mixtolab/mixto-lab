/**
 * Accounts that reach the server's files or programs do not query (ADR 0234). Against the Postgres
 * of TEST_DATABASE_URL, like the other tests with a database. The accounts and the data are made
 * up.
 */
import {
  type AnyConnector,
  type ConnectorSession,
  type ExecutionLimits,
  type FieldValues,
  SourceError,
  toSourceErrorData,
} from "@mixto/connectors";
import type { ConformanceSource } from "@mixto/connectors/conformance";
import { conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { readerAccountCommands } from "./server-access";
import { CONFORMANCE_SCHEMA, postgresHarness } from "./testing";

const LIMITS: ExecutionLimits = { maxRows: 100, maxBatchRows: 100, timeoutMs: 30_000 };
/** What the query builds while running, so as not to name the function. */
const HIDDEN = "select query_to_xml('select pg_' || 'read_file(''PG_VERSION'')', true, true, '')";

let connector: AnyConnector;
let source: ConformanceSource;
/** Whoever administers the test server, inside the test database. */
let admin: Client;
let version = 0;
const created: string[] = [];
let count = 0;

beforeAll(async () => {
  connector = postgresHarness().connector;
  source = await postgresHarness().start(conformanceFixture());
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  url.pathname = `/${database()}`;
  admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  const { rows } = await admin.query("select current_setting('server_version_num')::int as v");
  version = rows[0]?.v ?? 0;
}, 60_000);

afterEach(async () => {
  for (const role of created.splice(0).reverse()) {
    await admin.query(`drop owned by "${role}"`);
    await admin.query(`drop role "${role}"`);
  }
});

afterAll(async () => {
  await admin?.end().catch(() => {});
  await source?.stop();
});

const database = () => String(source.config.database);
const password = () => String(source.config.password);

/** A role of the test, which is deleted on finishing it. */
async function role(options = `login password '${password()}'`): Promise<string> {
  count += 1;
  const name = `${database()}_c${count}`;
  await admin.query(`create role "${name}" ${options}`);
  created.push(name);
  return name;
}

const accountOf = (user: string): FieldValues => ({ ...source.config, user });

const context = () => {
  const base = createTestContext();
  return { signal: base.signal, log: base.log, network: source.network };
};

async function query(session: ConnectorSession, sql: string) {
  const { execute } = session;
  if (!execute) throw new Error("the session has no execute");
  const signal = new AbortController().signal;
  const cursor = await execute.call(session, { sql, params: [], limits: LIMITS }, { signal });
  const rows: unknown[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return rows;
}

async function errorOf(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    return toSourceErrorData(error);
  }
  throw new Error("it was supposed to fail");
}

/** The account does not test the connection, or run, or estimate: the error says what to do. */
async function expectRejected(config: FieldValues): Promise<void> {
  const report = await connector.test(config, context());
  expect(report.ok).toBe(false);
  const failed = report.steps.find((step) => step.status === "failed");
  expect(failed?.step).toBe("read");
  expect(failed?.error?.errorClass).toBe("permission");
  expect(failed?.error?.help?.text.es).toContain("cuenta que solo lea");
  expect(failed?.error?.help?.code).toBe(readerAccountCommands(database()));

  const session = await connector.open(config, context());
  try {
    for (const sql of ["select 1", HIDDEN]) {
      const error = await errorOf(query(session, sql));
      expect(error?.errorClass, sql).toBe("permission");
      expect(error?.help?.code, sql).toBe(readerAccountCommands(database()));
    }
    const signal = new AbortController().signal;
    const estimate = await errorOf(
      (session.estimate as NonNullable<ConnectorSession["estimate"]>).call(
        session,
        { sql: "select 1", params: [] },
        { signal },
      ),
    );
    expect(estimate?.help?.code).toBe(readerAccountCommands(database()));
    // After the rejection the session is still free: the next call says the same again.
    expect((await errorOf(query(session, "select 1")))?.errorClass).toBe("permission");
  } finally {
    await session.close();
  }
}

async function expectAccepted(config: FieldValues): Promise<void> {
  const report = await connector.test(config, context());
  expect(report.steps.filter((step) => step.status === "failed")).toEqual([]);
  const session = await connector.open(config, context());
  try {
    expect(await query(session, "select 1 as uno")).toHaveLength(1);
    // What closes the way is the server, also with the name hidden.
    for (const sql of ["select pg_read_file('PG_VERSION')", HIDDEN]) {
      const error = await errorOf(query(session, sql));
      expect(error?.errorClass, sql).toBe("permission");
      expect(error?.help, sql).toBeUndefined();
    }
  } finally {
    await session.close();
  }
}

describe("cuentas que llegan al servidor", () => {
  it("una superusuaria no consulta", async () => {
    await expectRejected(accountOf(await role(`superuser login password '${password()}'`)));
  });

  for (const serverRole of [
    "pg_read_server_files",
    "pg_write_server_files",
    "pg_execute_server_program",
  ]) {
    it(`una con ${serverRole} no consulta, aunque sea a través de otro rol`, async () => {
      const group = await role("nologin");
      const user = await role();
      await admin.query(`grant ${serverRole} to "${group}"`);
      await admin.query(`grant "${group}" to "${user}"`);
      await expectRejected(accountOf(user));
    });
  }

  it("una que puede asumir un rol superusuario sin heredarlo no consulta", async () => {
    const boss = await role("superuser nologin");
    const user = await role(`login noinherit password '${password()}'`);
    await admin.query(`grant "${boss}" to "${user}"`);
    await expectRejected(accountOf(user));
  });

  for (const signature of ["pg_read_file(text)", "lo_export(oid, text)"]) {
    it(`una a la que se le dio ${signature} no consulta`, async () => {
      const user = await role();
      await admin.query(`grant execute on function pg_catalog.${signature} to "${user}"`);
      await expectRejected(accountOf(user));
    });
  }

  it("una que puede abrir conexiones sin contraseña con dblink no consulta", async () => {
    // The extension in a schema of its own: it is recognized wherever it is.
    await admin.query("create schema enlaces");
    await admin.query("create extension dblink schema enlaces");
    try {
      // Installed and without that permission, an ordinary account keeps querying.
      await expectAccepted(source.config);
      const user = await role();
      await admin.query(`grant execute on function enlaces.dblink_connect_u(text) to "${user}"`);
      await expectRejected(accountOf(user));
    } finally {
      await admin.query("drop schema enlaces cascade");
    }
  });

  it("una a la que se le dio escribir archivos con adminpack no consulta", async () => {
    const found = await admin.query(
      "select 1 from pg_catalog.pg_available_extensions where name = 'adminpack'",
    );
    // 17 removed `adminpack`: there is nothing left to give there.
    if (found.rowCount === 0) return;
    await admin.query("create extension adminpack");
    try {
      await expectAccepted(source.config);
      const user = await role();
      await admin.query(
        `grant execute on function pg_catalog.pg_file_write(text, text, boolean) to "${user}"`,
      );
      await expectRejected(accountOf(user));
      await admin.query(`drop owned by "${user}"`);
    } finally {
      await admin.query("drop extension adminpack");
    }
  });

  it("el permiso dado con la sesión abierta cuenta desde la consulta siguiente", async () => {
    const user = await role();
    const session = await connector.open(accountOf(user), context());
    try {
      expect(await query(session, "select 1 as uno")).toHaveLength(1);
      await admin.query(`grant pg_read_server_files to "${user}"`);
      expect((await errorOf(query(session, "select 1")))?.errorClass).toBe("permission");
      await admin.query(`revoke pg_read_server_files from "${user}"`);
      expect(await query(session, "select 1 as uno")).toHaveLength(1);
    } finally {
      await session.close();
    }
  });
});

describe("cuentas que sí consultan", () => {
  it("la lectora de siempre", async () => {
    await expectAccepted(source.config);
  });

  it("una administradora de un servicio gestionado, que no es superusuaria", async () => {
    // Like the main account of RDS or Cloud SQL: it creates accounts and databases and has the
    // administration and monitoring roles of the database, none of those that reach the files.
    const group = await role("nologin createrole createdb");
    const user = await role(`login createrole createdb password '${password()}'`);
    for (const builtin of [
      "pg_monitor",
      "pg_signal_backend",
      "pg_read_all_data",
      "pg_write_all_data",
    ]) {
      await admin.query(`grant ${builtin} to "${group}" with admin option`);
    }
    await admin.query(`grant "${group}" to "${user}"`);
    // Since 16, a role can be given only to hand it out, without being able to use or assume it.
    if (version >= 160000) {
      await admin.query(
        `grant pg_read_server_files to "${group}" with admin true, inherit false, set false`,
      );
    }
    await expectAccepted(accountOf(user));
  });

  it("una función propia que se llama como una del servidor no rechaza a nadie", async () => {
    await admin.query("create schema propias");
    try {
      // Anyone can execute it, like every newly created function.
      await admin.query(
        "create function propias.lo_export(int) returns int language sql as 'select $1'",
      );
      await expectAccepted(source.config);
    } finally {
      await admin.query("drop schema propias cascade");
    }
  });

  it("las órdenes de la ayuda crean una cuenta que sirve", async () => {
    // They are run as is, with a name of the test's own (roles belong to the server) and the schema
    // where the test has its tables, as the help says to repeat.
    const name = `${database()}_lectora`;
    const commands = readerAccountCommands(database())
      .replaceAll("mixto_reader", `"${name}"`)
      .replace("change-this-password", password())
      .replaceAll("schema public", `schema ${CONFORMANCE_SCHEMA}`);
    for (const command of commands.split("\n")) await admin.query(command);
    created.push(name);
    const report = await connector.test(accountOf(name), context());
    expect(report.ok).toBe(true);
    // Before 15 anyone can create in `public`: these commands do not give that.
    expect(report.writeAccess).toBe(version >= 150000 ? "not_detected" : "detected");
  });

  it("un error de la fuente sin ayuda no la inventa", () => {
    expect(toSourceErrorData(new SourceError("permission", "no"))?.help).toBeUndefined();
  });
});
