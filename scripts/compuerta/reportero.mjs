// The gate's reporter (ADR 0119). Vitest loads it from the command line, from main's copy, next to
// the JSON one. It looks at things the JSON report does not carry and that the flags alone do not
// guarantee:
//
// - each project's already resolved configuration: command-line flags do not reach the projects of
//   `test.projects`, so a configuration with projects left "require assertions" and "no retries"
//   without effect without anything saying so;
// - each test that passed after a retry: a test can ask for its own retries (`{ retry: 3 }`), and
//   that beats the flag.
//
// - which file and which test started and did not finish, for the trace of a package that hangs
//   (ADR 0129): with the JSON report, vitest writes nothing until the end, and a hung package would
//   not say which test it had under way.
//
// - what the tests write with `console`, which the JSON report does not carry either: the warning a
//   test leaves when it fails was being lost precisely inside the gate. It goes out on vitest's
//   output, which the gate saves with the rest of the package that fails (ADR 0206). Likewise the
//   errors that belong to no test (a promise nobody caught): vitest exits with 1 and nothing said
//   why.
//
// It writes one line of JSON per item into the file the gate passes it. If the file does not carry
// the line of any project, the gate takes it that the reporter did not run: red.
import { appendFileSync } from "node:fs";
import { relative } from "node:path";
import { inspect } from "node:util";

/** The variable through which the gate tells this reporter where to write. */
export const REPORT_VARIABLE = "COMPUERTA_REPORTE";

const destination = process.env[REPORT_VARIABLE];

function note(datum) {
  if (destination) appendFileSync(destination, `${JSON.stringify(datum)}\n`);
}

function retriesOf(value) {
  if (typeof value === "number") return value;
  return typeof value?.count === "number" ? value.count : 0;
}

/** What vitest adds to what was thrown. */
const OF_VITEST = new Set(["VITEST_TEST_NAME", "VITEST_TEST_PATH", "type"]);

/**
 * What was thrown. An `Error` arrives with its name; a text or a number, only in `message`; an
 * object, with its fields loose.
 */
function whatItWas(error) {
  if (typeof error.name === "string") return `${error.name}: ${error.message}`;
  const fields = Object.fromEntries(Object.entries(error).filter(([c]) => !OF_VITEST.has(c)));
  const textOnly = Object.keys(fields).every((c) => c === "message");
  return `what was thrown is ${inspect(textOnly ? fields.message : fields, { breakLength: Infinity })}`;
}

export default class GateReporter {
  onInit(vitest) {
    this.vitest = vitest;
    for (const project of vitest.projects ?? []) {
      const config = project.config ?? {};
      note({
        kind: "proyecto",
        name: String(project.name ?? ""),
        requiresAssertions: config.expect?.requireAssertions === true,
        retries: retriesOf(config.retry),
        allowsOnly: config.allowOnly !== false,
        atOnce: config.sequence?.concurrent === true,
      });
    }
  }

  onUserConsoleLog(writtenText) {
    const ofFile =
      writtenText.taskId === undefined
        ? undefined
        : this.vitest?.state.getReportedEntityById(writtenText.taskId);
    const who = ofFile?.fullName ?? ofFile?.relativeModuleId ?? "outside a test";
    const output = writtenText.type === "stderr" ? process.stderr : process.stdout;
    output.write(`[${who}] ${writtenText.content.replace(/\n?$/, "\n")}`);
  }

  onTestRunEnd(_modules, errors) {
    for (const error of errors) if (error.stack) process.stderr.write(`${error.stack}\n`);
    // The last thing, one line per error: the gate shows only the end of the output.
    for (const error of errors) {
      const file = error.VITEST_TEST_PATH;
      const where = file ? ` in ${relative(this.vitest.config.root, file)}` : "";
      // Clipped: a long message would leave the file and the other errors out of the end.
      const what = whatItWas(error)
        .replace(/\s*\n\s*/g, " ")
        .slice(0, 300);
      process.stderr.write(`Stray error${where}: ${what}\n`);
    }
  }

  onTestModuleStart(moduleName) {
    note({ kind: "archivo-inicio", file: String(moduleName.moduleId ?? "") });
  }

  onTestModuleEnd(moduleName) {
    note({ kind: "archivo-fin", file: String(moduleName.moduleId ?? "") });
  }

  onTestCaseReady(testCase) {
    note({
      kind: "prueba-inicio",
      file: String(testCase.module?.moduleId ?? ""),
      name: String(testCase.fullName ?? testCase.name ?? ""),
    });
  }

  onTestCaseResult(testCase) {
    note({
      kind: "prueba-fin",
      file: String(testCase.module?.moduleId ?? ""),
      name: String(testCase.fullName ?? testCase.name ?? ""),
    });
    const metric = testCase.diagnostic?.();
    if (metric && metric.retryCount > 0) {
      note({
        kind: "reintento",
        file: String(testCase.module?.moduleId ?? ""),
        name: String(testCase.fullName ?? testCase.name ?? ""),
        times: metric.retryCount,
      });
    }
  }
}
