import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { codeOnly, reviewWalks } from "./check-page-walks.mjs";

const SCRIPT = fileURLToPath(new URL("./check-page-walks.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
// A `${` written in an ordinary string is flagged by the lint; this is how the text is built without it.
const D = "$";

const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const APP = "apps/web/src/app";
const E2E = "apps/web/e2e";
const LIST_FILE = `${E2E}/sin-recorrido.json`;
const EMPTY_LIST = JSON.stringify({ sinRecorrido: {}, sinTelefono: {} });
const PHONE = "test.use({ viewport: { width: 390, height: 844 } });";

/** A made-up app with these screens and these walk files. */
function repo(screens, walks, list = EMPTY_LIST) {
  const root = mkdtempSync(join(tmpdir(), "mixto-recorridos-"));
  folders.push(root);
  const files = { [`${APP}/layout.tsx`]: "", [`${E2E}/leeme.md`]: "" };
  for (const screen of screens) files[`${APP}/${screen}page.tsx`] = "";
  for (const [name, text] of Object.entries(walks)) files[`${E2E}/${name}`] = text;
  if (list !== null) files[LIST_FILE] = list;
  for (const [filePath, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, filePath)), { recursive: true });
    writeFileSync(join(root, filePath), text);
  }
  return root;
}

const review = (...args) => reviewWalks(repo(...args)).problems;
const walkTest = (...lines) =>
  ['test("x", async ({ page }) => {', ...lines.map((l) => `  ${l}`), "});"].join("\n");
const onPhone = (...lines) => [PHONE, walkTest(...lines)].join("\n");
/** The addresses no walk opens, from a walk on a phone. */
const missingOnes = (screens, walks) =>
  review(screens, walks).map((p) => /no walk opens `([^`]*)`$/.exec(p)?.[1] ?? p);

test("every screen of the repo has a walk or its reason, and they were looked at", () => {
  const { looked, problems } = reviewWalks(ROOT);
  assert.deepEqual(problems, []);
  assert.ok(looked.screens > 0);
  assert.ok(looked.walks > 0);
});

test("a screen with no walk is named with its file, and a desktop-only one too", () => {
  const walks = { "a.spec.ts": walkTest('await page.goto("/a");') };
  assert.deepEqual(review(["a/", "(group)/b/"], walks), [
    "apps/web/src/app/(group)/b/page.tsx:1: no walk opens `/b`",
    "apps/web/src/app/a/page.tsx:1: no walk opens `/a` at phone width",
  ]);
});

test("an address belongs to the most precise screen, not to all those that match", () => {
  const screens = ["w/[slug]/c/", "w/[slug]/c/new/", "w/[slug]/c/[id]/"];
  const base = `const LIST = \`/w/${D}{WORKSPACE.address}/c\`;\n`;
  const opens = (argument) =>
    missingOnes(screens, { "a.spec.ts": base + onPhone(`await page.goto(${argument});`) });
  assert.deepEqual(opens(`\`${D}{LIST}/new?x=1\``), ["/w/[slug]/c/[id]", "/w/[slug]/c"]);
  assert.deepEqual(opens(`\`${D}{LIST}/${D}{id}\``), ["/w/[slug]/c/new", "/w/[slug]/c"]);
  assert.deepEqual(opens("LIST"), ["/w/[slug]/c/[id]", "/w/[slug]/c/new"]);
  assert.deepEqual(opens(`\`${D}{SERVER.url}${D}{LIST}\``), [
    "/w/[slug]/c/[id]",
    "/w/[slug]/c/new",
  ]);
});

test("a wildcard, an expression with no end or a negated check do not open too much", () => {
  const screens = ["login/", "login/link/", "w/[slug]/", "w/[slug]/c/"];
  const opens = (line) => missingOnes(screens, { "a.spec.ts": onPhone(line) });
  const all = ["/login/link", "/login", "/w/[slug]/c", "/w/[slug]"];
  const without = (...opened) => all.filter((d) => !opened.includes(d));
  assert.deepEqual(opens("await expect(page).toHaveURL(/\\/login/);"), without("/login"));
  assert.deepEqual(
    opens("await expect(page).toHaveURL(/\\/login\\/link$/);"),
    without("/login/link"),
  );
  assert.deepEqual(opens('await page.waitForURL("**/login**");'), without("/login"));
  assert.deepEqual(opens('await page.waitForURL("**/w/**");'), all);
  assert.deepEqual(opens("await expect(page).not.toHaveURL(/\\/login/);"), all);
  assert.deepEqual(
    opens(`await expect(page).toHaveURL(new RegExp(\`/w/${D}{E.d}$\`));`),
    without("/w/[slug]"),
  );
});

test("a comment, any text or a variable that is not known are not visits", () => {
  const walk = onPhone(
    '// await page.goto("/a");',
    'const href = "/a";',
    'await expect(x).toHaveAttribute("href", "/a");',
    "const y = \"page.goto('/a')\";",
    "await page.goto(link);",
  );
  assert.deepEqual(missingOnes(["a/"], { "a.spec.ts": walk }), ["/a"]);
});

test("a support function counts only if the walk calls it, with the width of where it calls it", () => {
  const support = [
    "export async function openPage(page: Page): Promise<{ a: string }> {",
    "  await goInside(page);",
    "}",
    "async function goInside(page: Page) {",
    '  await page.goto("/a");',
    "}",
    "export async function nobody(page: Page, o: { b: string }) {",
    '  await page.goto("/b");',
    "}",
  ].join("\n");
  const walk = `import { openPage, nobody } from "./support";\n${onPhone("await openPage(page);")}`;
  assert.deepEqual(missingOnes(["a/", "b/"], { "support.ts": support, "a.spec.ts": walk }), ["/b"]);
  // Another file imports the support without calling anything: it opens nothing.
  const silent = `import { openPage } from "./support";\n${onPhone("")}`;
  assert.deepEqual(missingOnes(["a/"], { "support.ts": support, "a.spec.ts": silent }), ["/a"]);
});

// A backslash inside a class was read both as an escape and as a plain character: in an argument that
// does not end as an expression, the two readings were tried in every combination.
test("an expression with a long class that is not the whole argument is left aside at once", () => {
  const argument = `/[${"\\".repeat(40)}]/.source`;
  const start = performance.now();
  const missing = missingOnes(["a/"], { "a.spec.ts": onPhone(`await page.goto(${argument});`) });
  assert.ok(performance.now() - start < 2_000);
  assert.deepEqual(missing, ["/a"]);
});

test("the phone width counts only where it is set", () => {
  const opens = (walk) => review(["a/"], { "a.spec.ts": walk });
  const missing = ["apps/web/src/app/a/page.tsx:1: no walk opens `/a` at phone width"];
  const visiting = walkTest('await page.goto("/a");');
  const block = (...inside) => ['test.describe("t", () => {', ...inside, "});"].join("\n");
  assert.deepEqual(opens(block(PHONE, visiting)), []);
  assert.deepEqual(opens(`${block(PHONE)}\n${visiting}`), missing);
  assert.deepEqual(
    opens(visiting.replace("await", "await page.setViewportSize({ width: 375 });\nawait")),
    [],
  );
  const returns = walkTest(
    "await page.setViewportSize({ width: 375, height: 700 });",
    "await page.setViewportSize({ width: 1280, height: 800 });",
    'await page.goto("/a");',
  );
  assert.deepEqual(opens(returns), missing);
  assert.deepEqual(opens(`${PHONE.replace("390", "1024")}\n${visiting}`), missing);
});

test("the exceptions silence their own; extra or already covered ones go red with their line", () => {
  const walks = { "a.spec.ts": walkTest('await page.goto("/a");') };
  const list = (sinRecorrido, sinTelefono) =>
    JSON.stringify({ sinRecorrido, sinTelefono }, null, 2);
  assert.deepEqual(review(["a/", "b/"], walks, list({ "/b": "r" }, { "/a": "r" })), []);
  assert.deepEqual(review(["a/"], walks, list({ "/a": "r" }, { "/a": "r" })), [
    `${LIST_FILE}:3: \`/a\` already has a walk: take it out of sinRecorrido`,
  ]);
  assert.match(
    review(["a/"], walks, list({ "/no": "r" }, { "/a": "r" }))[0],
    /sin-recorrido\.json:3: `\/no` is not a screen/,
  );
  // Being without a phone does not excuse from having no walk at all.
  assert.match(review(["a/", "b/"], walks, list({}, { "/a": "r", "/b": "r" }))[0], /`\/b`$/);
});

test("an exceptions list that cannot be understood or is missing goes red", () => {
  const walks = { "a.spec.ts": onPhone('await page.goto("/a");') };
  assert.match(review(["a/"], walks, "{")[0], /sin-recorrido\.json:1: not JSON/);
  for (const bad of ["[]", "{}", '{"sinRecorrido":{},"sinTelefono":{"/a":""}}']) {
    assert.match(review(["a/"], walks, bad)[0], /sin-recorrido\.json:1: has to be/, bad);
  }
  assert.match(review(["a/"], walks, null)[0], /could not be read: ENOENT/);
});

const RESIZE = "await page.setViewportSize({ width, height: 900 });";

test("the widths a loop goes through are read from its list", () => {
  const walk = (list) =>
    `test("a", async ({ page }) => { for (const width of [${list}]) { ${RESIZE} await page.goto("/a"); } });`;
  assert.deepEqual(review(["a/"], { "a.spec.ts": walk("1280, 390") }), []);
  // Without a phone's width among them, nobody opened it on one.
  assert.match(review(["a/"], { "a.spec.ts": walk("1280, 900") })[0], /phone/);
});

test("what cannot be read never comes out green", () => {
  const ok = onPhone('await page.goto("/a");');
  assert.match(review([], { "a.spec.ts": ok })[0], /no screen was found/);
  assert.match(review(["a/"], { "support.ts": "" })[0], /no walk was found/);
  assert.match(reviewWalks(repo([], {}, null)).problems[0], /could not be read/);
  // A walk that is a folder cannot be read either, even as root.
  assert.match(review(["a/"], { "a.spec.ts/x": "" })[0], /could not be read: EISDIR/);
  assert.deepEqual(review(["a/"], { "a.spec.ts": `${ok}\n{` }), [
    "apps/web/e2e/a.spec.ts:1: cannot be read: its braces and parentheses do not match",
  ]);
  const variable = `test.use({ viewport: { width: ANCHO } });\n${ok}`;
  assert.deepEqual(review(["a/"], { "a.spec.ts": `${variable}`, "b.spec.ts": ok }), [
    "apps/web/e2e/a.spec.ts:1: the window's width is not a written number",
  ]);
  const computed = `test("b", async ({ page }) => { for (const width of sizes()) { ${RESIZE} } });\n${ok}`;
  assert.match(
    review(["a/"], { "a.spec.ts": computed })[0],
    /a\.spec\.ts:1: the window's width is not a written number/,
  );
  // Nor one that is handed over whole: it says where it is, and goes on with the others.
  const whole = `test("b", async ({ page }) => { for (const size of SIZES) { await page.setViewportSize(size); } });\n${ok}`;
  assert.deepEqual(review(["a/"], { "a.spec.ts": whole, "b.spec.ts": ok }), [
    "apps/web/e2e/a.spec.ts:1: the window's width is not a written number",
  ]);
  const device = `test.use({ ...devices["Uno"] });\n${ok}`;
  assert.match(
    review(["a/"], { "a.spec.ts": device, "b.spec.ts": ok })[0],
    /a\.spec\.ts:1: `test\.use` with a device/,
  );
});

test("the braces inside strings, templates and expressions do not count", () => {
  const text = `const a = "}"; const b = \`{${D}{x ? "{" : \`}\`}\`; const c = /[{]/;`;
  const masked = codeOnly(text);
  assert.equal(masked.length, text.length);
  assert.equal(/[{}]/.test(masked), false);
});

test("the script exits with 1 and names the screen; in green it says how much it looked at", () => {
  const wrong = spawnSync(process.execPath, [SCRIPT], {
    cwd: repo(["a/"], { "a.spec.ts": walkTest("") }),
    encoding: "utf8",
  });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /apps\/web\/src\/app\/a\/page\.tsx:1: no walk opens `\/a`/);
  const ok = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /screens and \d+ walks/);
});
