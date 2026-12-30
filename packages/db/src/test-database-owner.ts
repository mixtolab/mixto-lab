/**
 * The connection of each test process to the administration database, with the locks of its
 * databases (ADR 0053). Only `test-database.ts` uses it.
 */
import { Client } from "pg";
import { newDatabaseName, OWNER_APPLICATION_NAME, tryLock, unlock } from "./test-database-cleanup";

/**
 * The connection of this process to the administration database, with the locks of its databases.
 * The locks belong to the session: if the connection is lost, Postgres releases them and they have
 * to be taken again on the new one (`ensureOwner`). Between one thing and the other, a foreign
 * cleanup could delete a live database: the test fails with a clear error, no data is lost.
 */
interface Owner {
  client: Client;
  readonly names: Set<string>;
  lost: boolean;
}

const owners = new Map<string, Owner>();
let lifecycle: Promise<unknown> = Promise.resolve();

/** Opening, reopening and closing the owner connection happen one at a time. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(work, work);
  lifecycle = run.catch(() => {});
  return run;
}

async function openOwner(adminUrl: string, names: Iterable<string>): Promise<Owner> {
  const client = new Client({
    connectionString: adminUrl,
    application_name: OWNER_APPLICATION_NAME,
    // Between containers, an idle connection can be cut without anyone closing it.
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

/** How many times a new name is tried if its lock key is already held by another. */
const CLAIM_ATTEMPTS = 5;

/**
 * Takes the lock of a new name, before the database exists. If another holds the key (two names
 * fell on the same one, or a cleanup holds it for an instant), it tries another name. `tryLock` and
 * not `pg_advisory_lock`: waiting would leave a test file hung until the deadline.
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

/** Releases the lock of a name and, if no database is left, closes the connection. */
export async function releaseName(adminUrl: string, name: string): Promise<void> {
  await serial(async () => {
    const owner = owners.get(adminUrl);
    if (!owner) return;
    owner.names.delete(name);
    await unlock(owner.client, "database", name).catch(() => {});
    await closeIfIdle(adminUrl, owner);
  });
}
