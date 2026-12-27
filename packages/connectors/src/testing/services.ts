/**
 * Suites que necesitan un servicio real, para vitest (ADR 0107). La regla (cuándo corre, cuándo se
 * salta y cuándo falla) está en `services-env.ts`, que también usan los recorridos de Playwright.
 */
import { describe, it } from "vitest";
import { checkService, missingServiceMessage, type TestService } from "./services-env";

/** Con qué se registra la suite. Vitest por defecto; las pruebas del ayudante pasan uno de mentira. */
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
 * Registra `body` si las variables del servicio están. Si faltan y la corrida exige el servicio
 * (`MIXTO_TEST_REQUIRE_SERVICES`), registra una prueba que **falla** diciendo cuáles faltan; si no
 * lo exige, la suite se salta, como siempre.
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
