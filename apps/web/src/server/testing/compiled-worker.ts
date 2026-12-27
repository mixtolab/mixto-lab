/**
 * Un hilo de la app, ya compilado, para las pruebas (ADR 0263).
 *
 * El hilo de las formas es TypeScript. Con el cargador de `tsx`, cada hilo que parte compila todo lo
 * que importa antes de atender: unos 0,8 s con la máquina libre y más de 5 s con la carga de la
 * compuerta, que es el plazo entero de la prueba que lo pagaba. Aquí se compila una vez por archivo
 * de pruebas, como lo entrega Next, y el hilo parte en unos 0,1 s.
 *
 * El producto no cambia: sigue pidiendo `new URL("./shape-worker.ts", import.meta.url)`, y lo que se
 * devuelve son los argumentos que hacen que ese hilo cargue lo compilado en vez de la fuente.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export const SHAPE_WORKER = new URL("../shape-worker.ts", import.meta.url);

/**
 * Compila `source` y devuelve las opciones con que arrancar su hilo. Se llama al cargar el archivo
 * de pruebas, fuera del plazo de cualquier prueba.
 *
 * Lo compilado viaja en los argumentos del hilo y no se escribe en disco: no hay nada que borrar,
 * tampoco cuando el archivo se salta o la corrida se corta a medias.
 */
export async function compiledWorker(source: URL): Promise<{ execArgv: string[] }> {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(source)],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "error",
    // Lo que venga en CommonJS pide `require`, que un módulo no trae.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  const [bundle] = outputFiles;
  if (bundle === undefined) throw new Error(`esbuild gave no output for ${source.href}`);
  // Al cargar la fuente del hilo, Node recibe lo compilado en su lugar.
  const hook = `import { registerHooks } from "node:module";
const source = ${JSON.stringify(bundle.text)};
registerHooks({
  load(url, context, nextLoad) {
    if (url !== ${JSON.stringify(source.href)}) return nextLoad(url, context);
    return { format: "module", source, shortCircuit: true };
  },
});
`;
  return { execArgv: ["--import", `data:text/javascript,${encodeURIComponent(hook)}`] };
}
