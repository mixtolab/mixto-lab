/**
 * A thread of the app, already compiled, for the tests (ADR 0263).
 *
 * The shapes thread is TypeScript. With the `tsx` loader, each thread that starts compiles
 * everything it imports before serving: some 0.8 s with the machine free and more than 5 s with the
 * test gate load, which is the whole deadline of the test that paid it. Here it is compiled once per
 * test file, as Next delivers it, and the thread starts in some 0.1 s.
 *
 * The product does not change: it still asks `new URL("./shape-worker.ts", import.meta.url)`, and
 * what is returned are the arguments that make that thread load the compiled code instead of the
 * source.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export const SHAPE_WORKER = new URL("../shape-worker.ts", import.meta.url);

/**
 * Compiles `source` and returns the options to start its thread with. It is called on loading the
 * test file, outside the deadline of any test.
 *
 * The compiled code travels in the thread arguments and is not written to disk: there is nothing to
 * delete, not even when the file is skipped or the run is cut halfway.
 */
export async function compiledWorker(source: URL): Promise<{ execArgv: string[] }> {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(source)],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "error",
    // What comes in CommonJS asks for `require`, which a module does not bring.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  const [bundle] = outputFiles;
  if (bundle === undefined) throw new Error(`esbuild gave no output for ${source.href}`);
  // On loading the thread source, Node receives the compiled code instead.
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
