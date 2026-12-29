/**
 * Suites that need a real service, for vitest (ADR 0107). The rule (when it runs, when it is
 * skipped and when it fails) is in `services-env.ts`, which the Playwright walkthroughs also use.
 */
import { describe, it } from "vitest";
import { checkService, missingServiceMessage, type TestService } from "./services-env";

/** With what the suite is registered. Vitest by default; the helper's tests pass a fake one. */
export interface ServiceSuiteRunner {
  describe(name: string, body: () => void): void;
  describeSkip(name: string, body: () => void): void;
  it(name: string, body: () => void): void;
}

const vitestRunner: ServiceSuiteRunner = {
  describe: (name, body) => describe(name, body),
  describeSkip: (name, body) => describe.skip(name, body),
  it: (name, body) => it(name, body),
};

export interface ServiceSuiteOptions {
  env?: Readonly<Record<string, string | undefined>>;
  runner?: ServiceSuiteRunner;
}

/**
 * Registers `body` if the service variables are there. If they are missing and the run demands the
 * service (`MIXTO_TEST_REQUIRE_SERVICES`), it registers a test that **fails** saying which are
 * missing; if it does not demand it, the suite is skipped, as always.
 */
export function serviceSuite(
  service: TestService,
  variables: readonly string[],
  title: string,
  body: () => void,
  options: ServiceSuiteOptions = {},
): void {
  const runner = options.runner ?? vitestRunner;
  const check = checkService(service, variables, options.env);
  if (check.outcome === "ready") {
    runner.describe(title, body);
    return;
  }
  if (check.outcome === "fail") {
    runner.describe(`${title}: falta el servicio ${service}`, () => {
      runner.it(`el servicio ${service} se exige y no está`, () => {
        throw new Error(missingServiceMessage(check));
      });
    });
    return;
  }
  runner.describeSkip(`${title}: faltan ${check.missing.join(", ")}`, () => {
    runner.it("se salta", () => {});
  });
}
