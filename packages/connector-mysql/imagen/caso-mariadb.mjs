// El caso de la imagen del segundo conector de este paquete, contra un MariaDB de verdad. Los pasos
// son los de `caso.mjs`.
import { randomBytes } from "node:crypto";
import { DATABASE, probar } from "./caso.mjs";

/** El `id` del manifiesto del conector. */
export const connectorId = "mariadb";

const rootPassword = randomBytes(16).toString("hex");

/** El MariaDB de la fuente. */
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
    // La imagen de MariaDB no trae certificado.
    sslMode: "disable",
    nombre: "MariaDB de prueba",
  });
