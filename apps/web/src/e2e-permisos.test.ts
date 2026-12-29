/**
 * The permissions of the walkthroughs user, with real roles and without superuser (ADR 0071). The guide said
 * it was enough to create databases and roles; with only that, 22 of the 70 walkthroughs do not pass. Here a
 * role is created with the commands of `docs/installation.md` and it is checked that it suffices for what the
 * walkthroughs do: create a source, see its queries and empty an installation without leaving triggers off,
 * not even when the emptying fails halfway. And that the pre-check tells the role that only creates databases
 * and roles what it lacks.
 *
 * `TEST_DATABASE_URL` has to be a superuser's: it is the one that creates these roles.
 */
import { randomBytes } from "node:crypto";
import {
  auditLog,
  closeDatabase,
  createDatabase,
  type Database,
  runMigrations,
  workspace,
} from "@mixto/db";
import { testDatabaseAdminUrl } from "@mixto/db/testing";
import { count, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mensajeDePermisos, permisosQueFaltan } from "../e2e/permisos";
import { insertWorkspace } from "./server/test-helpers";

const SUFIJO = randomBytes(6).toString("hex");
/** Only what the guide asked before the review: create databases and create roles. */
const SOLO_CREAR = `mixto_recorridos_${SUFIJO}_solo`;
/** The guide's role, with its database. */
const DE_LA_GUIA = `mixto_recorridos_${SUFIJO}_guia`;
const BASE = `mixto_recorridos_${SUFIJO}`;
/** The read-only account of a source, like those of `e2e/fuente.ts`. */
const FUENTE = `mixto_recorridos_${SUFIJO}_fuente`;
/** The database of an installation, like those `e2e/serve.ts` creates. */
const INSTALACION = `mixto_recorridos_${SUFIJO}_flows`;
const CLAVE = "clave-inventada-de-prueba";
const MARCA = `marca_permisos_${SUFIJO}`;

const q = (name: string): string => `"${name}"`;

/** The commands of `docs/installation.md` for the walkthroughs user, with these names. */
const ORDENES_DE_LA_GUIA = [
  `create role ${q(DE_LA_GUIA)} login createdb createrole password '${CLAVE}'`,
  `grant pg_read_all_stats to ${q(DE_LA_GUIA)}`,
  `grant pg_read_server_files to ${q(DE_LA_GUIA)} with admin option`,
  `create database ${q(BASE)} owner ${q(DE_LA_GUIA)}`,
];

function urlDe(role: string, database?: string): string {
  const url = new URL(testDatabaseAdminUrl());
  url.username = role;
  url.password = CLAVE;
  if (database) url.pathname = `/${database}`;
  return url.toString();
}

let admin: Database;
const abiertas: Database[] = [];

/** A connection that closes itself when the test ends. */
function abrir(url: string): Database {
  const db = createDatabase(url, { poolMax: 1 });
  abiertas.push(db);
  return db;
}

async function run(db: Database, order: string): Promise<void> {
  await db.execute(sql.raw(order));
}

/**
 * How many queries with the placeholder this connection sees in the others, like `activas` in the
 * walkthroughs.
 */
async function consultasVistas(db: Database): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where pid <> pg_backend_pid() and query like ${`%${MARCA}%`}`,
  );
  return result.rows[0]?.n ?? 0;
}

/** The emptying of the walkthroughs, loaded with the address of the guide's role. */
async function vaciarComoLaGuia(): Promise<void> {
  // `e2e/env.ts` reads the address when loaded.
  vi.stubEnv("FLOWS_ADMIN_DATABASE_URL", urlDe(DE_LA_GUIA, BASE));
  vi.resetModules();
  const { FLOWS } = await import("../e2e/env");
  const { resetInstallation } = await import("../e2e/db");
  await resetInstallation({ ...FLOWS, databaseName: INSTALACION });
}

/** A workspace and an audit row, which is the table that does not let itself be emptied. */
async function sembrar(instalacion: Database): Promise<void> {
  const workspaceId = await insertWorkspace(instalacion, "huerto", "XTS");
  await instalacion
    .insert(auditLog)
    .values({ workspaceId, action: "prueba.fila", entityType: "prueba" });
}

async function filas(instalacion: Database): Promise<{ espacios: number; auditoria: number }> {
  const [espacios] = await instalacion.select({ n: count() }).from(workspace);
  const [auditoria] = await instalacion.select({ n: count() }).from(auditLog);
  return { espacios: espacios?.n ?? -1, auditoria: auditoria?.n ?? -1 };
}

async function disparadoresApagados(instalacion: Database): Promise<unknown[]> {
  const result = await instalacion.execute(
    sql`select tgname from pg_trigger where not tgisinternal and tgenabled <> 'O'`,
  );
  return result.rows;
}

beforeAll(async () => {
  admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  await run(admin, `create role ${q(SOLO_CREAR)} login createdb createrole password '${CLAVE}'`);
  for (const orden of ORDENES_DE_LA_GUIA) await run(admin, orden);
  // The installation is created and migrated by the guide's role, as `e2e/serve.ts` does: the
  // tables are its own.
  const guia = createDatabase(urlDe(DE_LA_GUIA, BASE), { poolMax: 1 });
  try {
    await run(guia, `create database ${q(INSTALACION)}`);
  } finally {
    await closeDatabase(guia);
  }
  const instalacion = createDatabase(urlDe(DE_LA_GUIA, INSTALACION), { poolMax: 1 });
  try {
    await runMigrations(instalacion);
  } finally {
    await closeDatabase(instalacion);
  }
}, 60_000);

afterEach(async () => {
  for (const db of abiertas.splice(0)) await closeDatabase(db);
  vi.unstubAllEnvs();
});

afterAll(async () => {
  // First the databases, which belong to the guide's role; then the roles, the source before
  // whoever created it.
  for (const database of [INSTALACION, BASE]) {
    await run(admin, `drop database if exists ${q(database)} with (force)`);
  }
  for (const role of [FUENTE, DE_LA_GUIA, SOLO_CREAR]) {
    await run(admin, `drop role if exists ${q(role)}`);
  }
  await closeDatabase(admin);
});

describe("los permisos del usuario de los recorridos", () => {
  it("con solo crear bases y roles, la comprobación dice lo que falta", async () => {
    // In the administration database, which is not its own: what whoever follows the old guide
    // does.
    const faltan = await permisosQueFaltan(abrir(urlDe(SOLO_CREAR)));
    expect(faltan).toEqual(["basePropia", "verActividad", "repartirArchivos"]);
    const mensaje = mensajeDePermisos(faltan);
    expect(mensaje).toContain("ser dueño de la base");
    expect(mensaje).toContain("pg_read_all_stats");
    expect(mensaje).toContain("docs/installation.md");
  });

  it("al rol de la guía no le falta nada, y no es superusuario", async () => {
    const db = abrir(urlDe(DE_LA_GUIA, BASE));
    expect(await permisosQueFaltan(db)).toEqual([]);
    const result = await db.execute<{ super: boolean }>(
      sql`select rolsuper as super from pg_roles where rolname = current_user`,
    );
    expect(result.rows).toEqual([{ super: false }]);
  });

  it("a un superusuario no le falta nada", async () => {
    expect(await permisosQueFaltan(admin)).toEqual([]);
  });

  it("el rol de la guía crea una fuente y ve sus consultas; sin ese permiso se ve cero", async () => {
    const guia = abrir(urlDe(DE_LA_GUIA, BASE));
    // What `crearFuente` does: the account, its schema and a table it can only read.
    await run(guia, `create role ${q(FUENTE)} login password '${CLAVE}'`);
    await run(guia, `create schema ${q(FUENTE)}`);
    await run(guia, `grant usage on schema ${q(FUENTE)} to ${q(FUENTE)}`);
    await run(guia, `create table ${q(FUENTE)}.frutas as select 1 as id`);
    await run(guia, `grant select on ${q(FUENTE)}.frutas to ${q(FUENTE)}`);

    // The source runs a query with the placeholder and stays connected.
    const fuente = abrir(urlDe(FUENTE, BASE));
    await fuente.execute(sql.raw(`select id, '${MARCA}' as marca from ${q(FUENTE)}.frutas`));

    expect(await consultasVistas(guia)).toBe(1);
    // With only creating databases and roles, the query text of another account arrives hidden: a
    // walkthrough that waits for "it no longer runs" would pass without having looked.
    expect(await consultasVistas(abrir(urlDe(SOLO_CREAR)))).toBe(0);
  });

  it("el rol de la guía vacía una instalación y los disparadores quedan encendidos", async () => {
    const instalacion = abrir(urlDe(DE_LA_GUIA, INSTALACION));
    await sembrar(instalacion);

    await vaciarComoLaGuia();

    expect(await filas(instalacion)).toEqual({ espacios: 0, auditoria: 0 });
    expect(await disparadoresApagados(instalacion)).toEqual([]);
    // And they still take care of their own: the audit log does not let itself be emptied.
    await expect(instalacion.execute(sql`truncate table audit_log cascade`)).rejects.toThrow();
  });

  it("si el vaciado falla a la mitad, no se pierde nada y los disparadores quedan encendidos", async () => {
    const instalacion = abrir(urlDe(DE_LA_GUIA, INSTALACION));
    await sembrar(instalacion);
    // A table of another owner, in another schema, pointing to one of the app: `truncate … cascade`
    // reaches it and the guide's role cannot empty it. The emptying fails there, with the triggers
    // of all tables already off.
    const superusuario = abrir(
      (() => {
        const url = new URL(testDatabaseAdminUrl());
        url.pathname = `/${INSTALACION}`;
        return url.toString();
      })(),
    );
    await run(superusuario, "create schema ajeno");
    await run(
      superusuario,
      "create table ajeno.nota (workspace_id uuid references public.workspace (id))",
    );
    try {
      const falla = await vaciarComoLaGuia().then(
        () => null,
        (error: unknown) => error,
      );
      // It failed at the `truncate`, not before: because of the foreign table.
      expect(String(falla)).toContain("truncate table");
      expect(String((falla as { cause?: unknown } | null)?.cause)).toContain(
        "permission denied for table nota",
      );

      expect(await filas(instalacion)).toEqual({ espacios: 1, auditoria: 1 });
      expect(await disparadoresApagados(instalacion)).toEqual([]);
    } finally {
      await run(superusuario, "drop schema ajeno cascade");
    }
    // Without the foreign table it empties again.
    await vaciarComoLaGuia();
    expect(await filas(instalacion)).toEqual({ espacios: 0, auditoria: 0 });
  });
});
