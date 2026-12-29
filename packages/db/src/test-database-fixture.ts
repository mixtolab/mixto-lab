/**
 * Child process of the cleanup tests (`test-database-cleanup.test.ts`): it creates a test database
 * with the real `createTestDatabase` and behaves according to the mode:
 * - `orphan`: it also creates a read role with permissions on the database, writes both names to
 *   the output and exits without deleting anything, like a run cut halfway.
 * - `alive`: the same, but it stays alive, with its connection and its locks, until the parent
 *   kills it.
 * - `next`: the next run. It only creates its database and deletes it, like any test file;
 *   it does not call the cleanup on its own.
 */
import { createTestDatabase } from "./test-database";

const mode = process.argv[2];
const role = process.argv[3];
if (mode === "next") {
  const own = await createTestDatabase({ migrate: false });
  await own.drop();
  process.exit(0);
}
if ((mode !== "orphan" && mode !== "alive") || !role) {
  process.stderr.write("uso: test-database-fixture <orphan|alive> <rol> | next\n");
  process.exit(2);
}

const test = await createTestDatabase({ migrate: false });
// Role and permissions in a single multiple statement: one transaction, as in the store.
await test.db.$client.query(
  `create role "${role}" login; create schema fixture_data; grant usage on schema fixture_data to "${role}"`,
);
process.stdout.write(
  `${JSON.stringify({ database: new URL(test.url).pathname.slice(1), role })}\n`,
);
if (mode === "orphan") process.exit(0);
setInterval(() => {}, 1 << 30);
