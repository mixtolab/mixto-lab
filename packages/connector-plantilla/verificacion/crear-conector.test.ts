/**
 * The "done" test of tasks 20 and 27 of F1 (ADR 0044, ADR 0081): someone creates a new connector
 * from the template, runs the conformance suite on it, and it is measured which files ended up
 * changed outside the connector folder and whether the app sees it.
 *
 * Everything happens in a disposable copy of the repo (the files git knows, without
 * `node_modules`), with `pnpm install --offline`, so neither the live tree nor its lockfile are
 * touched. What the copy says changed comes from comparing the content of each file before and
 * after (without what git ignores, like the registry the app generates on each build), not from a
 * list written here.
 *
 * What is measured:
 * 1. Creating the connector, installing and passing the suite: only its folder and the lockfile
 *    change, which
 *    `pnpm` generates by itself. Without touching `apps/web/package.json` or `connectors.ts`.
 * 2. That the app sees it: the dependency rule passes without declaring it by hand, the generated
 *    registry imports it, the app types compile and its registry lists it. A new connector
 *    without an updated lockfile, or a change to `.pnpmfile.cjs` without its fingerprint, do not pass.
 *
 * What does not run here, for being heavy (the app `build` and the end-to-end walkthroughs with the
 * connector installed), is run by CI and the local control; see ADR 0081.
 *
 * This folder (`verificacion/`) is not copied into a new connector.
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

/** The commands run as if they were of the copy, not of the test that launches them. */
function run(cwd: string, command: string, args: readonly string[]): string {
  const env = { ...process.env };
  // pnpm resolves the paths of the conformance command from where it was typed (`INIT_CWD`).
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

/** A command that has to fail: returns what it wrote on failing. */
function runFailing(cwd: string, command: string, args: readonly string[]): string {
  try {
    run(cwd, command, args);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`${command} ${args.join(" ")} tenía que fallar y pasó`);
}

/** The files git knows (without the ignored) plus the new ones that are not ignored. */
function trackedFiles(root: string): string[] {
  return run(root, "git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
}

/**
 * The content of each file git knows or does not ignore, by its hash, to know afterwards which
 * changed.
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

/** What changed between two snapshots: new, changed and deleted files. */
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
    // `check-agnostic` reads the file list from git.
    run(copy, "git", ["init", "-q"]);
    run(copy, "git", ["add", "-A"]);
    // The app installed as it is: the copy starts from a repo in which the app already carries its
    // connectors. (`--offline`: the pnpm store already has everything.)
    run(copy, "pnpm", ["install", "--offline", "--frozen-lockfile"]);
    const before = snapshot(copy);

    // 1. What the guide says: create the folder, install and test.
    run(copy, "node", ["scripts/new-connector.mjs", NEW_ID]);

    // Before installing, the lockfile does not know of the new connector: the dependency rule says
    // so (the app carries it by `.pnpmfile.cjs`, and the lockfile has to match that), and an
    // install with a frozen lockfile does not pass.
    staleLockfile = runFailing(copy, "node", ["scripts/check-deps.mjs"]);
    staleFrozenInstall = runFailing(copy, "pnpm", ["install", "--offline", "--frozen-lockfile"]);

    // Resolving again asks for the version index of each package, which a freshly installed machine
    // (CI, or a new machine) does not have saved: `--prefer-offline` uses the saved one and only
    // asks the network for what is missing.
    run(copy, "pnpm", ["install", "--prefer-offline", "--no-frozen-lockfile"]);
    run(copy, "pnpm", ["--filter", `@mixto/connector-${NEW_ID}`, "typecheck"]);
    run(copy, "pnpm", ["--filter", `@mixto/connector-${NEW_ID}`, "test"]);
    // The suite by command, as CI runs it (it discovers the harness in package.json).
    discovered = run(copy, "node", ["scripts/conformance-connectors.mjs", `connector-${NEW_ID}`]);
    conformance = run(copy, "pnpm", [
      "conformance",
      `${NEW_DIR}/src/testing/harness.ts#hojasInventadasHarness`,
    ]);
    // The repo rules that `pnpm lint` and `pnpm check:agnostic` look at, without declaring the
    // connector in the app: nobody wrote it in `apps/web/package.json`.
    run(copy, "pnpm", ["exec", "biome", "check", NEW_DIR]);
    run(copy, "node", ["scripts/check-deps.mjs"]);
    run(copy, "node", ["scripts/check-agnostic.mjs"]);

    // The server image case travels with the connector: the image test discovers it like the
    // registry, without touching `deploy/` (ADR 0087).
    imageCaseFile = readFileSync(join(copy, NEW_DIR, "imagen/caso.mjs"), "utf8");
    imageCases = run(copy, "node", [
      "--input-type=module",
      "-e",
      'import { loadCases } from "./scripts/image-cases.mjs"; const casos = await loadCases(process.cwd()); console.log(JSON.stringify(casos.map((c) => c.connectorId)));',
    ]);

    // 2. The app sees it, without another change: its registry is built, its types compile and it
    //    lists it.
    generated = run(copy, "node", ["scripts/generate-connectors.mjs", "apps/web"]);
    generatedFile = readFileSync(join(copy, GENERATED_REGISTRY), "utf8");
    // What changed up to here (without the support test written afterwards).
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

    // 3. A change to `.pnpmfile.cjs` without its fingerprint in the lockfile is not installed
    //    frozen.
    const pnpmfile = join(copy, ".pnpmfile.cjs");
    writeFileSync(pnpmfile, `${readFileSync(pnpmfile, "utf8")}\n// cambio sin lockfile\n`);
    pnpmfileEdited = runFailing(copy, "pnpm", ["install", "--offline", "--frozen-lockfile"]);

    // 4. A half-done connector stops the build with an error that names it.
    writeFileSync(join(copy, NEW_DIR, "package.json"), "{}\n");
    halfMade = runFailing(copy, "node", ["scripts/generate-connectors.mjs", "apps/web"]);
  }, 400_000);

  // Deleting a copy of the repo with everything installed is work the test needs (ADR 0207): with
  // the machine loaded it passes the 10 s a hook brings by default.
  afterAll(() => {
    if (copy !== "") rmSync(copy, { recursive: true, force: true });
  }, 120_000);

  it("el conector nuevo pasa la suite de conformidad, por comando y descubierto por el CI", () => {
    expect(conformance).toMatch(/Passed: \d+ passed, 0 failed/);
    // Passing without almost anything running proves nothing: the template passes 16 and 15 are
    // demanded of it.
    const passed = Number(/Passed: (\d+) passed/.exec(conformance)?.[1]);
    expect(passed).toBeGreaterThanOrEqual(15);
    expect(discovered).toMatch(/Harnesses run: 1, with failures: 0/);
  });

  it("sumar un conector no cambia ningún archivo fuera de su carpeta, salvo el lockfile", () => {
    const outside = changed.filter((file) => !file.startsWith(`${NEW_DIR}/`));
    // `pnpm-lock.yaml` is written by `pnpm install` on adding a package to the workspace: nobody
    // edits it by hand, but it does change. Neither `apps/web/package.json` nor `connectors.ts`
    // change: the app carries the connectors by `.pnpmfile.cjs` (ADR 0081). If another file shows
    // up here, something needed a change outside again: it has to be automated or added to the
    // guide and to this number.
    expect(outside).toEqual(["pnpm-lock.yaml"]);
    expect(changed.filter((file) => file.startsWith(`${NEW_DIR}/`)).length).toBeGreaterThan(5);
    // The lockfile now carries the connector, also as a dependency of the app.
    const lock = readFileSync(join(copy, "pnpm-lock.yaml"), "utf8");
    expect(lock).toMatch(new RegExp(`apps/web:[\\s\\S]*?'${NEW_SPECIFIER}':`));
  });

  it("la app lo ve: su registro lo importa, compila y lo lista", () => {
    expect(generated).toContain(NEW_SPECIFIER);
    expect(generatedFile).toContain(`from "${NEW_SPECIFIER}"`);
    expect(generatedFile).toContain(`factory: "${NEW_FACTORY}"`);
    // Today's four follow, in fixed order, and the template does not enter.
    expect(generatedFile).toContain('"@mixto/connector-postgres"');
    expect(generatedFile).not.toContain("connector-plantilla");
    expect(appTypes).toContain("tsc --noEmit");
    expect(appRegistry).toMatch(/1 passed/);
  });

  it("trae su caso de la imagen del servidor y la prueba de la imagen lo descubre", () => {
    expect(imageCaseFile).toContain(`connectorId = "${NEW_ID}"`);
    expect(imageCaseFile).not.toContain("plantilla");
    // Today's four and the new one, each with its case: without a list to note in `deploy/`.
    expect(JSON.parse(imageCases.trim())).toContain(NEW_ID);
    expect(JSON.parse(imageCases.trim()).length).toBeGreaterThan(4);
  });

  it("el lockfile y el .pnpmfile.cjs están custodiados", () => {
    // Without installing, the lockfile does not match what the app carries.
    expect(staleLockfile).toContain(
      `pnpm-lock.yaml does not install ${NEW_SPECIFIER} for apps/web`,
    );
    expect(staleFrozenInstall).toMatch(/frozen|lockfile/i);
    // Changing `.pnpmfile.cjs` without its fingerprint in the lockfile is not installed frozen.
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
