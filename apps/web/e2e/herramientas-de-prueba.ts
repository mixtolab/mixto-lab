/**
 * Se carga antes que la app en la instalación de los recorridos con conectores de mentira
 * (`serve.ts conectores`). Deja armado el registro de herramientas de agente del proceso con las dos
 * de prueba. La app usa el registro que encuentra (`server/agent-door/registry.ts`) en lugar de
 * armar el suyo: el producto no cambia ni lleva código de prueba.
 *
 * `serve.ts` lo arma con esbuild en un archivo suelto y lo pasa a Node con `--import`.
 */
import { buildToolRegistry } from "../src/server/agent-door/registry";
import { fakeTools } from "../src/server/agent-door/testing/tools";

const holder = globalThis as typeof globalThis & { __mixtoToolRegistry?: unknown };
holder.__mixtoToolRegistry = buildToolRegistry(fakeTools);
