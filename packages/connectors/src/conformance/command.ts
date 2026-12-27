/**
 * El comando de la suite de conformidad:
 *
 *   pnpm conformance <archivo>[#nombre] [--only id,id]
 *
 * `<archivo>` es un módulo que exporta lo que prueba un conector (`ConformanceHarness`), o una
 * función que lo arma. Sin `#nombre` se usa lo que exporta por defecto, o su única exportación.
 * La ruta se lee desde la carpeta donde se escribió el comando.
 *
 * Sale con 0 si pasa todo, con 1 si algo falla y con 2 si el comando está mal escrito.
 */
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CheckId } from "./checks";
import type { ConformanceHarness } from "./harness";
import { formatReport, isCheckId, runConformance } from "./run";
import { describeError } from "./scope";

export const USAGE = "conformance <module>[#export] [--only check,check]";

export interface CommandIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Carga un módulo. Las pruebas lo cambian para no tocar el disco. */
  load?: (specifier: string) => Promise<Record<string, unknown>>;
}

function isHarness(value: unknown): value is ConformanceHarness {
  return (
    value !== null &&
    typeof value === "object" &&
    "connector" in value &&
    typeof Reflect.get(value, "start") === "function"
  );
}

/** Lo exportado, o lo que devuelve si es una función que arma el arnés. */
async function harnessFrom(exported: unknown): Promise<ConformanceHarness | null> {
  const value: unknown = typeof exported === "function" ? await exported() : exported;
  return isHarness(value) ? value : null;
}

function parseArgs(argv: readonly string[]): { target: string; only?: CheckId[] } | string {
  const args = argv.filter((arg) => arg !== "--");
  let target: string | undefined;
  let only: CheckId[] | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--only") {
      const list = (args[index + 1] ?? "").split(",").filter((id) => id !== "");
      const unknown = list.filter((id) => !isCheckId(id));
      if (list.length === 0 || unknown.length > 0) {
        return `unknown checks: ${unknown.join(", ") || "(none given)"}`;
      }
      only = list.filter(isCheckId);
      index += 1;
    } else if (arg.startsWith("-") || target !== undefined) {
      return `unexpected argument: ${arg}`;
    } else {
      target = arg;
    }
  }
  if (target === undefined) return "missing the module to test";
  return only ? { target, only } : { target };
}

export async function runConformanceCommand(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: CommandIo,
): Promise<number> {
  const parsed = parseArgs(argv);
  if (typeof parsed === "string") {
    io.err(`${parsed}\nusage: ${USAGE}`);
    return 2;
  }
  const [file = "", exportName] = parsed.target.split("#");
  // pnpm corre el comando en la carpeta del paquete; la ruta se escribió en otra.
  const base = env.INIT_CWD ?? process.cwd();
  const path = isAbsolute(file) ? file : resolve(base, file);
  const load = io.load ?? ((specifier: string) => import(specifier));
  let module: Record<string, unknown>;
  try {
    module = await load(pathToFileURL(path).href);
  } catch (error) {
    io.err(`could not load ${path}: ${describeError(error)}`);
    return 2;
  }
  const names = Object.keys(module);
  const chosen =
    exportName ??
    (names.includes("default") ? "default" : names.length === 1 ? names[0] : undefined);
  if (chosen === undefined || !Object.hasOwn(module, chosen)) {
    io.err(
      `say which export to test: ${parsed.target}#<name>, one of: ${names.join(", ") || "(none)"}`,
    );
    return 2;
  }
  let harness: ConformanceHarness | null;
  try {
    harness = await harnessFrom(module[chosen]);
  } catch (error) {
    io.err(`the export "${chosen}" failed to build: ${describeError(error)}`);
    return 2;
  }
  if (!harness) {
    io.err(`the export "${chosen}" is not a conformance harness (connector and start)`);
    return 2;
  }
  const report = await runConformance(harness, parsed.only ? { only: parsed.only } : {});
  io.out(formatReport(report));
  return report.ok ? 0 : 1;
}
