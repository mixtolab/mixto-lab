/**
 * Se carga antes que la app en la instalación de los recorridos (`serve.ts`), y solo ahí: deja
 * armada la red de las imágenes del proceso (ADR 0212) con un único origen de prueba,
 * `FLOWS_IMAGE_ORIGIN_HOST`, que lleva al servidor de imágenes que levanta el recorrido en esta
 * máquina (`FLOWS_IMAGE_ORIGIN_PORT`). Cualquier otro destino se rechaza como prohibido.
 *
 * Por qué así: la puerta de producción no llega nunca a esta máquina ni a la red privada, y no
 * tiene ajuste para hacerlo. El recorrido necesita un origen ajeno que viva aquí, así que lo trae
 * este archivo, que no es parte de la app: no está en `src/`, ningún armado lo lleva y
 * `scripts/widgets-de-prueba-en-armado.mjs` falla si su marca aparece en uno. La app usa la red
 * que encuentra en el proceso (`getImageNetwork`) igual que el registro de conectores
 * (`conectores-de-prueba.ts`): el producto no cambia ni lleva código de prueba.
 *
 * `serve.ts` lo arma con esbuild en un archivo suelto y lo pasa a Node con `--import`.
 */
import { type ConnectorNetwork, SourceError } from "@mixto/connectors";
import { FLOWS_IMAGE_ORIGIN_HOST, FLOWS_IMAGE_ORIGIN_PORT } from "./env";

/** La marca de este arnés: si aparece en un armado, el armado trae código de prueba. */
export const TEST_IMAGE_ORIGIN_MARK = "mx-marca-prueba-origen-imagenes";

const local = `http://127.0.0.1:${FLOWS_IMAGE_ORIGIN_PORT}`;

const network: ConnectorNetwork = {
  endpoint: () =>
    Promise.reject(new SourceError("configuration", "The test image network only fetches")),
  async fetch(input, init) {
    const url = new URL(String(input));
    if (url.protocol !== "https:" || url.hostname !== FLOWS_IMAGE_ORIGIN_HOST || url.port !== "") {
      throw new SourceError("configuration", "Only the test image origin is reachable", {
        sourceMessage: `${TEST_IMAGE_ORIGIN_MARK}: ${url.hostname} is not the test image origin`,
      });
    }
    // Lo que manda la app (cabeceras, redirección a mano, plazo) llega tal cual al servidor.
    return fetch(new URL(`${url.pathname}${url.search}`, local), { ...init, redirect: "manual" });
  },
};

const holder = globalThis as typeof globalThis & { __mixtoImageNetwork?: ConnectorNetwork };
holder.__mixtoImageNetwork = network;
