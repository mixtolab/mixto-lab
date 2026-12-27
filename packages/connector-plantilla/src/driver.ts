/**
 * El driver de verdad: aquí va el código que habla con tu fuente. Mientras no lo escribas, el
 * conector no se puede usar en una instalación (la suite de conformidad corre con el de mentira
 * de `testing/fake-source.ts`, y por eso pasa).
 *
 * Reglas que no se negocian (las comprueba la suite y la regla 5 de `pnpm lint`):
 * - La red: el destino sale de `context.network.endpoint`, y un servicio HTTP, de
 *   `context.network.fetch`. Nada de `net`, `http` ni el `fetch` global.
 * - Los errores de la fuente se traducen a las siete clases con `SourceError`, con un mensaje
 *   fijo en inglés que no nombra tablas ni valores; el mensaje de la fuente va en `sourceMessage`.
 * - Un secreto nunca se escribe en un error ni en el registro.
 */
import { SourceError } from "@mixto/connectors";
import type { SourceDriver } from "./source";

// Si tu fuente es local (un archivo del servidor, algo embebido) no hay servidor que encontrar:
// en vez de `resolve` y `connect`, entrega solo `open(config, context)` (`LocalDriver`, en
// `source.ts`), declara `local_files` en el manifiesto y quita `outbound_network`.
export const plantillaDriver: SourceDriver = {
  async resolve(config, context) {
    return context.network.endpoint({ host: config.host, port: config.port });
  },

  async connect() {
    // TODO(autor): abre la conexión a la fuente y devuelve un `SourceLink`.
    throw new SourceError("unavailable", "This connector has no driver for its source yet");
  },
};
