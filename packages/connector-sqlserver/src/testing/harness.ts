/**
 * Cómo se prueba el conector con la suite de conformidad: contra un SQL Server de verdad, por la
 * puerta a la red real y con una base nueva por corrida.
 *
 *   TEST_SQLSERVER_URL=sqlserver://sa:clave@localhost:1433 \
 *     pnpm conformance packages/connector-sqlserver/src/testing/harness.ts#sqlServerHarness
 *
 * La URL debe ser de una cuenta que pueda crear bases y entradas. La corrida crea una base con un
 * nombre al azar, la carga con los datos de la suite, crea cuatro cuentas con una contraseña
 * también al azar (una que lee, una que además escribe, una que escribe solo en la última tabla y
 * una que no puede leer ninguna) y al terminar lo borra todo.
 */
import { randomBytes } from "node:crypto";
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureTable,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import type { Connection } from "@mixto/source-kit/tds";
import { dispose } from "../connection";
import { createSqlServerConnector } from "../connector";
import { adminServer, connectAdmin, ident, run } from "./admin";

/** Una contraseña que la fuente rechaza, larga y reconocible. */
const WRONG_PASSWORD = "Otra-clave-equivocada-91";
/** Un puerto donde no atiende nadie. */
const NOBODY_PORT = 1;

const COLUMN_TYPES = {
  text: "nvarchar(2000)",
  integer: "bigint",
  decimal: "decimal(38, 9)",
  float: "float",
  boolean: "bit",
  date: "date",
  datetime: "datetime2(7)",
  time: "time(7)",
  json: "nvarchar(max)",
  binary: "varbinary(100)",
} as const;

/** El tipo de una columna. Un instante (con `Z`) es `datetimeoffset`; una hora, `datetime2`. */
function sqlTypeOf(table: Omit<FixtureTable, "key">, index: number): string {
  const column = table.columns[index];
  if (!column) return "nvarchar(2000)";
  const sample = table.rows.map((row) => row[index]).find((value) => typeof value === "string");
  if (column.type === "datetime" && typeof sample === "string" && sample.endsWith("Z")) {
    return "datetimeoffset(7)";
  }
  return COLUMN_TYPES[column.type];
}

function columnValue(type: string, value: unknown): string | Buffer | null {
  if (value === null) return null;
  if (type.startsWith("varbinary")) return Buffer.from(String(value), "base64");
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

async function createTable(admin: Connection, table: Omit<FixtureTable, "key">): Promise<void> {
  const types = table.columns.map((_, index) => sqlTypeOf(table, index));
  const columns = table.columns.map((c, i) => `${ident(c.name)} ${types[i]}`).join(", ");
  await run(admin, `CREATE TABLE ${ident(table.name)} (${columns})`);
  const marks = types.map((type, index) => `CAST(@p${index} AS ${type})`).join(", ");
  for (const row of table.rows) {
    await run(
      admin,
      `INSERT INTO ${ident(table.name)} VALUES (${marks})`,
      row.map((value, i) => columnValue(types[i] ?? "nvarchar(2000)", value)),
    );
  }
}

async function startSource(fixture: ConformanceFixture): Promise<ConformanceSource> {
  const server = adminServer("TEST_SQLSERVER_URL");
  const suffix = randomBytes(5).toString("hex");
  const database = `mxc_${suffix}`;
  const users = {
    reader: `mxc_lee_${suffix}`,
    writer: `mxc_edita_${suffix}`,
    partial: `mxc_parcial_${suffix}`,
    nobody: `mxc_nada_${suffix}`,
  };
  // Cumple la política de contraseñas del servidor (mayúscula, minúscula, número y signo).
  const password = `Mxs-${randomBytes(12).toString("hex")}`;

  const admin = await connectAdmin(server);
  let inside: Connection | undefined;
  const cleanup = async () => {
    if (inside) dispose(inside);
    await run(
      admin,
      `IF DB_ID(N'${database}') IS NOT NULL BEGIN
         ALTER DATABASE ${ident(database)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
         DROP DATABASE ${ident(database)};
       END`,
    );
    for (const user of Object.values(users)) {
      await run(admin, `IF SUSER_ID(N'${user}') IS NOT NULL DROP LOGIN ${ident(user)}`);
    }
    dispose(admin);
  };
  try {
    // Comparar textos byte por byte: sin mayúsculas ni tildes iguales. En UTF-8, un texto escrito
    // sin `N` conserva todas sus letras: la suite prueba cómo se escapa, no la página de códigos
    // de la base. Las bases con otra página se prueban aparte (`mssql.test.ts`).
    await run(admin, `CREATE DATABASE ${ident(database)} COLLATE Latin1_General_100_BIN2_UTF8`);
    for (const user of Object.values(users)) {
      await run(admin, `CREATE LOGIN ${ident(user)} WITH PASSWORD = N'${password}'`);
    }
    const db = await connectAdmin(server, database);
    inside = db;
    for (const table of fixture.tables) await createTable(db, table);
    if (fixture.formulas) await createTable(db, fixture.formulas);
    for (const user of Object.values(users)) {
      await run(db, `CREATE USER ${ident(user)} FOR LOGIN ${ident(user)}`);
    }
    for (const user of [users.reader, users.writer, users.partial]) {
      await run(db, `ALTER ROLE db_datareader ADD MEMBER ${ident(user)}`);
    }
    await run(db, `ALTER ROLE db_datawriter ADD MEMBER ${ident(users.writer)}`);
    // Escribe solo en la última tabla: quien mire solo la primera no lo ve.
    const last = fixture.tables.at(-1);
    if (last) await run(db, `GRANT INSERT ON ${ident(last.name)} TO ${ident(users.partial)}`);
    // Ve que hay tablas, pero no puede leer ninguna.
    await run(db, `GRANT VIEW DEFINITION TO ${ident(users.nobody)}`);
  } catch (error) {
    await cleanup();
    throw error;
  }

  const config = {
    host: server.host,
    port: server.port,
    database,
    user: users.reader,
    password,
    // El contenedor de prueba trae un certificado propio.
    sslMode: "require",
    // El servidor de prueba es de todos, y `mssql.test.ts` le crea un enlace mientras corre.
    allowLinkedServers: true,
  } as const;
  const pathOf = (key: FixtureTableKey) => {
    const table = fixture.tables.find((t) => t.key === key);
    return table ? ["dbo", table.name] : undefined;
  };
  const long = ident(pathOf("long")?.[1] ?? "largo");
  return {
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: { ...config, password: WRONG_PASSWORD },
    unreachable: { ...config, port: NOBODY_PORT },
    noReadPermission: { ...config, user: users.nobody },
    writer: { ...config, user: users.writer },
    partialWriter: { ...config, user: users.partial },
    path: pathOf,
    formulasPath: () => ["dbo", fixture.formulas?.name ?? ""],
    // La espera la hace el servidor: no hay máquina que entregue una fila antes del corte. Sin ella
    // las filas salen tan rápido que se llega al tope de filas antes de cancelar. El corte a media
    // entrega lo prueba `mssql.test.ts`.
    slow: { sql: `WAITFOR DELAY '00:00:30' SELECT id FROM ${long}` },
    async activeWork() {
      const names = Object.values(users)
        .map((user) => `N'${user}'`)
        .join(", ");
      const [row] = await run(
        admin,
        `SELECT COUNT(*) FROM sys.dm_exec_requests r
         JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
         WHERE s.login_name IN (${names})`,
      );
      return Number(row?.[0] ?? 0);
    },
    stop: cleanup,
  };
}

/** Contra un SQL Server de verdad (`TEST_SQLSERVER_URL`), con el tráfico cifrado. */
export function sqlServerHarness(): ConformanceHarness {
  return {
    connector: createSqlServerConnector(),
    start: startSource,
    // Esta versión de la fuente no tiene tipo JSON: llega como texto.
    unsupportedTypes: ["json"],
    abortWithinMs: 2000,
    checkTimeoutMs: 30_000,
  };
}
