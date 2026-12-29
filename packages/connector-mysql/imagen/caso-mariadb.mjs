// The image case of the second connector of this package, against a real MariaDB. The steps are
// those of `caso.mjs`.
import { randomBytes } from "node:crypto";
import { DATABASE, probar } from "./caso.mjs";

/** The `id` of the connector manifest. */
export const connectorId = "mariadb";

const rootPassword = randomBytes(16).toString("hex");

/** The source's MariaDB. */
export const servicio = {
  imagen: "mariadb:11.4",
  entorno: { MARIADB_ROOT_PASSWORD: rootPassword, MARIADB_DATABASE: DATABASE },
  listo: ["mariadb", "-h", "127.0.0.1", "-uroot", `-p${rootPassword}`, "-e", "SELECT 1"],
};

export const run = (ctx) =>
  probar(ctx, {
    id: connectorId,
    cliente: "mariadb",
    clave: rootPassword,
    // The MariaDB image brings no certificate.
    sslMode: "disable",
    nombre: "MariaDB de prueba",
  });
