import { describe, expect, it } from "vitest";
import { AGENT_OUTPUT_LEVELS } from "./agent-output";
import { loadConfig } from "./config";
import { AppError } from "./errors";

const valid = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  // A made-up key for the tests: bytes 0 to 31.
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/var/lib/app/files",
};

function problemsOf(env: Record<string, string | undefined>) {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const e = error as AppError;
    expect(e.code).toBe("config_invalid");
    return e.details.problems as { variable: string; problem: string }[];
  }
  throw new Error("expected loadConfig to throw");
}

describe("the Google client of the installation and the desktop app (ADR 0383)", () => {
  it("is set up whole or not at all, and nothing is the desktop app unless it says so", () => {
    expect(loadConfig(valid).GOOGLE_CLIENT_ID).toBeUndefined();
    expect(loadConfig(valid).DESKTOP_APP).toBe("0");
    const google = {
      GOOGLE_CLIENT_ID: "mixto.apps.ejemplo.test",
      GOOGLE_CLIENT_SECRET: "inventado",
    };
    expect(loadConfig({ ...valid, ...google, DESKTOP_APP: "1" })).toMatchObject({
      ...google,
      DESKTOP_APP: "1",
    });
    for (const missing of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const) {
      expect(problemsOf({ ...valid, ...google, [missing]: undefined })).toMatchObject([
        { variable: missing },
      ]);
    }
    expect(problemsOf({ ...valid, DESKTOP_APP: "si" })).toMatchObject([
      { variable: "DESKTOP_APP" },
    ]);
  });
});

describe("loadConfig", () => {
  it("acepta una configuración completa y pone valores por defecto", () => {
    const config = loadConfig(valid);
    expect(config.RUN_MODE).toBe("server");
    expect(config.CACHE_DRIVER).toBe("postgres");
    expect(config.DATABASE_POOL_MAX).toBe(10);
    expect(config.LOG_LEVEL).toBe("info");
  });

  it("nombra cada variable que falta", () => {
    const problems = problemsOf({ APP_URL: valid.APP_URL, FILES_DIR: valid.FILES_DIR });
    expect(problems.map((p) => p.variable).sort()).toEqual([
      "AUTH_SECRET",
      "DATABASE_URL",
      "MASTER_KEY",
      "TICK_SECRET",
    ]);
    expect(problems.every((p) => p.problem === "is missing")).toBe(true);
  });

  it("con el entorno vacío nombra también las variables que dependen de otras", () => {
    expect(
      problemsOf({})
        .map((p) => p.variable)
        .sort(),
    ).toEqual(["APP_URL", "AUTH_SECRET", "DATABASE_URL", "FILES_DIR", "MASTER_KEY", "TICK_SECRET"]);
  });

  it("el mensaje del error lista las variables por nombre", () => {
    const { DATABASE_URL: _omit, ...rest } = valid;
    expect(() => loadConfig(rest)).toThrow(/DATABASE_URL is missing/);
  });

  it("una variable vacía cuenta como ausente", () => {
    const problems = problemsOf({ ...valid, AUTH_SECRET: "  " });
    expect(problems).toEqual([{ variable: "AUTH_SECRET", problem: "is missing" }]);
  });

  it("rechaza valores inválidos y dice por qué", () => {
    const problems = problemsOf({ ...valid, DATABASE_URL: "mysql://x", AUTH_SECRET: "corto" });
    expect(problems.map((p) => p.variable).sort()).toEqual(["AUTH_SECRET", "DATABASE_URL"]);
  });

  it("exige las variables que dependen del adaptador elegido", () => {
    expect(problemsOf({ ...valid, CACHE_DRIVER: "redis" })).toContainEqual({
      variable: "REDIS_URL",
      problem: "is required when CACHE_DRIVER=redis",
    });
    const s3 = problemsOf({ ...valid, FILES_DRIVER: "s3" }).map((p) => p.variable);
    expect(s3.sort()).toEqual([
      "S3_ACCESS_KEY_ID",
      "S3_BUCKET",
      "S3_ENDPOINT",
      "S3_REGION",
      "S3_SECRET_ACCESS_KEY",
    ]);
  });

  it("arranca con la caché en Redis, en modo servidor y en modo serverless", () => {
    const env = {
      ...valid,
      CACHE_DRIVER: "redis",
      REDIS_URL: "redis://cache.example.test:6379",
      PLAINTEXT_NETWORKS: "cache.example.test",
    };
    const config = loadConfig(env);
    expect(config.CACHE_DRIVER).toBe("redis");
    expect(config.REDIS_URL).toBe("redis://cache.example.test:6379");
    // Without settings of its own, the client deadlines are the factory ones.
    expect([
      config.REDIS_CONNECT_TIMEOUT_SECONDS,
      config.REDIS_COMMAND_TIMEOUT_SECONDS,
      config.REDIS_KEEPALIVE_SECONDS,
    ]).toEqual([10, 3, 30]);
    const { FILES_DIR: _omit, ...rest } = env;
    const serverless = {
      ...rest,
      RUN_MODE: "serverless",
      // Without the address header, serverless does not start (ADR 0133). A made-up name.
      CLIENT_IP_HEADER: "x-direccion-inventada",
      FILES_DRIVER: "s3",
      S3_ENDPOINT: "https://files.example.test",
      S3_REGION: "region-1",
      S3_BUCKET: "mixto",
      S3_ACCESS_KEY_ID: "id",
      S3_SECRET_ACCESS_KEY: "secret",
    };
    expect(loadConfig(serverless).CACHE_DRIVER).toBe("redis");
  });

  it("con la caché en Redis, sin dirección o con la dirección en blanco, no arranca", () => {
    const expected = { variable: "REDIS_URL", problem: "is required when CACHE_DRIVER=redis" };
    expect(problemsOf({ ...valid, CACHE_DRIVER: "redis" })).toEqual([expected]);
    expect(problemsOf({ ...valid, CACHE_DRIVER: "redis", REDIS_URL: "   " })).toEqual([expected]);
  });

  it("los plazos del cliente de Redis se leen en segundos y se validan", () => {
    const env = {
      ...valid,
      CACHE_DRIVER: "redis",
      REDIS_URL: "redis://cache.example.test",
      PLAINTEXT_NETWORKS: "cache.example.test",
      REDIS_CONNECT_TIMEOUT_SECONDS: "3",
      REDIS_COMMAND_TIMEOUT_SECONDS: "2",
      REDIS_KEEPALIVE_SECONDS: "60",
    };
    const config = loadConfig(env);
    expect([
      config.REDIS_CONNECT_TIMEOUT_SECONDS,
      config.REDIS_COMMAND_TIMEOUT_SECONDS,
      config.REDIS_KEEPALIVE_SECONDS,
    ]).toEqual([3, 2, 60]);
    for (const name of [
      "REDIS_CONNECT_TIMEOUT_SECONDS",
      "REDIS_COMMAND_TIMEOUT_SECONDS",
      "REDIS_KEEPALIVE_SECONDS",
    ]) {
      for (const bad of ["0", "-1", "1.5", "abc", "100000"]) {
        expect(problemsOf({ ...env, [name]: bad }).map((p) => p.variable)).toEqual([name]);
      }
    }
  });

  it("acepta almacenamiento S3 completo y pide la dirección sin ruta", () => {
    const s3 = {
      ...valid,
      FILES_DRIVER: "s3",
      S3_ENDPOINT: "https://files.example.test",
      S3_REGION: "region-1",
      S3_BUCKET: "mixto",
      S3_ACCESS_KEY_ID: "id",
      S3_SECRET_ACCESS_KEY: "secret",
    };
    const config = loadConfig(s3);
    expect(config.S3_URL_STYLE).toBe("path");
    expect(loadConfig({ ...s3, S3_URL_STYLE: "virtual" }).S3_URL_STYLE).toBe("virtual");
    for (const S3_ENDPOINT of ["files.example.test", "https://files.example.test/mixto"]) {
      expect(problemsOf({ ...s3, S3_ENDPOINT }).map((p) => p.variable)).toEqual(["S3_ENDPOINT"]);
    }
  });

  it("en modo serverless no permite caché en memoria ni archivos en disco", () => {
    const problems = problemsOf({
      ...valid,
      RUN_MODE: "serverless",
      CACHE_DRIVER: "memory",
      CLIENT_IP_HEADER: "x-direccion-inventada",
    });
    expect(problems.map((p) => p.variable).sort()).toEqual(["CACHE_DRIVER", "FILES_DRIVER"]);
  });

  it("con más de una instancia no permite caché en memoria", () => {
    const problems = problemsOf({ ...valid, CACHE_DRIVER: "memory", INSTANCE_COUNT: "2" });
    expect(problems.map((p) => p.variable)).toEqual(["CACHE_DRIVER"]);
  });

  it("en modo serverless sin adaptador de archivos avisa solo lo que hay que cambiar", () => {
    const { FILES_DIR: _omit, ...rest } = valid;
    expect(
      problemsOf({ ...rest, RUN_MODE: "serverless", CLIENT_IP_HEADER: "x-direccion-inventada" }),
    ).toEqual([{ variable: "FILES_DRIVER", problem: "cannot be disk when RUN_MODE=serverless" }]);
  });

  it("en modo serverless sin la cabecera de la dirección no arranca, y dice qué poner (ADR 0133)", () => {
    const serverless = {
      ...valid,
      RUN_MODE: "serverless",
      FILES_DRIVER: "s3",
      S3_ENDPOINT: "https://files.example.test",
      S3_REGION: "region-1",
      S3_BUCKET: "mixto",
      S3_ACCESS_KEY_ID: "id",
      S3_SECRET_ACCESS_KEY: "secret",
    };
    for (const CLIENT_IP_HEADER of [undefined, "", "   "]) {
      expect(problemsOf({ ...serverless, CLIENT_IP_HEADER })).toEqual([
        {
          variable: "CLIENT_IP_HEADER",
          problem:
            "is required when RUN_MODE=serverless: set it to the header in which the platform puts the address of whoever makes the request (see docs/deployment/serverless.md)",
        },
      ]);
    }
    expect(loadConfig({ ...serverless, CLIENT_IP_HEADER: "X-Real-IP" }).CLIENT_IP_HEADER).toBe(
      "x-real-ip",
    );
    // In server mode it is still optional: the compose sets it, and without it the app starts.
    expect(valid).not.toHaveProperty("CLIENT_IP_HEADER");
    expect(loadConfig(valid).CLIENT_IP_HEADER).toBeUndefined();
  });

  it("los topes del inicio con el proveedor tienen su valor de fábrica y su rango (ADR 0133)", () => {
    const config = loadConfig(valid);
    expect(config.OIDC_START_MAX_PER_ADDRESS).toBe(30);
    expect(config.OIDC_DISCOVERY_RETRY_SECONDS).toBe(30);
    for (const [variable, value] of [
      ["OIDC_START_MAX_PER_ADDRESS", "0"],
      ["OIDC_START_MAX_PER_ADDRESS", "10001"],
      ["OIDC_DISCOVERY_RETRY_SECONDS", "0"],
      ["OIDC_DISCOVERY_RETRY_SECONDS", "3601"],
    ] as const) {
      expect(problemsOf({ ...valid, [variable]: value }).map((p) => p.variable)).toEqual([
        variable,
      ]);
    }
  });

  it("la dirección de la app tiene que ser http o https", () => {
    for (const APP_URL of ["javascript:alert(1)", "ftp://bi.example.test", "bi.example.test"]) {
      expect(problemsOf({ ...valid, APP_URL }).map((p) => p.variable)).toContain("APP_URL");
    }
    expect(loadConfig({ ...valid, APP_URL: "http://localhost:3000" }).APP_URL).toBe(
      "http://localhost:3000",
    );
  });

  it("la dirección de la caché tiene que ser redis, bien formada, y no repite lo escrito", () => {
    const env = { ...valid, CACHE_DRIVER: "redis", PLAINTEXT_NETWORKS: "cache.example.test" };
    const wrong = "must be a redis:// or rediss:// address like";
    for (const REDIS_URL of [
      "cache.example.test:6379",
      "http://cache.example.test:6379",
      "redis://",
      "redis://:clave-inventada-7731@",
      "redis://:clave-inventada-7731@cache.example.test:0",
      "redis://:clave-inventada-7731@cache.example.test:99999",
      "redis://:clave-inventada-7731@cache.example.test:6379/otra",
      "redis://:clave-inventada-7731@cache.example.test:6379/0/1",
      "redis://:clave-inventada-7731@cache.example.test:6379?db=1",
      "redis://:clave-inventada-7731@cache.example.test:6379/0#x",
      "redis://:%E0%A4%A@cache.example.test:6379",
    ]) {
      const problems = problemsOf({ ...env, REDIS_URL });
      expect(problems, REDIS_URL).toHaveLength(1);
      expect(problems[0]?.variable).toBe("REDIS_URL");
      expect(problems[0]?.problem).toContain(wrong);
      // The error names the variable, never the address or the password it carried.
      expect(JSON.stringify(problems)).not.toContain("clave-inventada-7731");
      let message = "";
      try {
        loadConfig({ ...env, REDIS_URL });
      } catch (error) {
        message = error instanceof Error ? error.message : "";
      }
      expect(message).toContain("REDIS_URL");
      expect(message).not.toContain("clave-inventada-7731");
      expect(message).not.toContain("cache.example.test");
    }
    for (const REDIS_URL of [
      "redis://cache.example.test",
      "rediss://cache.example.test:6380",
      "redis://:clave%40inventada@cache.example.test:6379/2",
      "redis://usuario:clave@[::1]:6379",
    ]) {
      expect(() => loadConfig({ ...env, REDIS_URL }), REDIS_URL).not.toThrow();
    }
  });

  it("no permite usar el mismo secreto para las sesiones y para las tareas", () => {
    expect(problemsOf({ ...valid, TICK_SECRET: valid.AUTH_SECRET })).toEqual([
      { variable: "TICK_SECRET", problem: "must be different from AUTH_SECRET" },
    ]);
  });

  it("sin configurar, no se confía en ninguna cabecera para la dirección de quien pide", () => {
    const config = loadConfig(valid);
    expect(config.CLIENT_IP_HEADER).toBeUndefined();
    expect(config.TRUSTED_PROXIES).toEqual([]);
  });

  it("lee la cabecera de la dirección y la lista de intermediarios de confianza", () => {
    const config = loadConfig({
      ...valid,
      CLIENT_IP_HEADER: " X-Forwarded-For ",
      TRUSTED_PROXIES: "10.0.0.0/8, 192.0.2.7 ,2001:db8::/32",
    });
    expect(config.CLIENT_IP_HEADER).toBe("x-forwarded-for");
    expect(config.TRUSTED_PROXIES).toEqual(["10.0.0.0/8", "192.0.2.7", "2001:db8::/32"]);
  });

  it("rechaza una cabecera o una lista de intermediarios mal escritas", () => {
    expect(problemsOf({ ...valid, CLIENT_IP_HEADER: "x forwarded" })).toEqual([
      { variable: "CLIENT_IP_HEADER", problem: "must be a header name" },
    ]);
    expect(
      problemsOf({ ...valid, CLIENT_IP_HEADER: "x-real-ip", TRUSTED_PROXIES: "10.0.0.0/40" }),
    ).toEqual([
      {
        variable: "TRUSTED_PROXIES",
        problem: "must be a comma-separated list of IP addresses or ranges like 10.0.0.0/8",
      },
    ]);
  });

  it("la lista de intermediarios exige decir qué cabecera se lee", () => {
    expect(problemsOf({ ...valid, TRUSTED_PROXIES: "10.0.0.0/8" })).toEqual([
      { variable: "CLIENT_IP_HEADER", problem: "is required when TRUSTED_PROXIES is set" },
    ]);
  });

  it("por defecto los conectores llegan a redes privadas y no hay rangos bloqueados de más", () => {
    const config = loadConfig(valid);
    expect(config.CONNECTOR_PRIVATE_NETWORKS).toBe("allow");
    expect(config.CONNECTOR_BLOCKED_NETWORKS).toEqual([]);
  });

  it("lee el ajuste de redes privadas de los conectores y los rangos bloqueados", () => {
    expect(
      loadConfig({ ...valid, CONNECTOR_PRIVATE_NETWORKS: " Deny " }).CONNECTOR_PRIVATE_NETWORKS,
    ).toBe("deny");
    const config = loadConfig({
      ...valid,
      CONNECTOR_PRIVATE_NETWORKS: "10.20.0.0/16, fd12::/16 ,192.168.7.4",
      CONNECTOR_BLOCKED_NETWORKS: "10.20.9.0/24",
    });
    expect(config.CONNECTOR_PRIVATE_NETWORKS).toEqual(["10.20.0.0/16", "fd12::/16", "192.168.7.4"]);
    expect(config.CONNECTOR_BLOCKED_NETWORKS).toEqual(["10.20.9.0/24"]);
  });

  it("lee los límites de las consultas, con sus valores por defecto", () => {
    const config = loadConfig(valid);
    expect([
      config.QUERY_MAX_ROWS,
      config.QUERY_TIMEOUT_SECONDS,
      config.QUERY_MAX_RESULT_MB,
      config.QUERY_MAX_READ_GB,
    ]).toEqual([100_000, 60, 50, 10]);
    const lower = loadConfig({
      ...valid,
      QUERY_MAX_ROWS: "5000",
      QUERY_TIMEOUT_SECONDS: "30",
      QUERY_MAX_RESULT_MB: "8",
      QUERY_MAX_READ_GB: "1",
    });
    expect(lower.QUERY_MAX_ROWS).toBe(5000);
    expect(lower.QUERY_TIMEOUT_SECONDS).toBe(30);
    for (const [variable, value] of [
      ["QUERY_MAX_ROWS", "0"],
      ["QUERY_TIMEOUT_SECONDS", "1.5"],
      ["QUERY_MAX_RESULT_MB", "-1"],
      ["QUERY_MAX_READ_GB", "mucho"],
      ["QUERY_TIMEOUT_SECONDS", "3601"],
    ] as const) {
      expect(problemsOf({ ...valid, [variable]: value }).map((p) => p.variable)).toEqual([
        variable,
      ]);
    }
  });

  it("lee los plazos del pool de la base, con sus valores por defecto (ADR 0088)", () => {
    const config = loadConfig(valid);
    expect([
      config.DATABASE_CONNECT_TIMEOUT_SECONDS,
      config.DATABASE_QUERY_TIMEOUT_SECONDS,
      config.DATABASE_LONG_QUERY_TIMEOUT_SECONDS,
      config.DATABASE_KEEPALIVE_SECONDS,
    ]).toEqual([10, 30, 900, 30]);
    const set = loadConfig({
      ...valid,
      DATABASE_CONNECT_TIMEOUT_SECONDS: "3",
      DATABASE_QUERY_TIMEOUT_SECONDS: "12",
      DATABASE_LONG_QUERY_TIMEOUT_SECONDS: "12",
      DATABASE_KEEPALIVE_SECONDS: "45",
    });
    expect([
      set.DATABASE_CONNECT_TIMEOUT_SECONDS,
      set.DATABASE_QUERY_TIMEOUT_SECONDS,
      set.DATABASE_LONG_QUERY_TIMEOUT_SECONDS,
      set.DATABASE_KEEPALIVE_SECONDS,
    ]).toEqual([3, 12, 12, 45]);
    for (const [variable, value] of [
      ["DATABASE_CONNECT_TIMEOUT_SECONDS", "0"],
      ["DATABASE_CONNECT_TIMEOUT_SECONDS", "601"],
      ["DATABASE_QUERY_TIMEOUT_SECONDS", "1.5"],
      ["DATABASE_QUERY_TIMEOUT_SECONDS", "3601"],
      ["DATABASE_LONG_QUERY_TIMEOUT_SECONDS", "86401"],
      ["DATABASE_KEEPALIVE_SECONDS", "nunca"],
      ["DATABASE_KEEPALIVE_SECONDS", "7201"],
    ] as const) {
      expect(problemsOf({ ...valid, [variable]: value }).map((p) => p.variable)).toEqual([
        variable,
      ]);
    }
  });

  it("lo largo no tiene menos plazo que lo corto, también contra el valor por defecto", () => {
    expect(
      problemsOf({
        ...valid,
        DATABASE_QUERY_TIMEOUT_SECONDS: "60",
        DATABASE_LONG_QUERY_TIMEOUT_SECONDS: "59",
      }),
    ).toEqual([
      {
        variable: "DATABASE_LONG_QUERY_TIMEOUT_SECONDS",
        problem: "must be at least DATABASE_QUERY_TIMEOUT_SECONDS",
      },
    ]);
    // Against the default short (30 s) and default long (900 s).
    expect(
      problemsOf({ ...valid, DATABASE_LONG_QUERY_TIMEOUT_SECONDS: "29" }).map((p) => p.variable),
    ).toEqual(["DATABASE_LONG_QUERY_TIMEOUT_SECONDS"]);
    expect(
      problemsOf({ ...valid, DATABASE_QUERY_TIMEOUT_SECONDS: "901" }).map((p) => p.variable),
    ).toEqual(["DATABASE_LONG_QUERY_TIMEOUT_SECONDS"]);
  });

  it("lee los topes de los archivos que se suben, con sus valores por defecto", () => {
    const config = loadConfig(valid);
    expect([config.UPLOAD_MAX_MB, config.MATERIALIZATION_MAX_ROWS]).toEqual([200, 5_000_000]);
    const own = loadConfig({ ...valid, UPLOAD_MAX_MB: "20", MATERIALIZATION_MAX_ROWS: "1000" });
    expect([own.UPLOAD_MAX_MB, own.MATERIALIZATION_MAX_ROWS]).toEqual([20, 1000]);
    for (const [variable, value] of [
      ["UPLOAD_MAX_MB", "0"],
      ["UPLOAD_MAX_MB", "mucho"],
      ["MATERIALIZATION_MAX_ROWS", "-5"],
    ] as const) {
      expect(problemsOf({ ...valid, [variable]: value }).map((p) => p.variable)).toEqual([
        variable,
      ]);
    }
  });

  it("lee los topes de los datasets guardados, con sus valores por defecto", () => {
    const read = (own: Record<string, string>) => {
      const config = loadConfig({ ...valid, ...own });
      return [
        config.SAVED_DATASET_MAX_ROWS,
        config.SAVED_DATASET_MAX_MB,
        config.SAVED_DATASETS_WORKSPACE_MAX_MB,
      ];
    };
    expect(read({})).toEqual([5_000_000, 2048, 10_240]);
    expect(
      read({
        SAVED_DATASET_MAX_ROWS: "1000",
        SAVED_DATASET_MAX_MB: "20",
        SAVED_DATASETS_WORKSPACE_MAX_MB: "50",
      }),
    ).toEqual([1000, 20, 50]);
    for (const variable of [
      "SAVED_DATASET_MAX_ROWS",
      "SAVED_DATASET_MAX_MB",
      "SAVED_DATASETS_WORKSPACE_MAX_MB",
    ]) {
      expect(problemsOf({ ...valid, [variable]: "0" }).map((p) => p.variable)).toEqual([variable]);
    }
  });

  it("la retención del historial de ejecuciones es de 90 días y se puede cambiar", () => {
    expect(loadConfig(valid).QUERY_RUN_RETENTION_DAYS).toBe(90);
    expect(loadConfig({ ...valid, QUERY_RUN_RETENTION_DAYS: "30" }).QUERY_RUN_RETENTION_DAYS).toBe(
      30,
    );
    for (const value of ["0", "-5", "1.5", "3651", "mucho"]) {
      expect(
        problemsOf({ ...valid, QUERY_RUN_RETENTION_DAYS: value }).map((p) => p.variable),
      ).toEqual(["QUERY_RUN_RETENTION_DAYS"]);
    }
  });

  it("las sesiones viven a lo más 720 horas y una cuenta tiene hasta 10; las dos se pueden cambiar", () => {
    const config = loadConfig(valid);
    expect([config.SESSION_MAX_AGE_HOURS, config.SESSION_MAX_PER_ACCOUNT]).toEqual([720, 10]);
    const set = loadConfig({ ...valid, SESSION_MAX_AGE_HOURS: "48", SESSION_MAX_PER_ACCOUNT: "3" });
    expect([set.SESSION_MAX_AGE_HOURS, set.SESSION_MAX_PER_ACCOUNT]).toEqual([48, 3]);
    for (const value of ["0", "-1", "1.5", "8761", "siempre"]) {
      expect(problemsOf({ ...valid, SESSION_MAX_AGE_HOURS: value }).map((p) => p.variable)).toEqual(
        ["SESSION_MAX_AGE_HOURS"],
      );
    }
    for (const value of ["0", "-1", "2.5", "1001", "muchas"]) {
      expect(
        problemsOf({ ...valid, SESSION_MAX_PER_ACCOUNT: value }).map((p) => p.variable),
      ).toEqual(["SESSION_MAX_PER_ACCOUNT"]);
    }
  });

  it("lee los ajustes de la caché de resultados, sin caché por defecto", () => {
    const config = loadConfig(valid);
    expect([
      config.QUERY_CACHE_DEFAULT_SECONDS,
      config.QUERY_CACHE_MAX_AGE_HOURS,
      config.QUERY_CACHE_INLINE_MAX_KB,
    ]).toEqual([0, 720, 256]);
    const set = loadConfig({
      ...valid,
      QUERY_CACHE_DEFAULT_SECONDS: "900",
      QUERY_CACHE_MAX_AGE_HOURS: "48",
      QUERY_CACHE_INLINE_MAX_KB: "64",
    });
    expect(set.QUERY_CACHE_DEFAULT_SECONDS).toBe(900);
    expect(set.QUERY_CACHE_MAX_AGE_HOURS).toBe(48);
    expect(set.QUERY_CACHE_INLINE_MAX_KB).toBe(64);
    for (const [variable, value] of [
      ["QUERY_CACHE_DEFAULT_SECONDS", "-1"],
      ["QUERY_CACHE_MAX_AGE_HOURS", "0"],
      ["QUERY_CACHE_INLINE_MAX_KB", "1.5"],
    ] as const) {
      expect(problemsOf({ ...valid, [variable]: value }).map((p) => p.variable)).toEqual([
        variable,
      ]);
    }
  });

  it("lee qué recibe un agente de una conexión que no eligió, y nombra un valor desconocido", () => {
    expect(loadConfig(valid).AGENT_DATA_OUTPUT_DEFAULT).toBe("rows");
    expect(loadConfig({ ...valid, AGENT_DATA_OUTPUT_DEFAULT: "" }).AGENT_DATA_OUTPUT_DEFAULT).toBe(
      "rows",
    );
    for (const level of AGENT_OUTPUT_LEVELS) {
      const set = loadConfig({ ...valid, AGENT_DATA_OUTPUT_DEFAULT: level });
      expect(set.AGENT_DATA_OUTPUT_DEFAULT).toBe(level);
    }
    expect(
      problemsOf({ ...valid, AGENT_DATA_OUTPUT_DEFAULT: "todo" }).map((p) => p.variable),
    ).toEqual(["AGENT_DATA_OUTPUT_DEFAULT"]);
  });

  it("rechaza un ajuste de redes de conectores mal escrito", () => {
    const rule =
      "must be allow, deny, or a comma-separated list of IP addresses or ranges like 10.0.0.0/8";
    for (const value of ["permitir", "10.0.0.0/33", ",", "10.0.0.0/8, deny"]) {
      expect(problemsOf({ ...valid, CONNECTOR_PRIVATE_NETWORKS: value }), value).toEqual([
        { variable: "CONNECTOR_PRIVATE_NETWORKS", problem: rule },
      ]);
    }
    expect(problemsOf({ ...valid, CONNECTOR_BLOCKED_NETWORKS: "redes.ejemplo.test" })).toEqual([
      {
        variable: "CONNECTOR_BLOCKED_NETWORKS",
        problem: "must be a comma-separated list of IP addresses or ranges like 10.0.0.0/8",
      },
    ]);
  });

  it("la llave maestra tiene que ser un identificador y una llave de 32 bytes", () => {
    expect(problemsOf({ ...valid, MASTER_KEY: "k1:demasiado-corta" })).toEqual([
      {
        variable: "MASTER_KEY",
        problem: expect.stringMatching(/key "k1" must be exactly 32 bytes/),
      },
    ]);
    expect(problemsOf({ ...valid, MASTER_KEY: valid.MASTER_KEY.slice(3) })).toEqual([
      { variable: "MASTER_KEY", problem: expect.stringMatching(/<id>:<base64 key>/) },
    ]);
  });

  it("acepta llaves que solo abren y nombra la variable de la que tiene un problema", () => {
    const other = "k0:ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=";
    const config = loadConfig({ ...valid, MASTER_KEY_READ_ONLY: other });
    expect(config.MASTER_KEY_READ_ONLY).toBe(other);
    expect(loadConfig(valid).MASTER_KEY_READ_ONLY).toBeUndefined();
    expect(problemsOf({ ...valid, MASTER_KEY_READ_ONLY: other.replace("k0", "k1") })).toEqual([
      { variable: "MASTER_KEY_READ_ONLY", problem: 'repeats the key id "k1"' },
    ]);
  });

  it("la llave maestra no puede ser el secreto de las sesiones ni el de las tareas", () => {
    const material = valid.MASTER_KEY.slice(3);
    expect(problemsOf({ ...valid, AUTH_SECRET: material })).toEqual([
      { variable: "MASTER_KEY", problem: "must be different from AUTH_SECRET" },
    ]);
    expect(problemsOf({ ...valid, TICK_SECRET: material })).toEqual([
      { variable: "MASTER_KEY", problem: "must be different from TICK_SECRET" },
    ]);
  });

  it("ni la misma llave escrita de otra forma: sin relleno o en base64 para direcciones", () => {
    // A key with the two characters that change between the two ways of writing base64.
    const plain = "+/+/AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxw=";
    const urlSafe = plain.replace(/\+/g, "-").replace(/\//g, "_");
    const same = [
      [plain, plain.replace(/=+$/, "")],
      [plain.replace(/=+$/, ""), plain],
      [plain, urlSafe],
      [urlSafe.replace(/=+$/, ""), plain],
    ];
    for (const [written, other] of same) {
      expect(problemsOf({ ...valid, MASTER_KEY: `k1:${written}`, AUTH_SECRET: other })).toEqual([
        { variable: "MASTER_KEY", problem: "must be different from AUTH_SECRET" },
      ]);
    }
  });

  it("un problema con la llave maestra no repite la llave", () => {
    const material = "c2VjcmV0by1xdWUtbm8tZGViZS1zYWxpci1udW5jYQ==";
    for (const MASTER_KEY of [`k1:${material}`, `K1:${material}`, material]) {
      try {
        loadConfig({ ...valid, MASTER_KEY, MASTER_KEY_READ_ONLY: `k2:${material}` });
      } catch (error) {
        const written = JSON.stringify([(error as AppError).message, (error as AppError).details]);
        expect(written).toContain("MASTER_KEY");
        expect(written).not.toContain(material);
        continue;
      }
      throw new Error("expected loadConfig to throw");
    }
  });

  it("sin proveedor de identidad configurado, la entrada con proveedor queda apagada", () => {
    const config = loadConfig(valid);
    expect(config.OIDC_ISSUER).toBeUndefined();
    expect(config.OIDC_CLIENT_ID).toBeUndefined();
    expect(config.OIDC_SCOPES).toBe("openid email profile");
  });

  it("lee el proveedor de identidad completo", () => {
    const config = loadConfig({
      ...valid,
      OIDC_ISSUER: "https://id.example.test/realms/demo",
      OIDC_CLIENT_ID: "mixto",
      OIDC_CLIENT_SECRET: "secreto-inventado",
      OIDC_NAME: "  Identidad Ejemplo  ",
      OIDC_SCOPES: "  openid   email  ",
    });
    expect(config.OIDC_ISSUER).toBe("https://id.example.test/realms/demo");
    expect(config.OIDC_NAME).toBe("Identidad Ejemplo");
    expect(config.OIDC_SCOPES).toBe("openid email");
  });

  it("el proveedor de identidad se configura entero o no se configura", () => {
    expect(problemsOf({ ...valid, OIDC_ISSUER: "https://id.example.test" })).toEqual([
      { variable: "OIDC_CLIENT_ID", problem: "is required when any OIDC_ variable is set" },
      { variable: "OIDC_CLIENT_SECRET", problem: "is required when any OIDC_ variable is set" },
    ]);
    expect(
      problemsOf({ ...valid, OIDC_NAME: "Identidad Ejemplo" })
        .map((p) => p.variable)
        .sort(),
    ).toEqual(["OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_ISSUER"]);
  });

  it("la dirección del proveedor tiene que ser https, salvo en la propia máquina", () => {
    const oidc = { ...valid, OIDC_CLIENT_ID: "mixto", OIDC_CLIENT_SECRET: "secreto-inventado" };
    for (const OIDC_ISSUER of [
      "http://id.example.test",
      "id.example.test",
      "https://id.example.test/?tenant=a",
      "https://id.example.test/#x",
      "https://user:clave@id.example.test",
      "ftp://id.example.test",
    ]) {
      expect(problemsOf({ ...oidc, OIDC_ISSUER }).map((p) => p.variable)).toEqual(["OIDC_ISSUER"]);
    }
    for (const OIDC_ISSUER of ["http://localhost:8080/realms/demo", "http://127.0.0.1:9000"]) {
      expect(loadConfig({ ...oidc, OIDC_ISSUER }).OIDC_ISSUER).toBe(OIDC_ISSUER);
    }
  });

  it("los permisos que se piden al proveedor tienen que incluir openid", () => {
    const oidc = {
      ...valid,
      OIDC_ISSUER: "https://id.example.test",
      OIDC_CLIENT_ID: "mixto",
      OIDC_CLIENT_SECRET: "secreto-inventado",
    };
    expect(problemsOf({ ...oidc, OIDC_SCOPES: "email profile" })).toEqual([
      { variable: "OIDC_SCOPES", problem: "must include openid" },
    ]);
    expect(problemsOf({ ...oidc, OIDC_SCOPES: 'openid "email"' })).toEqual([
      { variable: "OIDC_SCOPES", problem: "must be a space-separated list of scopes" },
    ]);
  });

  it("sin servidor de correo configurado, la app no manda correo", () => {
    const config = loadConfig(valid);
    expect(config.SMTP_HOST).toBeUndefined();
    expect(config.MAIL_FROM).toBeUndefined();
    expect(config.SMTP_PORT).toBe(587);
    expect(config.SMTP_SECURITY).toBe("starttls");
  });

  it("lee el servidor de correo completo", () => {
    const config = loadConfig({
      ...valid,
      SMTP_HOST: " correo.example.test ",
      SMTP_PORT: "465",
      SMTP_SECURITY: "tls",
      SMTP_USER: "avisos",
      SMTP_PASSWORD: "clave-inventada",
      MAIL_FROM: " avisos@example.test ",
    });
    expect(config.SMTP_HOST).toBe("correo.example.test");
    expect(config.SMTP_PORT).toBe(465);
    expect(config.SMTP_SECURITY).toBe("tls");
    expect(config.MAIL_FROM).toBe("avisos@example.test");
  });

  it("el correo se configura entero: servidor y remitente van juntos", () => {
    const why = "is required when any SMTP_ variable or MAIL_FROM is set";
    expect(problemsOf({ ...valid, SMTP_HOST: "correo.example.test" })).toEqual([
      { variable: "MAIL_FROM", problem: why },
    ]);
    expect(problemsOf({ ...valid, MAIL_FROM: "avisos@example.test" })).toEqual([
      { variable: "SMTP_HOST", problem: why },
    ]);
    expect(
      problemsOf({ ...valid, SMTP_PORT: "25" })
        .map((p) => p.variable)
        .sort(),
    ).toEqual(["MAIL_FROM", "SMTP_HOST"]);
  });

  it("el usuario y la contraseña del correo van juntos y nunca sin cifrado", () => {
    const mail = { ...valid, SMTP_HOST: "correo.example.test", MAIL_FROM: "avisos@example.test" };
    expect(problemsOf({ ...mail, SMTP_USER: "avisos" })).toEqual([
      { variable: "SMTP_PASSWORD", problem: "is required when SMTP_USER is set" },
    ]);
    expect(problemsOf({ ...mail, SMTP_PASSWORD: "clave-inventada" })).toEqual([
      { variable: "SMTP_USER", problem: "is required when SMTP_PASSWORD is set" },
    ]);
    expect(
      problemsOf({
        ...mail,
        SMTP_SECURITY: "none",
        SMTP_USER: "avisos",
        SMTP_PASSWORD: "clave-inventada",
      }),
    ).toEqual([{ variable: "SMTP_SECURITY", problem: "cannot be none when SMTP_USER is set" }]);
    expect(loadConfig({ ...mail, SMTP_SECURITY: "none" }).SMTP_SECURITY).toBe("none");
  });

  it("rechaza un servidor, un puerto o un remitente de correo mal escritos", () => {
    const mail = { ...valid, SMTP_HOST: "correo.example.test", MAIL_FROM: "avisos@example.test" };
    for (const SMTP_HOST of ["smtp://correo.example.test", "correo.example.test:25", "a b", "-x"]) {
      expect(problemsOf({ ...mail, SMTP_HOST }).map((p) => p.variable)).toEqual(["SMTP_HOST"]);
    }
    for (const SMTP_HOST of ["localhost", "10.1.2.3", "::1", "correo-1.example.test"]) {
      expect(loadConfig({ ...mail, SMTP_HOST }).SMTP_HOST).toBe(SMTP_HOST);
    }
    expect(problemsOf({ ...mail, SMTP_PORT: "70000" }).map((p) => p.variable)).toEqual([
      "SMTP_PORT",
    ]);
    expect(problemsOf({ ...mail, SMTP_SECURITY: "ssl" }).map((p) => p.variable)).toEqual([
      "SMTP_SECURITY",
    ]);
    for (const MAIL_FROM of ["avisos", "Avisos <avisos@example.test>", "a@b@c"]) {
      expect(problemsOf({ ...mail, MAIL_FROM }).map((p) => p.variable)).toEqual(["MAIL_FROM"]);
    }
  });

  it("el error no repite el valor de ninguna variable", () => {
    const secret = "valor-que-no-debe-salir";
    try {
      loadConfig({ ...valid, AUTH_SECRET: secret, DATABASE_URL: `mysql://u:${secret}@h/db` });
    } catch (error) {
      expect(
        JSON.stringify([(error as AppError).message, (error as AppError).details]),
      ).not.toContain(secret);
      return;
    }
    throw new Error("expected loadConfig to throw");
  });
});
