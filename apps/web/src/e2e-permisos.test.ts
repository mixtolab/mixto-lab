/**
 * Los permisos del usuario de los recorridos, con roles de verdad y sin superusuario (ADR 0071). La guía decía que alcanzaba con crear bases y roles; con solo eso, 22 de los 70
 * recorridos no pasan. Aquí se crea un rol con las órdenes de `docs/installation.md` y se comprueba
 * que le alcanza para lo que hacen los recorridos: crear una fuente, ver sus consultas y vaciar
 * una instalación sin dejar disparadores apagados, tampoco cuando el vaciado falla a la mitad. Y
 * que al rol que solo crea bases y roles la comprobación previa le dice lo que le falta.
 *
 * `TEST_DATABASE_URL` tiene que ser de un superusuario: es quien crea estos roles.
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
/** Solo lo que pedía la guía antes de la revisión: crear bases y crear roles. */
const SOLO_CREAR = `mixto_recorridos_${SUFIJO}_solo`;
/** El rol de la guía, con su base. */
const DE_LA_GUIA = `mixto_recorridos_${SUFIJO}_guia`;
const BASE = `mixto_recorridos_${SUFIJO}`;
/** La cuenta de solo lectura de una fuente, como las de `e2e/fuente.ts`. */
const FUENTE = `mixto_recorridos_${SUFIJO}_fuente`;
/** La base de una instalación, como las que crea `e2e/serve.ts`. */
const INSTALACION = `mixto_recorridos_${SUFIJO}_flows`;
const CLAVE = "clave-inventada-de-prueba";
const MARCA = `marca_permisos_${SUFIJO}`;

const q = (name: string): string => `"${name}"`;

/** Las órdenes de `docs/installation.md` para el usuario de los recorridos, con estos nombres. */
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

/** Una conexión que se cierra sola al terminar la prueba. */
function abrir(url: string): Database {
  const db = createDatabase(url, { poolMax: 1 });
  abiertas.push(db);
  return db;
}

async function run(db: Database, order: string): Promise<void> {
  await db.execute(sql.raw(order));
}

/** Cuántas consultas con la marca ve esta conexión en las demás, como `activas` en los recorridos. */
async function consultasVistas(db: Database): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where pid <> pg_backend_pid() and query like ${`%${MARCA}%`}`,
  );
  return result.rows[0]?.n ?? 0;
}

/** El vaciado de los recorridos, cargado con la dirección del rol de la guía. */
async function vaciarComoLaGuia(): Promise<void> {
  // `e2e/env.ts` lee la dirección al cargarse.
  vi.stubEnv("FLOWS_ADMIN_DATABASE_URL", urlDe(DE_LA_GUIA, BASE));
  vi.resetModules();
  const { FLOWS } = await import("../e2e/env");
  const { resetInstallation } = await import("../e2e/db");
  await resetInstallation({ ...FLOWS, databaseName: INSTALACION });
}

/** Un espacio y una fila de auditoría, que es la tabla que no se deja vaciar. */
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
  // La instalación la crea y la migra el rol de la guía, como hace `e2e/serve.ts`: las tablas
  // son suyas.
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
  // Primero las bases, que son del rol de la guía; después los roles, la fuente antes que quien
  // la creó.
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
    // En la base de administración, que no es suya: lo que hace quien sigue la guía de antes.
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
    // Lo que hace `crearFuente`: la cuenta, su esquema y una tabla que solo puede leer.
    await run(guia, `create role ${q(FUENTE)} login password '${CLAVE}'`);
    await run(guia, `create schema ${q(FUENTE)}`);
    await run(guia, `grant usage on schema ${q(FUENTE)} to ${q(FUENTE)}`);
    await run(guia, `create table ${q(FUENTE)}.frutas as select 1 as id`);
    await run(guia, `grant select on ${q(FUENTE)}.frutas to ${q(FUENTE)}`);

    // La fuente corre una consulta con la marca y se queda conectada.
    const fuente = abrir(urlDe(FUENTE, BASE));
    await fuente.execute(sql.raw(`select id, '${MARCA}' as marca from ${q(FUENTE)}.frutas`));

    expect(await consultasVistas(guia)).toBe(1);
    // Con solo crear bases y roles, el texto de la consulta de otra cuenta llega tapado: un
    // recorrido que espera "ya no corre" pasaría sin haber mirado.
    expect(await consultasVistas(abrir(urlDe(SOLO_CREAR)))).toBe(0);
  });

  it("el rol de la guía vacía una instalación y los disparadores quedan encendidos", async () => {
    const instalacion = abrir(urlDe(DE_LA_GUIA, INSTALACION));
    await sembrar(instalacion);

    await vaciarComoLaGuia();

    expect(await filas(instalacion)).toEqual({ espacios: 0, auditoria: 0 });
    expect(await disparadoresApagados(instalacion)).toEqual([]);
    // Y siguen cuidando lo suyo: el registro de auditoría no se deja vaciar.
    await expect(instalacion.execute(sql`truncate table audit_log cascade`)).rejects.toThrow();
  });

  it("si el vaciado falla a la mitad, no se pierde nada y los disparadores quedan encendidos", async () => {
    const instalacion = abrir(urlDe(DE_LA_GUIA, INSTALACION));
    await sembrar(instalacion);
    // Una tabla de otro dueño, en otro esquema, que apunta a una de la app: `truncate … cascade`
    // llega hasta ella y el rol de la guía no puede vaciarla. El vaciado falla ahí, con los
    // disparadores de todas las tablas ya apagados.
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
      // Falló en el `truncate`, no antes: por la tabla ajena.
      expect(String(falla)).toContain("truncate table");
      expect(String((falla as { cause?: unknown } | null)?.cause)).toContain(
        "permission denied for table nota",
      );

      expect(await filas(instalacion)).toEqual({ espacios: 1, auditoria: 1 });
      expect(await disparadoresApagados(instalacion)).toEqual([]);
    } finally {
      await run(superusuario, "drop schema ajeno cascade");
    }
    // Sin la tabla ajena vuelve a vaciar.
    await vaciarComoLaGuia();
    expect(await filas(instalacion)).toEqual({ espacios: 0, auditoria: 0 });
  });
});
