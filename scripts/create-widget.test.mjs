// The "done" test of F2 task 9 (ADR 0166, the pattern of ADR 0081): someone adds a
// widget type in its own folder and it appears in the app's registry, without touching any file
// of the app. Outside its folder only `pnpm-lock.yaml` changes.
//
// Everything happens in a throwaway copy of the repo (the files git knows, without `node_modules`),
// with `pnpm install`: neither the live tree nor its lockfile are touched. What changed comes from
// comparing each file's content before and after, not from a list written here.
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
const TYPE = "invented-gauge";
const DIR = `packages/widget-${TYPE}`;
/** Each command has a time limit: Node cuts it if it hangs. */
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
      `${command} ${args.join(" ")} failed:\n${error.stdout ?? ""}\n${error.stderr ?? ""}`,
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

/** The package someone adding a widget would write. */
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
 * The types the app already lists without enabling the test ones: every `packages/widget-*` that is not
 * test-only (`mixto.testOnly`). It comes from the folders, not from a list written here: adding a
 * real widget does not break this test.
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

it("the app's registry lists the new widget, without enabling the test ones", () => {
  const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
  expect(registry.list().map((m) => m.type)).toEqual(${JSON.stringify([...installedTypes(), TYPE].sort())});
  expect(registry.require("${TYPE}").load).toBe(WIDGET_LOADERS["${TYPE}"]);
});
`;

let copy = "";
after(() => {
  if (copy !== "") rmSync(copy, { recursive: true, force: true });
});

test("a new widget in its folder appears in the registry; outside only the lockfile changes", () => {
  copy = mkdtempSync(join(tmpdir(), "mixto-new-widget-"));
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
  // Without installing, the lockfile does not match what the app carries.
  assert.throws(
    () => run(copy, "node", ["scripts/check-deps.mjs"]),
    new RegExp(`pnpm-lock\\.yaml does not install @mixto/widget-${TYPE} for apps/web`),
  );
  // Resolving again asks for each package's version index, which a freshly
  // installed machine (CI, or a new computer) does not have stored: `--prefer-offline` uses the stored one and only
  // asks the network for what is missing.
  run(copy, "pnpm", ["install", "--prefer-offline", "--no-frozen-lockfile"]);
  run(copy, "node", ["scripts/check-deps.mjs"]);
  run(copy, "node", ["scripts/check-agnostic.mjs"]);
  run(copy, "node", ["scripts/generate-connectors.mjs", "apps/web"]);

  const outside = changes(before, snapshot(copy)).filter((file) => !file.startsWith(`${DIR}/`));
  assert.deepEqual(outside, ["pnpm-lock.yaml"]);
  assert.match(
    readFileSync(join(copy, "pnpm-lock.yaml"), "utf8"),
    new RegExp(`apps/web:[\\s\\S]*?'@mixto/widget-${TYPE}':`),
  );

  run(copy, "pnpm", ["--filter", "@mixto/web", "typecheck"]);
  writeFileSync(join(copy, "apps/web/src/server/new-widget.test.ts"), appTest());
  const listed = run(copy, "pnpm", [
    "--filter",
    "@mixto/web",
    "exec",
    "vitest",
    "run",
    "src/server/new-widget.test.ts",
  ]);
  assert.match(listed, /1 passed/);
});
