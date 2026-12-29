// Reading the PR description, which is where its declarations come from (ADR 0119 and 0139).
// Not being able to read it is not a red for the PR: it is retried with a growing wait and, if it
// goes on, the gate says it could not be read. It never carries on without it: that would be
// judging the PR without having looked at it.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { setting } from "./ejecutar.mjs";

/** How many times GitHub is asked before giving up. */
export const ATTEMPTS = 5;
/** The wait after the first failed attempt; it doubles each time: 5, 10, 20 and 40 s. */
const BASE_WAIT_MS = Number(setting("COMPUERTA_ESPERA_GH_MS", "5000"));
/** With a limit: with no network, `gh` cannot leave the gate (and the control's turn) waiting. */
const GH_TIMEOUT_MS = 60_000;

export class UnreadableDescription extends Error {}

function requestJson(pr, { env, signal }) {
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      ["pr", "view", pr, "--json", "body", "--jq", ".body"],
      { env, signal, timeout: GH_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const reason = error.killed
          ? `did not answer in ${GH_TIMEOUT_MS / 1000} s`
          : stderr.trim().split("\n").at(-1) || error.message;
        reject(new Error(reason));
      },
    );
  });
}

async function requestWithRetries(pr, options, notify) {
  // Without a number, `gh pr view` looks at the PR of the current branch: it would read another one.
  if (!/^\d+$/.test(pr)) throw new UnreadableDescription(`"${pr}" is not a PR number`);
  let waiting = BASE_WAIT_MS;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await requestJson(pr, options);
    } catch (error) {
      if (attempt === ATTEMPTS) {
        throw new UnreadableDescription(
          `gh could not read PR #${pr} after ${ATTEMPTS} attempts: ${error.message}`,
        );
      }
      notify(
        `gh could not read PR #${pr} (attempt ${attempt} of ${ATTEMPTS}: ${error.message}); ` +
          `retrying in ${waiting / 1000} s`,
      );
      await new Promise((resolve) => setTimeout(resolve, waiting));
      waiting *= 2;
    }
  }
}

function readTextFile(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    throw new UnreadableDescription(`could not read ${filePath}: ${error.message}`);
  }
}

/**
 * Puts together the texts where the PR declares: `--cuerpo`, `--declaracion` and the description of
 * `--pr`. If any of the requested ones cannot be read, throws `UnreadableDescription`.
 */
export async function readDescription(
  { cuerpo: body, declaracion: declaration, pr },
  { env = process.env, signal, notify = console.log } = {},
) {
  const texts = [];
  if (body !== undefined) texts.push(readTextFile(body));
  if (declaration !== undefined) texts.push(readTextFile(declaration));
  if (pr !== undefined) texts.push(await requestWithRetries(pr, { env, signal }, notify));
  return texts.join("\n");
}
