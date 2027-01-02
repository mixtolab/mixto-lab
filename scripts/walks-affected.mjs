// Can this change affect the walks? Decides whether `flows-part` runs them (ADR 0357): they take long,
// on several machines.
//
//   node scripts/walks-affected.mjs <base> <head>
//
// It writes a single line on standard output: `yes` or `no`, read like the one of
// `image-affected.mjs`: anything that is not exactly `no` runs them. The reasons go to standard error.
//
// They run unless EVERYTHING that changed is in a place that neither the web app, nor its build, nor
// its walks read:
//   - `docs/` and the `*.md` at the root of the repo;
//   - `apps/desktop/`, the desktop app;
//   - `apps/chart-gallery/`, the gallery of the charting layer;
//   - `apps/site/`, the website.
// Their own tests are not skipped, the gate runs them, and `Build` builds whatever of them has a build.
// A new place falls on the `yes` side: adding to this list is a decision written here, with its test.
import { calledDirectly } from "../deploy/direct-call.mjs";
import { affectedBetween } from "./image-affected.mjs";

/** The apps that are not part of the web app. Nothing it is built from may use them (a test says so). */
export const APART = ["apps/desktop/", "apps/chart-gallery/", "apps/site/"];

const exempt = (file) =>
  file.startsWith("docs/") ||
  /^[^/]+\.md$/.test(file) ||
  APART.some((folder) => file.startsWith(folder));

/** Decides from the list of changed files: `{ affects, reasons }`. */
export function decide(files) {
  // With no files there is nothing to exempt: one cannot say "everything that changed is exempt".
  if (files.length === 0) {
    return {
      affects: true,
      reasons: ["there is no changed file between the base and the head: they run just in case"],
    };
  }
  const affecting = files.filter((file) => !exempt(file));
  if (affecting.length === 0) return { affects: false, reasons: [] };
  const example = affecting.slice(0, 3).join(", ");
  return {
    affects: true,
    reasons: [
      `something changes that the walks may see: ${example}${affecting.length > 3 ? ", …" : ""}`,
    ],
  };
}

/** The decision for two commits. Returns `{ affects, reasons }`. */
export function walksAffected(base, tip, cwd = process.cwd()) {
  return affectedBetween(decide, base, tip, cwd);
}

if (calledDirectly(import.meta.url)) {
  const [base, tip] = process.argv.slice(2);
  const { affects, reasons } = walksAffected(base, tip);
  for (const reason of reasons) console.error(`walks: ${reason}`);
  if (!affects) console.error("walks: nothing that changed can affect them");
  console.log(affects ? "yes" : "no");
}
