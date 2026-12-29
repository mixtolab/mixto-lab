import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkFile,
  LOCAL_LIST,
  readConnectorPlatforms,
  readPrivateHashes,
  sha256,
  words,
} from "./check-agnostic.mjs";

const config = {
  blockedHashes: [sha256("acmeco")],
  platforms: ["vercel", "fly.io"],
  productDirs: ["apps", "packages", "deploy"],
  platformAllowedDirs: ["deploy/examples", "docs"],
};

test("splits words by symbols and by capitals", () => {
  assert.deepEqual(
    [...words("acmeCoTable_x")].sort(),
    ["acme", "acmecotable", "co", "table", "x"].sort(),
  );
});

test("blocks a forbidden word in any file", () => {
  assert.equal(checkFile("docs/notes.md", "Made for AcmeCo.", config).length, 1);
  assert.equal(checkFile("packages/db/src/x.ts", "const acmeco_sales = 1;", config).length, 1);
});

test("does not block words that only contain the forbidden one", () => {
  assert.equal(checkFile("docs/notas.md", "acmecorp", config).length, 0);
});

test("the product names no platforms, the documentation can", () => {
  assert.equal(checkFile("apps/web/src/a.ts", "if (process.env.VERCEL) {}", config).length, 1);
  assert.equal(checkFile("deploy/examples/x.md", "Example on vercel", config).length, 0);
  assert.equal(checkFile("docs/guide.md", "Example on vercel", config).length, 0);
});

test("the file's path counts too", () => {
  assert.equal(checkFile("packages/db/src/acmeco.ts", "export const x = 1;", config).length, 1);
  assert.equal(checkFile("docs/acmeco/notas.md", "Nada.", config).length, 1);
  assert.equal(
    checkFile("packages/platform/src/vercel.ts", "export const x = 1;", config).length,
    1,
  );
  assert.equal(checkFile("deploy/examples/vercel/guia.md", "Pasos.", config).length, 0);
});

test("deployment files are product, except the per-platform examples", () => {
  assert.equal(
    checkFile("deploy/compose.yml", "image: registry.vercel.example/x", config).length,
    1,
  );
  assert.equal(
    checkFile("deploy/examples/x.yml", "image: registry.vercel.example/x", config).length,
    0,
  );
});

test("finds a platform whose name carries symbols", () => {
  assert.equal(checkFile("apps/web/src/a.ts", 'const host = "app.fly.io";', config).length, 1);
  assert.equal(checkFile("apps/web/src/a.ts", "// it is computed on the fly", config).length, 0);
});

test("reviews time zone and currency in SQL migrations too", () => {
  const sql = (text) => checkFile("packages/db/drizzle/0009_x.sql", text, config).length;
  assert.equal(
    sql('ALTER TABLE "workspace" ALTER "timezone" SET DEFAULT \'America/Santiago\';'),
    1,
  );
  assert.equal(sql('ALTER TABLE "workspace" ALTER "currency" SET DEFAULT \'EUR\';'), 1);
  assert.equal(sql("\"currency\" text DEFAULT 'EUR' NOT NULL,"), 1);
  assert.equal(sql('CHECK ("workspace"."currency" ~ \'^[A-Z]{3}$\')'), 0);
});

test("finds a fixed currency written in several ways", () => {
  const code = (text) => checkFile("packages/core/src/a.ts", text, config).length;
  assert.equal(code('const o = { "currency": "EUR" };'), 1);
  assert.equal(code('const currency = "EUR";'), 1);
  assert.equal(code("const CURRENCY = 'EUR';"), 1);
  assert.equal(code("const currency = workspace.currency;"), 0);
  assert.equal(code("currency: z.string().regex(/^[A-Z]{3}$/)"), 0);
});

test("a connector names only the platforms it declares, and only in its folder (ADR 0044)", () => {
  const real = JSON.parse(readFileSync(new URL("./agnostic.config.json", import.meta.url), "utf8"));
  const withDepot = {
    ...real,
    connectorPlatforms: { "packages/connector-depot": ["googleapis"] },
  };
  const host = 'const url = "https://api.googleapis.com";';
  // Inside the folder of the connector that declares it, yes.
  assert.equal(checkFile("packages/connector-depot/src/manifest.ts", host, withDepot).length, 0);
  // A folder or a file whose name starts the same is not that folder.
  assert.equal(checkFile("packages/connector-depot-otro/src/a.ts", host, withDepot).length, 1);
  assert.equal(checkFile("packages/connector-depot.ts", host, withDepot).length, 1);
  // Neither the app, nor the engine, nor another connector that does not declare it.
  assert.equal(checkFile("apps/web/src/server/connectors.ts", host, withDepot).length, 1);
  assert.equal(checkFile("packages/query/src/execute.ts", host, withDepot).length, 1);
  assert.equal(checkFile("packages/connector-postgres/src/a.ts", host, withDepot).length, 1);
  // Declaring one platform does not free the others.
  assert.equal(
    checkFile(
      "packages/connector-depot/src/a.ts",
      'const a = "https://x.cloudflare.com";',
      withDepot,
    ).length,
    1,
  );
  // Inside, the fixed time zone is still forbidden.
  assert.equal(
    checkFile("packages/connector-depot/src/a.ts", 'const tz = "America/Santiago";', withDepot)
      .length,
    1,
  );
  // The list of allowed folders no longer names any connector.
  assert.deepEqual(
    real.platformAllowedDirs.filter((dir) => dir.startsWith("packages/")),
    [],
  );
});

test("the platforms declaration is read from each connector's package.json", () => {
  const root = mkdtempSync(join(tmpdir(), "agnostico-"));
  try {
    for (const [name, mixto] of [
      ["connector-a", { platforms: ["googleapis"] }],
      ["connector-b", {}],
      ["connector-c", { platforms: "googleapis" }],
    ]) {
      mkdirSync(join(root, "packages", name), { recursive: true });
      writeFileSync(join(root, "packages", name, "package.json"), JSON.stringify({ name, mixto }));
    }
    mkdirSync(join(root, "packages", "query"), { recursive: true });
    writeFileSync(
      join(root, "packages", "query", "package.json"),
      JSON.stringify({ name: "query", mixto: { platforms: ["aws"] } }),
    );
    const { map, problems } = readConnectorPlatforms(root);
    assert.deepEqual(map, { "packages/connector-a": ["googleapis"] });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /connector-c/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the product fixes no time zone or currency outside tests", () => {
  assert.equal(
    checkFile("packages/core/src/a.ts", 'const tz = "America/Santiago";', config).length,
    1,
  );
  assert.equal(checkFile("packages/core/src/a.ts", "fmt({ currency: 'EUR' })", config).length, 1);
  assert.equal(
    checkFile("packages/core/src/a.test.ts", 'const tz = "America/Santiago";', config).length,
    0,
  );
  assert.equal(
    checkFile("packages/core/src/a.ts", "const tz = workspace.timezone;", config).length,
    0,
  );
});

test("the private list of forbidden words comes from the environment and from the local file", () => {
  const dir = mkdtempSync(join(tmpdir(), "agnostico-"));
  try {
    assert.deepEqual(readPrivateHashes(dir, {}), []);
    writeFileSync(join(dir, LOCAL_LIST), JSON.stringify({ blockedHashes: [sha256("beta")] }));
    const env = { MIXTO_BLOCKED_HASHES: `${sha256("alfa")}, ${sha256("beta")}` };
    assert.deepEqual(readPrivateHashes(dir, env), [sha256("alfa"), sha256("beta")]);
    // A word written instead of its hash cuts, without repeating it in the message.
    assert.throws(
      () => readPrivateHashes(dir, { MIXTO_BLOCKED_HASHES: "acmeco" }),
      (error) => /hash/.test(error.message) && !/acmeco/.test(error.message),
    );
    writeFileSync(join(dir, LOCAL_LIST), JSON.stringify({ hashes: [] }));
    assert.throws(() => readPrivateHashes(dir, {}), /blockedHashes/);
    writeFileSync(join(dir, LOCAL_LIST), "{");
    assert.throws(() => readPrivateHashes(dir, {}), SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the product's name goes in full, also if it is split over two lines (ADR 0230)", () => {
  const productName = { short: "Mixto", rest: "Lab", allowedIn: ["docs/brand/"] };
  const check = (path, text) => checkFile(path, text, { ...config, productName });
  assert.deepEqual(check("README.md", "# Mixto Lab\nA mixed case and the repo Mixto_lab."), []);
  assert.deepEqual(check("docs/a.md", "> It is called Mixto\n> Lab from today."), []);
  assert.deepEqual(check("scripts/a.sh", "# Installs Mixto\n# Lab in one command."), []);
  assert.deepEqual(check("docs/brand/note.md", "It used to be Mixto."), []);
  assert.deepEqual(check("apps/web/messages/es.json", '{\n  "name": "Mixto"\n}'), [
    'apps/web/messages/es.json:2: the name is "Mixto Lab", in full',
  ]);
  assert.equal(check("README.md", "Mixto only reads.\nMixto Labs does not do.").length, 2);
});

test("the product does not fix the country of numbers and dates", () => {
  const found = checkFile("apps/web/src/x.ts", 'new Intl.NumberFormat("es-CL")', config);
  assert.deepEqual(found, ["apps/web/src/x.ts: fixes the country of numbers and dates"]);
  assert.deepEqual(checkFile("apps/web/src/x.ts", "const region = 'es-419';", config).length, 1);
  assert.deepEqual(checkFile("apps/web/src/x.ts", 'new Intl.NumberFormat("es")', config), []);
  assert.deepEqual(checkFile("apps/web/src/x.test.ts", 'locale: "es-CL"', config), []);
  assert.deepEqual(checkFile("apps/web/e2e/x.ts", 'locale: "es-CL"', config), []);
  assert.deepEqual(checkFile("apps/web/playwright.config.ts", 'locale: "es-ES"', config), []);
});

/**
 * Runs the script as CI runs it, in a fake repo whose list in the repo does carry a word.
 * With `viaLink` it is called through a link to the folder, as macOS's temporary one is.
 */
function runWithNothing(env, { files = {}, throughLink = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agnostico-"));
  const link = `${dir}-enlace`;
  try {
    mkdirSync(join(dir, "scripts"));
    const script = join(dir, "scripts", "check-agnostic.mjs");
    copyFileSync(fileURLToPath(new URL("check-agnostic.mjs", import.meta.url)), script);
    mkdirSync(join(dir, "deploy"));
    copyFileSync(
      fileURLToPath(new URL("../deploy/direct-call.mjs", import.meta.url)),
      join(dir, "deploy", "direct-call.mjs"),
    );
    writeFileSync(
      join(dir, "scripts", "agnostic.config.json"),
      JSON.stringify({ ...config, blockedHashes: [sha256("publica")] }),
    );
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
    }
    execFileSync("git", ["init", "--quiet"], { cwd: dir });
    if (throughLink) symlinkSync(dir, link);
    const clean = { ...process.env };
    delete clean.MIXTO_BLOCKED_HASHES;
    delete clean.MIXTO_REQUIRE_BLOCKED_HASHES;
    delete clean.GITHUB_ACTIONS;
    const invoked = throughLink ? join(link, "scripts", "check-agnostic.mjs") : script;
    return spawnSync(process.execPath, [invoked], { encoding: "utf8", env: { ...clean, ...env } });
  } finally {
    rmSync(link, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

test("without a private list it warns, and the word that travels in the repo does not count as a list (ADR 0260)", () => {
  const onATeamMachine = runWithNothing({});
  assert.equal(onATeamMachine.status, 0);
  assert.match(onATeamMachine.stderr, /^Notice: No private list .*MIXTO_BLOCKED_HASHES/m);
  const inAPr = runWithNothing({ GITHUB_ACTIONS: "true", MIXTO_REQUIRE_BLOCKED_HASHES: "false" });
  assert.equal(inAPr.status, 0);
  assert.match(inAPr.stdout, /^::warning::No private list .*MIXTO_BLOCKED_HASHES/m);
});

test("called through a link it reviews all the same: it does not go green without looking (ADR 0260)", () => {
  const clean = runWithNothing({}, { throughLink: true });
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /1 forbidden words watched, no problems/);
  const dirty = runWithNothing({}, { throughLink: true, files: { "note.txt": "publica" } });
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /note\.txt: contains a forbidden word/);
});

test("where the list is mandatory, it fails without it and passes with it (ADR 0260)", () => {
  const enforces = { GITHUB_ACTIONS: "true", MIXTO_REQUIRE_BLOCKED_HASHES: "true" };
  // A secret that does not exist arrives as empty text.
  const without = runWithNothing({ ...enforces, MIXTO_BLOCKED_HASHES: "" });
  assert.equal(without.status, 1);
  assert.match(without.stdout, /^::error::No private list .*MIXTO_BLOCKED_HASHES/m);
  const withIt = runWithNothing({ ...enforces, MIXTO_BLOCKED_HASHES: sha256("qwzjk") });
  assert.equal(withIt.status, 0, withIt.stderr);
  assert.doesNotMatch(`${withIt.stdout}${withIt.stderr}`, /No private list/);
});

test("CI requires the private list on a push to main of a repo that is not a fork (ADR 0260)", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const step = ci.slice(ci.indexOf("- run: node scripts/check-agnostic.mjs"));
  const requires =
    "MIXTO_REQUIRE_BLOCKED_HASHES: ${{ github.event_name == 'push' && " +
    "github.event.repository.fork == false }}";
  assert.ok(
    step.slice(0, step.indexOf("\n  lint:")).includes(requires),
    "the rule's step no longer requires the list on main",
  );
  // The condition holds for main because the only push that triggers CI is main's.
  assert.match(ci, /\n {2}push:\n {4}branches: \[main\]\n/);
});
