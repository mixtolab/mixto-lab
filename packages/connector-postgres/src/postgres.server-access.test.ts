/**
 * Las cuentas que llegan a los archivos o a los programas del servidor no consultan (ADR 0234).
 * Contra el Postgres de TEST_DATABASE_URL, como las demás pruebas con base. Las cuentas y los
 * datos son inventados.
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
/** Lo que la consulta arma mientras corre, para no nombrar la función. */
const HIDDEN = "select query_to_xml('select pg_' || 'read_file(''PG_VERSION'')', true, true, '')";

let connector: AnyConnector;
let source: ConformanceSource;
/** Quien administra el servidor de prueba, dentro de la base de la prueba. */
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

/** Un rol de la prueba, que se borra al terminarla. */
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

/** La cuenta no prueba la conexión, ni ejecuta, ni estima: el error dice qué hacer. */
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
    // Después del rechazo la sesión sigue libre: el llamado siguiente vuelve a decir lo mismo.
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
    // Lo que cierra el paso es el servidor, también con el nombre escondido.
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
    // La extensión en un esquema propio: se la reconoce donde esté.
    await admin.query("create schema enlaces");
    await admin.query("create extension dblink schema enlaces");
    try {
      // Instalada y sin ese permiso, una cuenta de siempre sigue consultando.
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
    // La 17 sacó `adminpack`: ahí no queda nada que dar.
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
    // Como la cuenta principal de RDS o de Cloud SQL: crea cuentas y bases y tiene los roles de
    // administración y monitoreo de la base, ninguno de los que llegan a los archivos.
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
    // Desde la 16, un rol se puede dar solo para repartirlo, sin poder usarlo ni asumirlo.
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
      // Cualquiera la puede ejecutar, como toda función recién creada.
      await admin.query(
        "create function propias.lo_export(int) returns int language sql as 'select $1'",
      );
      await expectAccepted(source.config);
    } finally {
      await admin.query("drop schema propias cascade");
    }
  });

  it("las órdenes de la ayuda crean una cuenta que sirve", async () => {
    // Se corren tal cual, con un nombre propio de la prueba (los roles son del servidor) y el
    // esquema donde la prueba tiene sus tablas, como dice la ayuda que se repita.
    const name = `${database()}_lectora`;
    const commands = readerAccountCommands(database())
      .replaceAll("mixto_reader", `"${name}"`)
      .replace("change-this-password", password())
      .replaceAll("schema public", `schema ${CONFORMANCE_SCHEMA}`);
    for (const command of commands.split("\n")) await admin.query(command);
    created.push(name);
    const report = await connector.test(accountOf(name), context());
    expect(report.ok).toBe(true);
    // Antes de la 15 cualquiera puede crear en `public`: eso no lo dan estas órdenes.
    expect(report.writeAccess).toBe(version >= 150000 ? "not_detected" : "detected");
  });

  it("un error de la fuente sin ayuda no la inventa", () => {
    expect(toSourceErrorData(new SourceError("permission", "no"))?.help).toBeUndefined();
  });
});
