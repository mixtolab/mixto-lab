// The test gate's working trees (ADR 0119). All of them come from git objects, never from the
// PR's disk, and live in a temporary folder that the gate creates and deletes.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCommand, setting } from "./ejecutar.mjs";
import { isTestSide, packageFolder } from "./lado-de-pruebas.mjs";

/** The file paths of a folder, without going into `node_modules`. */
export function list(root, dir = "") {
  const filePaths = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const filePath = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) filePaths.push(...list(root, filePath));
    else filePaths.push(filePath);
  }
  return filePaths;
}

/**
 * Leaves the test side of `destination` exactly as it is in `origin`: deletes what the
 * destination has on that side and the origin does not, and copies what the origin has. Whatever is
 * in the package folders in `outside` is not touched: this way main's tree only receives the PR's
 * tests that main can run, and not a folder of a package main does not have, half filled, which
 * another package's previous step walks through.
 */
export function overlayTestSide(destination, source, outside = new Set()) {
  restoreFromMain(
    destination,
    source,
    (filePath) => isTestSide(filePath) && !outside.has(packageFolder(filePath)),
  );
}

/**
 * Leaves in `destination` the files matching `which` exactly as they are in `origin`: deletes the
 * ones the destination has and the origin does not, and copies the origin's.
 */
export function restoreFromMain(destination, source, which) {
  const fromSource = list(source).filter(which);
  const permitted = new Set(fromSource);
  for (const filePath of list(destination).filter(which)) {
    if (!permitted.has(filePath)) rmSync(join(destination, filePath), { force: true });
  }
  for (const filePath of fromSource) {
    mkdirSync(dirname(join(destination, filePath)), { recursive: true });
    cpSync(join(source, filePath), join(destination, filePath), { verbatimSymlinks: true });
  }
}

/** Copies an extracted tree somewhere else (still without `node_modules`, so it is cheap). */
export function copyTree(source, destination) {
  cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
}

/**
 * Gives a tree a git history of a single commit. Some tests ask git for the files of the repo
 * (`git ls-files`), and a tree taken out with `git archive` has no `.git`.
 */
export async function initGit(tree, env) {
  const commandLine =
    "git init -q && git add -A && git -c user.name=compuerta -c user.email=compuerta@example.invalid commit -q -m tree --no-gpg-sign";
  const r = await runCommand("sh", ["-c", commandLine], { cwd: tree, env, limitMs: 5 * 60 * 1000 });
  return r.code === 0 ? null : `Could not start git in the working tree:\n${r.output.slice(-800)}`;
}

/** Records in the tree's git history what changed after it was started. */
export async function commitGit(tree, env) {
  const commandLine =
    "git add -A && git -c user.name=compuerta -c user.email=compuerta@example.invalid commit -q --allow-empty -m tests --no-gpg-sign";
  const r = await runCommand("sh", ["-c", commandLine], { cwd: tree, env, limitMs: 5 * 60 * 1000 });
  return r.code === 0 ? null : `Could not commit the working tree in git:\n${r.output.slice(-800)}`;
}

/** Installs a tree's dependencies with its lockfile. */
export async function installDependencies(tree, env) {
  const commandLine = setting("COMPUERTA_INSTALACION", "pnpm install --frozen-lockfile");
  const r = await runCommand("sh", ["-c", commandLine], {
    cwd: tree,
    env,
    limitMs: 10 * 60 * 1000,
  });
  return r.code === 0
    ? null
    : `Could not install the dependencies (${commandLine}):\n${r.output.slice(-1500)}`;
}

export function exists(tree, filePath) {
  return existsSync(join(tree, filePath));
}
