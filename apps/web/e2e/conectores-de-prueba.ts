/**
 * Se carga antes que la app en la instalación de los recorridos con conectores de mentira
 * (`serve.ts conectores`). Deja armado el registro de conectores del proceso con la fuente de
 * prueba de `@mixto/connectors/testing`, que pide un secreto de varias líneas y repite sus
 * secretos en todo lo que devuelve. La app usa el registro que encuentra (`server/connectors.ts`)
 * en lugar de armar el suyo: el producto no cambia ni lleva código de prueba.
 *
 * `serve.ts` lo arma con esbuild en un archivo suelto y lo pasa a Node con `--import`.
 */
import { createConnectorRegistry } from "@mixto/connectors";
import { createLeakyConnector } from "@mixto/connectors/testing";

const registry = createConnectorRegistry();
registry.register(createLeakyConnector());

const holder = globalThis as typeof globalThis & { __mixtoConnectorRegistry?: unknown };
holder.__mixtoConnectorRegistry = registry;
