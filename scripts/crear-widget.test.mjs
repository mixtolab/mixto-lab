// La prueba de "terminada" de la tarea 9 de F2 (ADR 0166, el patrón del ADR 0081): alguien suma un
// tipo de widget en su propia carpeta y aparece en el registro de la app, sin tocar ningún archivo
// de la app. Fuera de su carpeta solo cambia `pnpm-lock.yaml`.
//
// Todo pasa en una copia desechable del repo (los archivos que git conoce, sin `node_modules`),
// con `pnpm install`: ni el árbol vivo ni su lockfile se tocan. Lo que cambió sale de
// comparar el contenido de cada archivo antes y después, no de una lista escrita aquí.
import assert from "node:assert/strict";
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
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const TYPE = "medidor-inventado";
const DIR = `packages/widget-${TYPE}`;
/** Cada comando tiene plazo: lo corta Node si se cuelga. */
const COMMAND_MS = 240_000;

function run(cwd, command, args) {
  const env = { ...process.env };
  delete env.INIT_CWD;
  try {
    return execFileSync(command, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: COMMAND_MS,
    });
  } catch (error) {
    throw new Error(
      `${command} ${args.join(" ")} falló:\n${error.stdout ?? ""}\n${error.stderr ?? ""}`,
    );
  }
}

const trackedFiles = (root) =>
  run(root, "git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));

const snapshot = (root) =>
  new Map(
    trackedFiles(root).map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(root, file)))
        .digest("hex"),
    ]),
  );

const changes = (before, afterwards) =>
  [...new Set([...before.keys(), ...afterwards.keys()])]
    .filter((name) => before.get(name) !== afterwards.get(name))
    .sort();

/** El paquete que escribiría quien suma un widget. */
const FILES = {
  "package.json": `${JSON.stringify(
    {
      name: `@mixto/widget-${TYPE}`,
      version: "0.0.0",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts", "./client": "./src/client.ts" },
      dependencies: { "@mixto/widgets": "workspace:*", zod: "4.6.7" },
    },
    null,
    2,
  )}\n`,
  "tsconfig.json": `{\n  "extends": "../../tsconfig.base.json",\n  "include": ["src"]\n}\n`,
  "src/client.ts": `"use client";\n\nexport const load = () => import("./component").then((module) => module.default);\n`,
  "src/component.ts": `export default function Gauge(): null {\n  return null;\n}\n`,
  "src/index.ts": `import type { WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";

const box = { min: { w: 6, h: 2 }, recommended: { w: 6, h: 2 } };

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "${TYPE}",
    version: 1,
    name: { es: "Medidor", en: "Gauge" },
    description: { es: "Inventado.", en: "Made up." },
    icon: "square",
    category: "indicators",
    exports: [],
  },
  versions: {
    1: {
      size: { phone: box, tablet: box, desktop: box },
      data: null,
      events: {},
      areas: null,
      options: z.strictObject({}),
      optionLabels: {},
      valueLabels: {},
    },
  },
  upgrades: {},
  load,
};
`,
};

/**
 * Los tipos que la app ya lista sin activar los de prueba: todo `packages/widget-*` que no sea solo
 * de prueba (`mixto.testOnly`). Sale de las carpetas, no de una lista escrita aquí: sumar un
 * widget real no rompe esta prueba.
 */
function installedTypes() {
  const packages = join(REPO, "packages");
  return readdirSync(packages)
    .filter((name) => name.startsWith("widget-"))
    .filter((name) => {
      const manifest = JSON.parse(readFileSync(join(packages, name, "package.json"), "utf8"));
      return manifest.mixto?.testOnly !== true;
    })
    .map((name) => name.slice("widget-".length));
}

const appTest = () => `import { expect, it } from "vitest";
import { WIDGET_LOADERS } from "@/widgets-generated/client";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { buildWidgetRegistry } from "./widgets";

it("el registro de la app lista el widget nuevo, sin activar los de prueba", () => {
  const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
  expect(registry.list().map((m) => m.type)).toEqual(${JSON.stringify([...installedTypes(), TYPE].sort())});
  expect(registry.require("${TYPE}").load).toBe(WIDGET_LOADERS["${TYPE}"]);
});
`;

let copy = "";
after(() => {
  if (copy !== "") rmSync(copy, { recursive: true, force: true });
});

test("un widget nuevo en su carpeta aparece en el registro; fuera solo cambia el lockfile", () => {
  copy = mkdtempSync(join(tmpdir(), "mixto-widget-nuevo-"));
  for (const file of trackedFiles(REPO)) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(join(REPO, file), join(copy, file));
  }
  run(copy, "git", ["init", "-q"]);
  run(copy, "git", ["add", "-A"]);
  run(copy, "pnpm", ["install", "--offline", "--frozen-lockfile"]);
  const before = snapshot(copy);

  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(copy, DIR, file)), { recursive: true });
    writeFileSync(join(copy, DIR, file), text);
  }
  // Sin instalar, el lockfile no calza con lo que la app lleva.
  assert.throws(
    () => run(copy, "node", ["scripts/check-deps.mjs"]),
    new RegExp(`pnpm-lock\\.yaml no instala para apps/web @mixto/widget-${TYPE}`),
  );
  // Resolver de nuevo pide el índice de versiones de cada paquete, que una máquina recién
  // instalada (CI, o un equipo nuevo) no tiene guardado: `--prefer-offline` usa el guardado y solo
  // pide a la red lo que falte.
  run(copy, "pnpm", ["install", "--prefer-offline", "--no-frozen-lockfile"]);
  run(copy, "node", ["scripts/check-deps.mjs"]);
  run(copy, "node", ["scripts/check-agnostic.mjs"]);
  run(copy, "node", ["scripts/generar-conectores.mjs", "apps/web"]);

  const outside = changes(before, snapshot(copy)).filter((file) => !file.startsWith(`${DIR}/`));
  assert.deepEqual(outside, ["pnpm-lock.yaml"]);
  assert.match(
    readFileSync(join(copy, "pnpm-lock.yaml"), "utf8"),
    new RegExp(`apps/web:[\\s\\S]*?'@mixto/widget-${TYPE}':`),
  );

  run(copy, "pnpm", ["--filter", "@mixto/web", "typecheck"]);
  writeFileSync(join(copy, "apps/web/src/server/widget-nuevo.test.ts"), appTest());
  const listed = run(copy, "pnpm", [
    "--filter",
    "@mixto/web",
    "exec",
    "vitest",
    "run",
    "src/server/widget-nuevo.test.ts",
  ]);
  assert.match(listed, /1 passed/);
});
