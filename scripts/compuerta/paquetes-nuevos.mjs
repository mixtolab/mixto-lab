// K1 with new packages (ADR 0179). Main's tree (C) receives nothing from the folder of a package
// main does not have: neither its code (it never did) nor, since another change, its test side
// (`fixtures/`, `testing/`, `test-*.ts`…). A test of a package main does have that reads one of
// those files fails in C because the file is missing, not because main's code is different: that
// failure says nothing about the change. Here the text is searched for the tests the gate cannot
// judge for that reason. It is a static reading: what it does not see is stated in ADR 0179.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { isTestSide, packageFolder } from "./lado-de-pruebas.mjs";

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The characters that carry on inside a written path: what comes after the folder. */
const REST = "((?:/[\\w.@/-]*)?)";
/** What cannot follow the folder name without it being another name (`widget-x` and `widget-x2`). */
const END = "(?![\\w.@-])";

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

/** The paths that a path written without extension, or with `.js` for `.ts`, may mean. */
function candidatesList(filePath) {
  const list = [filePath];
  const js = /\.([cm]?)js(x?)$/.exec(filePath);
  if (js) list.push(`${filePath.slice(0, js.index)}.${js[1]}ts${js[2]}`);
  for (const ext of EXTENSIONS) list.push(`${filePath}${ext}`, `${filePath}/index${ext}`);
  return list;
}

/**
 * Says whether a path written inside a new package's folder can be something of its test side, which
 * tree C no longer has. A folder (or the whole package's) counts if it has any of it. A file of its
 * code does not count: it was not in C before either, and the test that uses it fails with main for
 * a reason that is the change. A path the PR does not have does not count: it was not there before.
 */
function fallsOnItsTestSide(filePath, prFiles) {
  const cleaned = filePath.replace(/\/+$/, "");
  const files = candidatesList(cleaned).filter((c) => prFiles.has(c));
  if (files.length > 0) return files.some(isTestSide);
  const prefix = `${cleaned}/`;
  for (const file of prFiles) {
    if (file.startsWith(prefix) && isTestSide(file)) return true;
  }
  return false;
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/**
 * Where a text names something of the test side of a package in `newPackages`. It sees three
 * shapes:
 *
 * - the path from the repo root: `packages/widget-x/fixtures/a.json` (also inside
 *   `../../packages/widget-x/…`);
 * - the relative path from a sibling package: `../widget-x/fixtures/a.json`, `../../widget-x`;
 * - loose pieces: the folder name as a piece of a path (`"widget-x"`, `/widget-x/`) in a text that
 *   also names its root as a piece (`"packages"`, `packages/`) or goes up towards it with a text that
 *   is only `..` (`".."`, `"../.."`), as in
 *   `join(root, "packages", "widget-x", "fixtures")` or `join(here, "..", "..", "widget-x")`. With
 *   these there is no knowing which file it is, so the whole folder counts.
 *
 * Returns `{ folder, line, writtenText }` of the first one it finds, or null.
 */
export function namesNewPackage(text, newPackages, prFiles) {
  for (const folder of newPackages) {
    const [root, name] = folder.split("/");
    const n = escapeRegex(name);
    const shapes = [
      new RegExp(`(?<![\\w.@-])${escapeRegex(root)}/${n}${REST}${END}`, "g"),
      new RegExp(`(?<![\\w.@-])\\.\\./(?:\\.\\./)*${n}${REST}${END}`, "g"),
    ];
    // What was already read as a whole path is not read again as a loose piece.
    const readOnes = [];
    for (const shape of shapes) {
      for (const m of text.matchAll(shape)) {
        readOnes.push([m.index, m.index + m[0].length]);
        if (fallsOnItsTestSide(`${folder}${m[1]}`, prFiles)) {
          return { folder, line: lineOf(text, m.index), writtenText: m[0] };
        }
      }
    }
    // The root is named as a piece (`"packages"`, `packages/`) or reached by going up with a text that
    // is only `..` (`join(here, "..", "..", "widget-x")`, `resolve(here, "../..")`). A relative
    // import (`"../something"`) is not only `..`, so it does not count.
    const rootAsPiece = new RegExp(
      `(?<=["'\`/])${escapeRegex(root)}(?=["'\`/])|["'\`]\\.\\.(?:/\\.\\.)*/?["'\`]`,
    );
    if (!rootAsPiece.test(text)) continue;
    // A piece preceded by `@something/` is a package name (`@fx/widget-x`): it is resolved through
    // node_modules, and in C it never could (it is not part of what another change left out).
    const piece = new RegExp(`(?<!@[\\w.-]+/)(?<=["'\`/])${n}(?=["'\`/])`, "g");
    for (const m of text.matchAll(piece)) {
      if (readOnes.some(([from, until]) => m.index >= from && m.index < until)) continue;
      if (fallsOnItsTestSide(folder, prFiles)) {
        return { folder, line: lineOf(text, m.index), writtenText: m[0] };
      }
    }
  }
  return null;
}

/** The relative paths a file imports (`import … from`, `import()`, `require()`, `export … from`). */
function relativeImports(text) {
  const shape =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'`](\.{1,2}\/[^"'`]+)["'`]/g;
  return [...text.matchAll(shape)].map((m) => m[1]);
}

/**
 * The tests of C that the gate cannot judge because they, or a test-side file they import by
 * relative path (at any depth), name something of the test side of a package main does not have.
 *
 * - `tree`: the PR's copy, where the texts are read from.
 * - `tests`: the paths of the tests that would run in C.
 * - `changedOnes`: the test-side paths the PR adds or changes outside the new packages. One that
 *   names a new package and that no test of C reaches by relative path is returned separately
 *   (`supports`): the tests that use it some other way (by their package name, for example) cannot
 *   be known, and the PR has to say why that is fine.
 *
 * Returns `{ tests: Map<path, reason>, supports: [{ file, reason }] }`.
 */
export function testsNotJudged({ tree, tests, changedOnes, newPackages, prFiles }) {
  const result = { tests: new Map(), supports: [] };
  if (newPackages.size === 0) return result;
  const texts = new Map();
  const read = (filePath) => {
    if (!texts.has(filePath)) texts.set(filePath, readFileSync(join(tree, filePath), "utf8"));
    return texts.get(filePath);
  };
  const direct = new Map();
  const names_ = (filePath) => {
    if (!direct.has(filePath)) {
      direct.set(filePath, namesNewPackage(read(filePath), newPackages, prFiles));
    }
    return direct.get(filePath);
  };
  // Only test-side files outside the new packages are followed: the rest of tree C is main's code,
  // which does not name what main does not have.
  const followable = (filePath) =>
    isTestSide(filePath) &&
    !newPackages.has(packageFolder(filePath)) &&
    existsSync(join(tree, filePath)) &&
    statSync(join(tree, filePath)).isFile();
  const resolve = (from, specifier) => {
    const filePath = posix.normalize(posix.join(dirname(from), specifier));
    if (filePath.startsWith("../")) return null;
    return candidatesList(filePath).find(followable) ?? null;
  };
  const reached = new Set();
  for (const testItem of tests) {
    // Each test walks its own with its own list of visited files: an import cycle is cut there.
    const visited = new Set([testItem]);
    const pending = [[testItem, []]];
    let reason = null;
    while (pending.length > 0) {
      const [filePath, route] = pending.shift();
      reached.add(filePath);
      const found = names_(filePath);
      if (found !== null && reason === null) {
        const via = route.length === 0 ? "" : `imports ${route.join(" → ")}, which `;
        reason =
          `${via}names something of the test side of ${found.folder}, a package main does not ` +
          `have ("${found.writtenText}", ${filePath}:${found.line}): that is not in main's tree ` +
          "(#679), so failing there does not say whether the test tells the change apart";
      }
      for (const specifier of relativeImports(read(filePath))) {
        const nextIndex = resolve(filePath, specifier);
        if (nextIndex === null || visited.has(nextIndex)) continue;
        visited.add(nextIndex);
        pending.push([nextIndex, [...route, nextIndex]]);
      }
    }
    if (reason !== null) result.tests.set(testItem, reason);
  }
  for (const file of changedOnes) {
    if (reached.has(file) || !followable(file)) continue;
    const found = names_(file);
    if (found === null) continue;
    result.supports.push({
      file,
      reason:
        `${file} names something of the test side of ${found.folder}, a package main does not ` +
        `have ("${found.writtenText}", line ${found.line}), and no new or changed test imports it ` +
        "by relative path: the gate does not know which tests use it, and those count as " +
        "failing with main's code even if they fail only because that is not in main's tree (#679)",
    });
  }
  return result;
}
