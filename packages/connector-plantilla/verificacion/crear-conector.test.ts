/**
 * La prueba de "terminada" de las tareas 20 y 27 de F1 (ADR 0044, ADR 0081): alguien crea un
 * conector nuevo a partir de la plantilla, le corre la suite de conformidad, y se mide qué
 * archivos quedaron cambiados fuera de la carpeta del conector y si la app lo ve.
 *
 * Todo pasa en una copia desechable del repo (los archivos que git conoce, sin `node_modules`),
 * con `pnpm install --offline`, así que ni el árbol vivo ni su lockfile se tocan. Lo que la copia
 * dice que cambió sale de comparar el contenido de cada archivo antes y después (sin lo que git
 * ignora, como el registro que la app genera en cada build), no de una lista escrita aquí.
 *
 * Lo que se mide:
 * 1. Crear el conector, instalar y que pase la suite: solo cambia su carpeta y el lockfile, que
 *    `pnpm` genera solo. Sin tocar `apps/web/package.json` ni `connectors.ts`.
 * 2. Que la app lo ve: la regla de dependencias pasa sin declararlo a mano, el registro que se
 *    genera lo importa, los tipos de la app compilan y su registro lo lista. Un conector nuevo
 *    sin lockfile actualizado, o un cambio al `.pnpmfile.cjs` sin su huella, no pasan.
 *
 * Lo que no corre aquí, por pesado (el `build` de la app y los recorridos de punta a punta con
 * el conector instalado), lo corren el CI y el control local; ver el ADR 0081.
 *
 * Esta carpeta (`verificacion/`) no se copia a un conector nuevo.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const NEW_ID = "hojas-inventadas";
const NEW_DIR = `packages/connector-${NEW_ID}`;
const NEW_FACTORY = "createHojasInventadasConnector";
const NEW_SPECIFIER = `@mixto/connector-${NEW_ID}`;
const GENERATED_REGISTRY = "apps/web/src/server/connectors.generated.ts";
const GUIDE = "docs/connectors/guide.md";

/** Los comandos corren como si fueran de la copia, no de la prueba que los lanza. */
function run(cwd: string, command: string, args: readonly string[]): string {
  const env = { ...process.env };
  // pnpm resuelve las rutas del comando de conformidad desde donde se escribió (`INIT_CWD`).
  delete env.INIT_CWD;
  try {
    return execFileSync(command, [...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const out = error as { stdout?: string; stderr?: string };
    throw new Error(
      `${command} ${args.join(" ")} falló:\n${out.stdout ?? ""}\n${out.stderr ?? ""}`,
    );
  }
}

/** Un comando que tiene que fallar: devuelve lo que escribió al fallar. */
function runFailing(cwd: string, command: string, args: readonly string[]): string {
  try {
    run(cwd, command, args);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`${command} ${args.join(" ")} tenía que fallar y pasó`);
}

/** Los archivos que git conoce (sin lo ignorado) más los nuevos que no están ignorados. */
function trackedFiles(root: string): string[] {
  return run(root, "git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
}

/**
 * El contenido de cada archivo que git conoce o no ignora, por su hash, para saber después
 * cuáles cambiaron.
 */
function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of trackedFiles(root)) {
    out.set(
      file,
      createHash("sha256")
        .update(readFileSync(join(root, file)))
        .digest("hex"),
    );
  }
  return out;
}

/** Lo que cambió entre dos fotos: archivos nuevos, cambiados y borrados. */
function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((name) => before.get(name) !== after.get(name)).sort();
}

describe("crear un conector nuevo a partir de la plantilla", () => {
  let copy = "";
  let changed: string[] = [];
  let staleLockfile = "";
  let staleFrozenInstall = "";
  let pnpmfileEdited = "";
  let conformance = "";
  let discovered = "";
  let generated = "";
  let generatedFile = "";
  let appTypes = "";
  let appRegistry = "";
  let halfMade = "";
  let imageCases = "";
  let imageCaseFile = "";

  beforeAll(() => {
    copy = mkdtempSync(join(tmpdir(), "mixto-conector-nuevo-"));
    for (const file of trackedFiles(REPO)) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      cpSync(join(REPO, file), join(copy, file));
    }
    // `check-agnostic` lee la lista de archivos de git.
    run(copy, "git", ["init", "-q"]);
    run(copy, "git", ["add", "-A"]);
    // La app instalada tal como está: la copia parte de un repo en el que la app ya lleva sus
    // conectores. (`--offline`: el almacén de pnpm ya tiene todo.)
    run(copy, "pnpm", ["install", "--offline", "--frozen-lockfile"]);
    const before = snapshot(copy);

    // 1. Lo que dice la guía: crear la carpeta, instalar y probar.
    run(copy, "node", ["scripts/new-connector.mjs", NEW_ID]);

    // Antes de instalar, el lockfile no sabe del conector nuevo: la regla de dependencias lo dice
    // (la app lo lleva por `.pnpmfile.cjs`, y el lockfile tiene que calzar con eso), y una
    // instalación con el lockfile congelado no pasa.
    staleLockfile = runFailing(copy, "node", ["scripts/check-deps.mjs"]);
    staleFrozenInstall = runFailing(copy, "pnpm", ["install", "--offline", "--frozen-lockfile"]);

    // Resolver de nuevo pide el índice de versiones de cada paquete, que una máquina recién
    // instalada (CI, o un equipo nuevo) no tiene guardado: `--prefer-offline` usa el guardado y
    // solo pide a la red lo que falte.
    run(copy, "pnpm", ["install", "--prefer-offline", "--no-frozen-lockfile"]);
    run(copy, "pnpm", ["--filter", `@mixto/connector-${NEW_ID}`, "typecheck"]);
    run(copy, "pnpm", ["--filter", `@mixto/connector-${NEW_ID}`, "test"]);
    // La suite por comando, como la corre el CI (descubre el arnés en el package.json).
    discovered = run(copy, "node", ["scripts/conformance-connectors.mjs", `connector-${NEW_ID}`]);
    conformance = run(copy, "pnpm", [
      "conformance",
      `${NEW_DIR}/src/testing/harness.ts#hojasInventadasHarness`,
    ]);
    // Las reglas del repo que mira `pnpm lint` y `pnpm check:agnostic`, sin declarar el conector
    // en la app: nadie lo escribió en `apps/web/package.json`.
    run(copy, "pnpm", ["exec", "biome", "check", NEW_DIR]);
    run(copy, "node", ["scripts/check-deps.mjs"]);
    run(copy, "node", ["scripts/check-agnostic.mjs"]);

    // El caso de la imagen del servidor viaja con el conector: la prueba de la imagen lo descubre
    // igual que el registro, sin tocar `deploy/` (ADR 0087).
    imageCaseFile = readFileSync(join(copy, NEW_DIR, "imagen/caso.mjs"), "utf8");
    imageCases = run(copy, "node", [
      "--input-type=module",
      "-e",
      'import { loadCases } from "./scripts/image-cases.mjs"; const casos = await loadCases(process.cwd()); console.log(JSON.stringify(casos.map((c) => c.connectorId)));',
    ]);

    // 2. La app lo ve, sin otro cambio: se arma su registro, compilan sus tipos y lo lista.
    generated = run(copy, "node", ["scripts/generate-connectors.mjs", "apps/web"]);
    generatedFile = readFileSync(join(copy, GENERATED_REGISTRY), "utf8");
    // Lo que cambió hasta aquí (sin la prueba de apoyo que se escribe después).
    changed = changes(before, snapshot(copy));
    appTypes = run(copy, "pnpm", ["--filter", "@mixto/web", "typecheck"]);
    writeFileSync(
      join(copy, "apps/web/src/server/conector-nuevo.test.ts"),
      `import { expect, it } from "vitest";
import { getConnectorRegistry } from "./connectors";

it("el registro de la app lista el conector nuevo, con su manifiesto", () => {
  const ids = getConnectorRegistry().list().map((manifest) => manifest.id);
  expect(ids).toContain("${NEW_ID}");
  expect(ids.length).toBeGreaterThan(4);
});
`,
    );
    appRegistry = run(copy, "pnpm", [
      "--filter",
      "@mixto/web",
      "exec",
      "vitest",
      "run",
      "src/server/conector-nuevo.test.ts",
    ]);

    rmSync(join(copy, "apps/web/src/server/conector-nuevo.test.ts"));

    // 3. Un cambio al `.pnpmfile.cjs` sin su huella en el lockfile no se instala congelado.
    const pnpmfile = join(copy, ".pnpmfile.cjs");
    writeFileSync(pnpmfile, `${readFileSync(pnpmfile, "utf8")}\n// cambio sin lockfile\n`);
    pnpmfileEdited = runFailing(copy, "pnpm", ["install", "--offline", "--frozen-lockfile"]);

    // 4. Un conector a medias detiene el armado con un error que lo nombra.
    writeFileSync(join(copy, NEW_DIR, "package.json"), "{}\n");
    halfMade = runFailing(copy, "node", ["scripts/generate-connectors.mjs", "apps/web"]);
  }, 400_000);

  // Borrar una copia del repo con todo instalado es trabajo que la prueba necesita (ADR 0207): con
  // la máquina cargada pasa los 10 s que un gancho trae de fábrica.
  afterAll(() => {
    if (copy !== "") rmSync(copy, { recursive: true, force: true });
  }, 120_000);

  it("el conector nuevo pasa la suite de conformidad, por comando y descubierto por el CI", () => {
    expect(conformance).toMatch(/Passed: \d+ passed, 0 failed/);
    // Pasar sin que casi nada corra no prueba nada: la plantilla pasa 16 y se le exigen 15.
    const passed = Number(/Passed: (\d+) passed/.exec(conformance)?.[1]);
    expect(passed).toBeGreaterThanOrEqual(15);
    expect(discovered).toMatch(/Harnesses run: 1, with failures: 0/);
  });

  it("sumar un conector no cambia ningún archivo fuera de su carpeta, salvo el lockfile", () => {
    const outside = changed.filter((file) => !file.startsWith(`${NEW_DIR}/`));
    // `pnpm-lock.yaml` lo escribe `pnpm install` al sumar un paquete al workspace: nadie lo edita
    // a mano, pero sí cambia. Ni `apps/web/package.json` ni `connectors.ts` cambian: la app lleva
    // los conectores por `.pnpmfile.cjs` (ADR 0081). Si aquí aparece otro archivo, algo volvió a
    // necesitar un cambio afuera: hay que automatizarlo o sumarlo a la guía y a este número.
    expect(outside).toEqual(["pnpm-lock.yaml"]);
    expect(changed.filter((file) => file.startsWith(`${NEW_DIR}/`)).length).toBeGreaterThan(5);
    // El lockfile ahora lleva el conector, también como dependencia de la app.
    const lock = readFileSync(join(copy, "pnpm-lock.yaml"), "utf8");
    expect(lock).toMatch(new RegExp(`apps/web:[\\s\\S]*?'${NEW_SPECIFIER}':`));
  });

  it("la app lo ve: su registro lo importa, compila y lo lista", () => {
    expect(generated).toContain(NEW_SPECIFIER);
    expect(generatedFile).toContain(`from "${NEW_SPECIFIER}"`);
    expect(generatedFile).toContain(`factory: "${NEW_FACTORY}"`);
    // Los cuatro de hoy siguen, en orden fijo, y la plantilla no entra.
    expect(generatedFile).toContain('"@mixto/connector-postgres"');
    expect(generatedFile).not.toContain("connector-plantilla");
    expect(appTypes).toContain("tsc --noEmit");
    expect(appRegistry).toMatch(/1 passed/);
  });

  it("trae su caso de la imagen del servidor y la prueba de la imagen lo descubre", () => {
    expect(imageCaseFile).toContain(`connectorId = "${NEW_ID}"`);
    expect(imageCaseFile).not.toContain("plantilla");
    // Los cuatro de hoy y el nuevo, cada uno con su caso: sin una lista que anotar en `deploy/`.
    expect(JSON.parse(imageCases.trim())).toContain(NEW_ID);
    expect(JSON.parse(imageCases.trim()).length).toBeGreaterThan(4);
  });

  it("el lockfile y el .pnpmfile.cjs están custodiados", () => {
    // Sin instalar, el lockfile no calza con lo que la app lleva.
    expect(staleLockfile).toContain(
      `pnpm-lock.yaml does not install ${NEW_SPECIFIER} for apps/web`,
    );
    expect(staleFrozenInstall).toMatch(/frozen|lockfile/i);
    // Cambiar el `.pnpmfile.cjs` sin su huella en el lockfile no se instala congelado.
    expect(pnpmfileEdited).toContain("pnpmfileChecksum");
  });

  it("un conector a medias detiene el armado y dice cuál es", () => {
    expect(halfMade).toContain(`packages/connector-${NEW_ID}/package.json`);
    expect(halfMade).toContain("Badly built connectors");
  });

  it("no hay un lugar que anote los conectores, y la guía nombra el archivo que cambia", () => {
    const references = readdirSync(join(REPO, "packages"))
      .filter((dir) => dir.startsWith("connector-") && dir !== "connector-plantilla")
      .map((dir) => `@mixto/${dir}`);
    expect(references.length).toBeGreaterThan(2);
    const sites = trackedFiles(REPO)
      .filter((file) => !file.startsWith("docs/") && !file.startsWith("packages/connector-"))
      .filter((file) => file !== "pnpm-lock.yaml" && !/\.(test|spec)\.[cm]?[tj]sx?$/.test(file))
      .filter((file) => {
        const text = readFileSync(join(REPO, file), "utf8");
        return references.some((name) => text.includes(name));
      })
      .sort();
    expect(sites).toEqual([]);

    const guide = readFileSync(join(REPO, GUIDE), "utf8");
    for (const file of [...sites, "pnpm-lock.yaml", ".pnpmfile.cjs"]) {
      expect(guide, `la guía no nombra ${file}`).toContain(file);
    }
    for (const command of ["pnpm connector:new", "pnpm conformance", "pnpm check:agnostic"]) {
      expect(guide, `la guía no explica ${command}`).toContain(command);
    }
  });
});
