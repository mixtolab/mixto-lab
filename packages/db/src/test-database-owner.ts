/**
 * La conexión de cada proceso de pruebas a la base de administración, con los candados de sus
 * bases (ADR 0053). Solo lo usa `test-database.ts`.
 */
import { Client } from "pg";
import { newDatabaseName, OWNER_APPLICATION_NAME, tryLock, unlock } from "./test-database-cleanup";

/**
 * La conexión de este proceso a la base de administración, con los candados de sus bases. Los
 * candados son de la sesión: si la conexión se pierde, Postgres los suelta y hay que volver a
 * tomarlos en la nueva (`ensureOwner`). Entre una cosa y otra, una limpieza ajena podría borrar
 * una base viva: la prueba falla con un error claro, no se pierde ningún dato.
 */
interface Owner {
  client: Client;
  readonly names: Set<string>;
  lost: boolean;
}

const owners = new Map<string, Owner>();
let lifecycle: Promise<unknown> = Promise.resolve();

/** Abrir, reabrir y cerrar la conexión del dueño pasan de uno en uno. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(work, work);
  lifecycle = run.catch(() => {});
  return run;
}

async function openOwner(adminUrl: string, names: Iterable<string>): Promise<Owner> {
  const client = new Client({
    connectionString: adminUrl,
    application_name: OWNER_APPLICATION_NAME,
    // Entre contenedores, una conexión quieta puede cortarse sin que nadie la cierre.
    keepAlive: true,
  });
  const owner: Owner = { client, names: new Set(names), lost: false };
  client.on("error", () => {
    owner.lost = true;
  });
  client.on("end", () => {
    owner.lost = true;
  });
  await client.connect();
  try {
    for (const name of owner.names) {
      if (!(await tryLock(client, "database", name))) {
        throw new Error(
          `Test database "${name}" lost its lock when the admin connection dropped, and someone else holds it now`,
        );
      }
    }
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }
  return owner;
}

async function ensureOwner(adminUrl: string): Promise<Owner> {
  const current = owners.get(adminUrl);
  if (current && !current.lost) return current;
  if (current) await current.client.end().catch(() => {});
  const owner = await openOwner(adminUrl, current?.names ?? []);
  owners.set(adminUrl, owner);
  return owner;
}

async function closeIfIdle(adminUrl: string, owner: Owner): Promise<void> {
  if (owner.names.size > 0 || owners.get(adminUrl) !== owner) return;
  owners.delete(adminUrl);
  await owner.client.end().catch(() => {});
}

/** Cuántas veces se intenta un nombre nuevo si su llave de candado ya la tiene otro. */
const CLAIM_ATTEMPTS = 5;

/**
 * Toma el candado de un nombre nuevo, antes de que la base exista. Si la llave la tiene otro
 * (dos nombres cayeron en la misma, o una limpieza la tiene un instante), prueba otro nombre.
 * `tryLock` y no `pg_advisory_lock`: esperar dejaría un archivo de pruebas colgado hasta el plazo.
 */
export async function claimTestDatabaseName(
  adminUrl: string,
  makeName: () => string = newDatabaseName,
): Promise<string> {
  return serial(async () => {
    const owner = await ensureOwner(adminUrl);
    try {
      for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
        const name = makeName();
        if (owner.names.has(name)) continue;
        if (await tryLock(owner.client, "database", name)) {
          owner.names.add(name);
          return name;
        }
      }
      throw new Error(
        `Could not take the lock of a new test database name after ${CLAIM_ATTEMPTS} attempts`,
      );
    } finally {
      await closeIfIdle(adminUrl, owner);
    }
  });
}

export async function ownerClient(adminUrl: string): Promise<Client> {
  return (await serial(() => ensureOwner(adminUrl))).client;
}

/** Suelta el candado de un nombre y, si ya no queda ninguna base, cierra la conexión. */
export async function releaseName(adminUrl: string, name: string): Promise<void> {
  await serial(async () => {
    const owner = owners.get(adminUrl);
    if (!owner) return;
    owner.names.delete(name);
    await unlock(owner.client, "database", name).catch(() => {});
    await closeIfIdle(adminUrl, owner);
  });
}
