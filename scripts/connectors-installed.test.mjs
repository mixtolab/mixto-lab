import assert from "node:assert/strict";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GENERATED_FILE, generate, render } from "./generate-connectors.mjs";

const { findConnectors, connectorNames, sourceProblems } = createRequire(import.meta.url)(
  "./connectors-installed.cjs",
);

/** A minimal repo: `packages/` with the given packages, `{ folder: package.json | null }`. */
function repo(packages) {
  const root = mkdtempSync(join(tmpdir(), "conectores-instalados-"));
  mkdirSync(join(root, "packages"));
  for (const [dir, pkg] of Object.entries(packages)) {
    mkdirSync(join(root, "packages", dir, "src"), { recursive: true });
    writeFileSync(join(root, "packages", dir, "src", "index.ts"), "export {};\n");
    if (pkg !== null) {
      writeFileSync(
        join(root, "packages", dir, "package.json"),
        typeof pkg === "string" ? pkg : JSON.stringify(pkg),
      );
    }
  }
  return root;
}

const good = (id, factory = "createX") => ({
  name: `@mixto/connector-${id}`,
  exports: { ".": "./src/index.ts" },
  mixto: { factory },
});

function withRepo(packages, body) {
  const root = repo(packages);
  try {
    return body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("finds the connectors in a fixed order, without the template or what is not a connector", () => {
  withRepo(
    {
      "connector-zeta": good("zeta", "createZeta"),
      "connector-alpha": good("alpha", "createAlpha"),
      "connector-plantilla": { ...good("plantilla"), mixto: { template: true } },
      core: { name: "@mixto/core" },
    },
    (root) => {
      assert.deepEqual(connectorNames(root), ["@mixto/connector-alpha", "@mixto/connector-zeta"]);
      assert.equal(findConnectors(root)[0].factory, "createAlpha");
    },
  );
});

test("a folder that only brings leftovers of an installation is not a half-made connector", () => {
  const root = repo({ "connector-alpha": good("alpha") });
  try {
    mkdirSync(join(root, "packages", "connector-viejo", "node_modules"), { recursive: true });
    assert.deepEqual(connectorNames(root), ["@mixto/connector-alpha"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a half-made connector is an error that says which one and why, with all the problems", () => {
  withRepo(
    {
      "connector-no-json": null,
      "connector-broken": "{ not json",
      "connector-other-name": { ...good("different") },
      "connector-no-factory": { name: "@mixto/connector-no-factory", exports: "./src/index.ts" },
      "connector-no-entry": { ...good("no-entry"), exports: { ".": "./src/not-there.ts" } },
    },
    (root) => {
      assert.throws(
        () => findConnectors(root),
        (error) => {
          const text = String(error.message);
          assert.match(text, /Badly built connectors/);
          assert.match(text, /packages\/connector-no-json: it is a half-made connector/);
          assert.match(text, /packages\/connector-broken\/package.json: it is not valid JSON/);
          assert.match(
            text,
            /connector-other-name\/package.json: the name is "@mixto\/connector-different"/,
          );
          assert.match(text, /connector-no-factory\/package.json: "mixto.factory" is missing/);
          assert.match(text, /connector-no-entry\/package.json: "exports" does not point/);
          return true;
        },
      );
    },
  );
});

test("the generated registry imports each connector and fails if the app does not have it linked", () => {
  withRepo({ "connector-alpha": good("alpha", "createAlpha") }, (root) => {
    mkdirSync(join(root, "apps", "web"), { recursive: true });
    assert.throws(
      () => generate(root, "apps/web"),
      /does not have @mixto\/connector-alpha linked.*pnpm install/,
    );
    mkdirSync(join(root, "apps", "web", "node_modules", "@mixto", "connector-alpha"), {
      recursive: true,
    });
    writeFileSync(
      join(root, "apps", "web", "node_modules", "@mixto", "connector-alpha", "package.json"),
      "{}",
    );
    generate(root, "apps/web");
    const text = render(findConnectors(root));
    assert.match(text, /import \* as connector0 from "@mixto\/connector-alpha";/);
    assert.match(text, /factory: "createAlpha"/);
  });
});

/** Leaves `packages/<dir>` as a connector and linked in the app, as `pnpm install` leaves it. */
function addLinked(root, id) {
  const dir = join(root, "packages", `connector-${id}`);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify(good(id)));
  const linked = join(root, "apps", "web", "node_modules", "@mixto", `connector-${id}`);
  mkdirSync(linked, { recursive: true });
  writeFileSync(join(linked, "package.json"), "{}");
}

test("the registry is replaced in one go: whoever had the previous one still sees it whole", () => {
  withRepo({}, (root) => {
    addLinked(root, "alpha");
    generate(root, "apps/web");
    const file = join(root, "apps", "web", GENERATED_FILE);
    const before = readFileSync(file, "utf8");
    // Another name for the same file: it is what whoever had it open sees (a `tsc`, a
    // test or the development server) while another generator writes the new one.
    const held = join(root, "registro-de-antes.ts");
    linkSync(file, held);

    addLinked(root, "beta");
    generate(root, "apps/web");

    const after = readFileSync(file, "utf8");
    assert.match(after, /@mixto\/connector-beta/);
    assert.notEqual(after, before);
    // If it were written over, the previous one would be empty for an instant and then hold the
    // new content: here it would change too.
    assert.equal(readFileSync(held, "utf8"), before);
    // And no draft is left beside it.
    assert.deepEqual(readdirSync(join(file, "..")), ["connectors.generated.ts"]);
  });
});

test("if the registry did not change it is not written again", () => {
  withRepo({}, (root) => {
    addLinked(root, "alpha");
    generate(root, "apps/web");
    const file = join(root, "apps", "web", GENERATED_FILE);
    const held = join(root, "registro-de-antes.ts");
    linkSync(file, held);
    generate(root, "apps/web");
    // It is still the same file: a development server does not restart for nothing.
    writeFileSync(held, "// the same file\n");
    assert.equal(readFileSync(file, "utf8"), "// the same file\n");
  });
});

// ADR 0094: all the code of a connector that the app loads goes through its `src/`.
function leaving(id, extra, setup = () => {}) {
  const root = repo({});
  try {
    const dir = join(root, "packages", `connector-${id}`);
    mkdirSync(join(dir, "lib"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "lib", "index.ts"), "export {};\n");
    writeFileSync(join(dir, "lib", "x.ts"), "export {};\n");
    writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
    setup(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...good(id), ...extra }));
    return { root, dir };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

const LEAVES_SRC = (id, field) =>
  new RegExp(
    `connector-${id}/package\\.json: ${field.replace(/[.*+?^${}()|[\]\\"#]/g, "\\$&")} leaves src/`,
  );

for (const [testCase, id, extra, field, setup] of [
  ["exports as a string outside src", "one", { exports: "./lib/index.ts" }, '"exports"'],
  ['the "." entry outside src', "two", { exports: { ".": "./lib/index.ts" } }, '"exports"["."]'],
  ["a path with ..", "three", { exports: { ".": "./src/../lib/index.ts" } }, '"exports"["."]'],
  [
    "a subpath outside src",
    "four",
    { exports: { ".": "./src/index.ts", "./x": "./lib/x.ts" } },
    '"exports"["./x"]',
  ],
  [
    "a condition outside src",
    "five",
    { exports: { ".": { import: "./src/index.ts", require: "./lib/index.ts" } } },
    '"exports"["."]["require"]',
  ],
  [
    "an alternative in a list outside src",
    "six",
    { exports: { ".": ["./src/index.ts", "./lib/index.ts"] } },
    '"exports"["."]',
  ],
  ["main outside src", "seven", { main: "./lib/index.ts" }, '"main"'],
  ["module outside src", "eight", { module: "./lib/index.ts" }, '"module"'],
  ["types outside src", "nine", { types: "./lib/index.ts" }, '"types"'],
  ["imports outside src", "ten", { imports: { "#x": "./lib/x.ts" } }, '"imports"["#x"]'],
  [
    "a symbolic link that leaves src",
    "eleven",
    {},
    '"exports"["."]',
    (dir) => {
      rmSync(join(dir, "src", "index.ts"));
      symlinkSync(join(dir, "lib", "index.ts"), join(dir, "src", "index.ts"));
    },
  ],
]) {
  test(`a connector with ${testCase} does not enter the registry, and the reason names the connector and the field`, () => {
    const { root } = leaving(id, extra, setup);
    try {
      assert.throws(() => findConnectors(root), LEAVES_SRC(id, field));
      mkdirSync(join(root, "apps", "web"), { recursive: true });
      assert.throws(() => generate(root, "apps/web"), /Badly built connectors/);
      assert.throws(() => connectorNames(root), /Badly built connectors/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("a src/ folder that is a link to another folder does not enter", () => {
  const { root } = leaving("twelve", {}, (dir) => {
    rmSync(join(dir, "src"), { recursive: true });
    symlinkSync(join(dir, "lib"), join(dir, "src"));
  });
  try {
    assert.throws(() => findConnectors(root), /connector-twelve: "src\/" has to be a folder/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("subpaths with conditions that stay inside src do enter", () => {
  const { root } = leaving("thirteen", {
    exports: {
      ".": "./src/index.ts",
      "./testing": { import: "./src/index.ts", default: "./src/index.ts" },
    },
    main: "./src/index.ts",
  });
  try {
    assert.equal(findConnectors(root)[0].entry, "./src/index.ts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Review (ADR 0094, "Changes from the review"): routes the rule did not see.
function rejected(root, pattern) {
  assert.throws(() => findConnectors(root), pattern);
  mkdirSync(join(root, "apps", "web"), { recursive: true });
  assert.throws(() => generate(root, "apps/web"), /Badly built connectors/);
  assert.throws(() => connectorNames(root), /Badly built connectors/);
}

test("a connector whose folder is a link to another folder of the repo does not enter", () => {
  const root = repo({});
  try {
    // The whole connector lives in `others/x`, which the sensitive routes rule does not review, and
    // `packages/connector-x` is only a link.
    const real = join(root, "others", "x");
    mkdirSync(join(real, "src"), { recursive: true });
    writeFileSync(join(real, "src", "index.ts"), "export {};\n");
    writeFileSync(join(real, "package.json"), JSON.stringify(good("x")));
    symlinkSync(real, join(root, "packages", "connector-x"));
    rejected(root, /packages\/connector-x: the folder is a symbolic link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [testCase, id, extra, field] of [
  [
    "a wildcard in exports",
    "fourteen",
    { exports: { ".": "./src/index.ts", "./*": "./src/*" } },
    '"exports"["./*"]',
  ],
  [
    "a wildcard in a condition",
    "fifteen",
    { exports: { ".": "./src/index.ts", "./x/*": { default: "./src/x/*.ts" } } },
    '"exports"["./x/*"]["default"]',
  ],
  ["a wildcard in imports", "sixteen", { imports: { "#*": "./src/*" } }, '"imports"["#*"]'],
]) {
  test(`a connector with ${testCase} does not enter: what is asked for fills the wildcard, also with ".."`, () => {
    const { root } = leaving(id, extra);
    try {
      rejected(root, LEAVES_SRC(id, field));
      assert.throws(() => findConnectors(root), /uses a wildcard/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("a link under src/ that is no field's destination does not enter either", () => {
  // `exports` points at a real file; `src/index.ts` imports the link by its name.
  const { root } = leaving("seventeen", {}, (dir) => {
    mkdirSync(join(dir, "src", "internal"));
    symlinkSync(join(dir, "lib", "x.ts"), join(dir, "src", "internal", "helper.ts"));
  });
  try {
    rejected(root, /packages\/connector-seventeen\/src\/internal\/helper\.ts: a symbolic link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("src/node_modules does not enter, neither as a folder nor as a link", () => {
  // Git does not ignore a link called `node_modules` (the rule `node_modules/` is for folders), and
  // with it `import "helper"` from `src/` loads `lib/helper` without a single relative path.
  const link = leaving("eighteen", {}, (dir) => {
    symlinkSync(join(dir, "lib"), join(dir, "src", "node_modules"));
  });
  const folder = leaving("nineteen", {}, (dir) => {
    mkdirSync(join(dir, "src", "sub", "node_modules", "helper"), { recursive: true });
  });
  try {
    rejected(
      link.root,
      /packages\/connector-eighteen\/src\/node_modules: a symbolic link under src\//,
    );
    rejected(
      folder.root,
      /packages\/connector-nineteen\/src\/sub\/node_modules: no node_modules folder goes under src\//,
    );
  } finally {
    rmSync(link.root, { recursive: true, force: true });
    rmSync(folder.root, { recursive: true, force: true });
  }
});

test("the folder is called src, with that exact name", () => {
  // On a disk that does not tell upper case apart, `./src/index.ts` exists even if the folder is
  // `Src/`, which does not match the sensitive routes rule. On one that does, it already failed.
  const root = repo({});
  try {
    const dir = join(root, "packages", "connector-twenty");
    mkdirSync(join(dir, "Src"), { recursive: true });
    writeFileSync(join(dir, "Src", "index.ts"), "export {};\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify(good("twenty")));
    rejected(root, /connector-twenty: "src\/" has to be a folder/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the src/ rule holds the same for a package that is not a connector", () => {
  // `scripts/check-deps.mjs` applies it to the package connectors share.
  const root = repo({});
  try {
    const dir = join(root, "packages", "shared");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "src", "a.ts"), "export {};\n");
    writeFileSync(join(dir, "lib", "a.ts"), "export {};\n");
    const where = "packages/shared";
    assert.deepEqual(sourceProblems(dir, where, { exports: { "./a": "./src/a.ts" } }), []);
    const outside = sourceProblems(dir, where, { exports: { "./a": "./lib/a.ts" } });
    assert.equal(outside.length, 1);
    assert.match(outside[0], /^packages\/shared\/package\.json: "exports"\["\.\/a"\] leaves src\//);
    assert.match(outside[0], /lives in packages\/shared\/src\//);
    // Without `exports` any file of the package can be imported by its path.
    const without = sourceProblems(dir, where, { main: "./src/a.ts" });
    assert.equal(without.length, 1);
    assert.match(without[0], /^packages\/shared\/package\.json: "exports" is missing/);
    assert.equal(sourceProblems(dir, where, { exports: null }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the repo's connectors, the template and the shared package meet the rule", () => {
  const REPO = fileURLToPath(new URL("..", import.meta.url));
  const names = findConnectors(REPO).map((connector) => connector.name);
  assert.ok(names.length >= 4, `the repo's connectors were expected and there are ${names.length}`);
  for (const dir of ["connector-plantilla", "source-kit"]) {
    const folder = join(REPO, "packages", dir);
    const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    assert.deepEqual(sourceProblems(folder, `packages/${dir}`, pkg), [], dir);
  }
});
