/**
 * Proceso hijo de las pruebas de la limpieza (`test-database-cleanup.test.ts`): crea una base de
 * prueba con el `createTestDatabase` de verdad y se comporta según el modo:
 * - `orphan`: crea además un rol de lectura con permisos en la base, escribe los dos nombres en
 *   la salida y sale sin borrar nada, como una corrida cortada a la mitad.
 * - `alive`: lo mismo, pero se queda vivo, con su conexión y sus candados, hasta que el padre lo
 *   mate.
 * - `next`: la corrida siguiente. Solo crea su base y la borra, como cualquier archivo de pruebas;
 *   no llama a la limpieza por su cuenta.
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
// Rol y permisos en una sola sentencia múltiple: una transacción, como en el almacén.
await test.db.$client.query(
  `create role "${role}" login; create schema fixture_data; grant usage on schema fixture_data to "${role}"`,
);
process.stdout.write(
  `${JSON.stringify({ database: new URL(test.url).pathname.slice(1), role })}\n`,
);
if (mode === "orphan") process.exit(0);
setInterval(() => {}, 1 << 30);
