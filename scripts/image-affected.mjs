// Can this change affect the server-mode image? Decides whether its end-to-end test runs
// (`deploy/server/image-connectors.test.mjs`), which takes long and needs Docker.
//
//   node scripts/image-affected.mjs <base> <head>
//
// It writes a single line on standard output: `yes` or `no`. Anything that is not exactly `no` (a
// different line, none, an error of the script) is read as `yes`: when in doubt the test runs,
// it is never skipped. The reasons go to standard error. Who calls it (`.github/workflows/ci.yml`
// and the local check) does:
//
//   [ "$(node scripts/image-affected.mjs "$base" "$head" 2>/dev/null)" = "no" ] || run=1
//
// The list lives only here and works the other way round. The image is built with `COPY . .` and runs commands
// that no other check runs (`build:migrate`, `build:ops`, the `standalone` output), so
// any file of the repo can break it. That is why the test runs unless EVERYTHING that
// changed is on the list of what is known not to go into what the image builds:
//   - documents: `docs/` and any `*.md`;
//   - tests and walks: `*.test.*`, `*.spec.*` and `apps/web/e2e/`;
//   - app code, `apps/web/src/` (another change asks to leave it out), except `apps/web/src/ops/`,
//     which `apps/web/build-ops.mjs` bundles into a single file for the image;
//   - `.github/`, except `.github/workflows/ci.yml`, which defines the image's job.
// `deploy/` is never exempt, nor its tests or documents: it is the image and its test.
// A new file, of a kind that was not foreseen, falls on the `yes` side: adding to the list of
// exempt ones is a decision written here, with its test; not adding it only costs one test too many.
// With no changed file it also says `yes`: either nothing changed (and the test is superfluous, but does no
// harm) or the base and the head arrived the wrong way round or are the same commit, and from here one cannot tell.
import { execFileSync } from "node:child_process";
import { calledDirectly } from "../deploy/direct-call.mjs";

const TEST_FILE_PATTERN = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Each exemption: why it does not affect the image and how the file is recognized. */
const EXEMPT = [
  { reason: "document", test: (f) => f.startsWith("docs/") || f.endsWith(".md") },
  {
    reason: "test or walk",
    test: (f) => TEST_FILE_PATTERN.test(f) || f.startsWith("apps/web/e2e/"),
  },
  {
    reason: "app code",
    test: (f) => f.startsWith("apps/web/src/") && !f.startsWith("apps/web/src/ops/"),
  },
  {
    reason: "GitHub configuration",
    test: (f) => f.startsWith(".github/") && f !== ".github/workflows/ci.yml",
  },
];

/** Decides from the list of changed files: `{ affects, reasons }`. */
export function decide(files) {
  // With no files there is nothing to exempt: one cannot say "everything that changed is exempt".
  if (files.length === 0) {
    return {
      affects: true,
      reasons: [
        "there is no changed file between the base and the head (are they the same commit, or the wrong way round?): it runs just in case",
      ],
    };
  }
  // `deploy/` is never exempt: the Dockerfile, the compose file and the image's own test live there.
  const affecting = files.filter(
    (f) => f.startsWith("deploy/") || !EXEMPT.some((exempt) => exempt.test(f)),
  );
  if (affecting.length === 0) return { affects: false, reasons: [] };
  const example = affecting.slice(0, 3).join(", ");
  return {
    affects: true,
    reasons: [
      `something changes that may go into the image: ${example}${affecting.length > 3 ? ", …" : ""}`,
    ],
  };
}

function changedFiles(base, tip, cwd) {
  const git = (range) =>
    execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", range, "--"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    })
      .split("\0")
      .filter((file) => file !== "");
  try {
    // What the branch changed since it split from the base: what the PR brings.
    return git(`${base}...${tip}`);
  } catch {
    // With no common ancestor at hand (a shallow copy): the two tips are compared, which gives too much.
    return git(`${base}..${tip}`);
  }
}

/**
 * What `judge` answers about the files that changed between two commits. It never throws: if it cannot
 * look (a commit it cannot find, a missing argument, `git` fails), it says yes.
 */
export function affectedBetween(judge, base, tip, cwd = process.cwd()) {
  if (!base || !tip) {
    return { affects: true, reasons: ["the base or the head is missing: it runs just in case"] };
  }
  // An argument starting with `-` would be read by git as an option (`--output=…` writes a file).
  if (base.startsWith("-") || tip.startsWith("-")) {
    return {
      affects: true,
      reasons: ["the base or the head is not a commit: it runs just in case"],
    };
  }
  try {
    return judge(changedFiles(base, tip, cwd));
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { affects: true, reasons: [`${base} could not be compared with ${tip}: ${detail}`] };
  }
}

/** The decision for two commits. Returns `{ affects, reasons }`. */
export function imageAffected(base, tip, cwd = process.cwd()) {
  return affectedBetween(decide, base, tip, cwd);
}

if (calledDirectly(import.meta.url)) {
  const [base, tip] = process.argv.slice(2);
  const { affects, reasons } = imageAffected(base, tip);
  for (const reason of reasons) console.error(`image: ${reason}`);
  if (!affects) console.error("image: nothing that changed affects the image");
  console.log(affects ? "yes" : "no");
}
