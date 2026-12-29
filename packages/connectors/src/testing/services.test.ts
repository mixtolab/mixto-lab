import { describe, expect, it } from "vitest";
import { type ServiceSuiteRunner, serviceSuite } from "./services";
import {
  checkService,
  KNOWN_TEST_SERVICES,
  missingServiceMessage,
  REQUIRE_SERVICES_VARIABLE,
  requiredServices,
} from "./services-env";

/**
 * A fake registry: it notes what was registered, without running anything or depending on any
 * service.
 */
function fakeRunner() {
  const registered: { kind: "describe" | "skip" | "it"; name: string; body: () => void }[] = [];
  const runner: ServiceSuiteRunner = {
    describe: (name, body) => registered.push({ kind: "describe", name, body }),
    describeSkip: (name, body) => registered.push({ kind: "skip", name, body }),
    it: (name, body) => registered.push({ kind: "it", name, body }),
  };
  return { runner, registered };
}

const REDIS = ["TEST_REDIS_URL"];

describe("servicios reales que las pruebas exigen (ADR 0107)", () => {
  it("la lista se lee por comas, sin importar espacios ni mayúsculas", () => {
    expect([...requiredServices({})]).toEqual([]);
    expect([...requiredServices({ [REQUIRE_SERVICES_VARIABLE]: "  " })]).toEqual([]);
    expect([...requiredServices({ [REQUIRE_SERVICES_VARIABLE]: "redis" })]).toEqual(["redis"]);
    expect([...requiredServices({ [REQUIRE_SERVICES_VARIABLE]: " Redis , s3," })].sort()).toEqual([
      "redis",
      "s3",
    ]);
  });

  it("un nombre que no existe es un error, no un servicio que nadie exige", () => {
    expect(() => requiredServices({ [REQUIRE_SERVICES_VARIABLE]: "rdis" })).toThrow(/rdis/);
    expect(() => requiredServices({ [REQUIRE_SERVICES_VARIABLE]: "redis,oracle" })).toThrow(
      /oracle/,
    );
    expect([...requiredServices({ [REQUIRE_SERVICES_VARIABLE]: "mysql,mariadb" })]).toEqual([
      "mysql",
      "mariadb",
    ]);
    expect(KNOWN_TEST_SERVICES).toEqual(
      expect.arrayContaining(["postgres", "redis", "s3", "pg17", "mysql", "mariadb"]),
    );
  });

  it("con las variables, corre; sin ellas, falla si se exige y se salta si no", () => {
    const required = { [REQUIRE_SERVICES_VARIABLE]: "redis" };
    expect(checkService("redis", REDIS, { TEST_REDIS_URL: "redis://x" }).outcome).toBe("ready");
    expect(checkService("redis", REDIS, { ...required, TEST_REDIS_URL: "redis://x" }).outcome).toBe(
      "ready",
    );
    expect(checkService("redis", REDIS, {}).outcome).toBe("skip");
    expect(checkService("redis", REDIS, required).outcome).toBe("fail");
    // Blank counts as missing.
    expect(checkService("redis", REDIS, { ...required, TEST_REDIS_URL: "  " })).toMatchObject({
      outcome: "fail",
      missing: ["TEST_REDIS_URL"],
    });
    // Demanding another service does not demand this one.
    expect(checkService("redis", REDIS, { [REQUIRE_SERVICES_VARIABLE]: "s3" }).outcome).toBe(
      "skip",
    );
  });

  it("el mensaje dice qué variable falta y cómo salir", () => {
    const message = missingServiceMessage(
      checkService("redis", ["TEST_REDIS_URL"], { [REQUIRE_SERVICES_VARIABLE]: "redis" }),
    );
    expect(message).toContain("TEST_REDIS_URL");
    expect(message).toContain(REQUIRE_SERVICES_VARIABLE);
  });

  describe("serviceSuite", () => {
    it("con las variables registra la suite", () => {
      const { runner, registered } = fakeRunner();
      let ran = false;
      serviceSuite(
        "redis",
        REDIS,
        "caché en Redis",
        () => {
          ran = true;
        },
        { env: { TEST_REDIS_URL: "redis://x" }, runner },
      );
      expect(registered.map((r) => r.kind)).toEqual(["describe"]);
      registered[0]?.body();
      expect(ran).toBe(true);
    });

    it("sin ellas y sin exigirlo, la salta y no corre el cuerpo", () => {
      const { runner, registered } = fakeRunner();
      let ran = false;
      serviceSuite(
        "redis",
        REDIS,
        "caché en Redis",
        () => {
          ran = true;
        },
        { env: {}, runner },
      );
      expect(registered.map((r) => r.kind)).toEqual(["skip"]);
      expect(registered[0]?.name).toContain("TEST_REDIS_URL");
      registered[0]?.body();
      expect(ran).toBe(false);
    });

    it("sin ellas y exigiéndolo, registra una prueba que falla y dice cuál falta", () => {
      const { runner, registered } = fakeRunner();
      let ran = false;
      serviceSuite(
        "redis",
        REDIS,
        "caché en Redis",
        () => {
          ran = true;
        },
        { env: { [REQUIRE_SERVICES_VARIABLE]: "redis" }, runner },
      );
      // Neither skips nor runs the body: it leaves a test whose body throws.
      expect(registered.map((r) => r.kind)).toEqual(["describe"]);
      registered[0]?.body();
      const failing = registered.find((r) => r.kind === "it");
      expect(failing).toBeDefined();
      expect(() => failing?.body()).toThrow(/TEST_REDIS_URL/);
      expect(ran).toBe(false);
    });
  });
});
