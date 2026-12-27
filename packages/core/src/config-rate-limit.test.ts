/**
 * Los topes del límite de peticiones (ADR 0125): sus valores de fábrica, que se pueden
 * cambiar y que un valor raro no deja arrancar. Cada tope compartido tiene que superar lo que
 * una sola persona gasta de él.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { AppError } from "./errors";

const valid = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/var/lib/app/files",
};

function problemsOf(env: Record<string, string | undefined>) {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return (error as AppError).details.problems as { variable: string; problem: string }[];
  }
  throw new Error("expected loadConfig to throw");
}

describe("los topes del límite de peticiones", () => {
  it("de fábrica", () => {
    const config = loadConfig(valid);
    expect({
      perFlow: config.OIDC_CALLBACK_MAX_PER_FLOW,
      perAddress: config.OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS,
      global: config.OIDC_CALLBACK_MAX_FAILURES,
      perPerson: config.CONNECTION_TEST_MAX_PER_PERSON,
      perPersonAndConnection: config.CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION,
      perConnection: config.CONNECTION_TEST_MAX_PER_CONNECTION,
      draftPerPerson: config.CONNECTION_DRAFT_MAX_PER_PERSON,
      draftPerWorkspace: config.CONNECTION_DRAFT_MAX_PER_WORKSPACE,
    }).toEqual({
      perFlow: 3,
      perAddress: 20,
      global: 200,
      perPerson: 60,
      perPersonAndConnection: 20,
      perConnection: 60,
      draftPerPerson: 30,
      draftPerWorkspace: 90,
    });
  });

  it("los valores de fábrica cumplen lo que la configuración exige entre ellos", () => {
    // Si alguien cambia un valor de fábrica y rompe la regla, la app de fábrica no arranca.
    expect(() => loadConfig(valid)).not.toThrow();
  });

  it("se pueden cambiar; una variable vacía vale lo mismo que no ponerla", () => {
    const config = loadConfig({
      ...valid,
      OIDC_CALLBACK_MAX_PER_FLOW: "5",
      OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS: "40",
      OIDC_CALLBACK_MAX_FAILURES: "400",
      CONNECTION_TEST_MAX_PER_PERSON: "100",
      CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION: "10",
      CONNECTION_TEST_MAX_PER_CONNECTION: "30",
      CONNECTION_DRAFT_MAX_PER_PERSON: "15",
      CONNECTION_DRAFT_MAX_PER_WORKSPACE: "45",
    });
    expect(config.OIDC_CALLBACK_MAX_PER_FLOW).toBe(5);
    expect(config.OIDC_CALLBACK_MAX_FAILURES).toBe(400);
    expect(config.CONNECTION_TEST_MAX_PER_PERSON).toBe(100);
    expect(config.CONNECTION_DRAFT_MAX_PER_WORKSPACE).toBe(45);
    expect(
      loadConfig({ ...valid, OIDC_CALLBACK_MAX_PER_FLOW: "" }).OIDC_CALLBACK_MAX_PER_FLOW,
    ).toBe(3);
  });

  it.each([
    ["OIDC_CALLBACK_MAX_PER_FLOW", "0"],
    ["OIDC_CALLBACK_MAX_PER_FLOW", "21"],
    ["OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS", "0"],
    ["OIDC_CALLBACK_MAX_FAILURES", "100001"],
    ["CONNECTION_TEST_MAX_PER_PERSON", "0"],
    ["CONNECTION_TEST_MAX_PER_PERSON", "10001"],
    ["CONNECTION_DRAFT_MAX_PER_PERSON", "-1"],
    ["CONNECTION_DRAFT_MAX_PER_WORKSPACE", "muchos"],
    ["CONNECTION_TEST_MAX_PER_CONNECTION", "2.5"],
  ])("%s=%s no deja arrancar y el error nombra la variable", (variable, value) => {
    expect(problemsOf({ ...valid, [variable]: value }).map((p) => p.variable)).toContain(variable);
  });

  it.each([
    ["OIDC_CALLBACK_MAX_FAILURES", "OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS"],
    ["CONNECTION_TEST_MAX_PER_CONNECTION", "CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION"],
    ["CONNECTION_DRAFT_MAX_PER_WORKSPACE", "CONNECTION_DRAFT_MAX_PER_PERSON"],
  ])(
    "%s tiene que ser mayor que %s: una persona no deja sin salida a las demás",
    (shared, personal) => {
      // Igual no sirve: una sola persona podría gastarlo entero.
      const equal = problemsOf({ ...valid, [shared]: "10", [personal]: "10" });
      expect(equal).toEqual([{ variable: shared, problem: `must be greater than ${personal}` }]);
      // Menor, tampoco; y subir lo compartido por encima sí arranca.
      expect(
        problemsOf({ ...valid, [shared]: "5", [personal]: "10" }).map((p) => p.variable),
      ).toEqual([shared]);
      expect(() => loadConfig({ ...valid, [shared]: "11", [personal]: "10" })).not.toThrow();
    },
  );

  it("bajar lo personal por debajo del valor de fábrica de lo compartido sigue arrancando", () => {
    expect(() =>
      loadConfig({ ...valid, OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS: "5" }),
    ).not.toThrow();
    // Y subir lo personal por encima de lo compartido de fábrica, no: el error nombra lo compartido.
    expect(
      problemsOf({ ...valid, OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS: "300" }).map(
        (p) => p.variable,
      ),
    ).toEqual(["OIDC_CALLBACK_MAX_FAILURES"]);
  });
});
