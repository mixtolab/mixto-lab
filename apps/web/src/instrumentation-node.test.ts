import { MigrationCheckError, MigrationJournalError } from "@mixto/db";
import { afterEach, describe, expect, it, vi } from "vitest";

const valid = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/tmp/files",
};

async function boot(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries({ ...valid, ...env })) vi.stubEnv(k, v);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await import("./instrumentation-node");
  return { exit, stderr: stderr.mock.calls.join(""), stdout: stdout.mock.calls.join("") };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("arranque", () => {
  it("arranca con la configuración completa", async () => {
    const { exit, stdout } = await boot({});
    expect(exit).not.toHaveBeenCalled();
    expect(stdout).toContain('"msg":"app.start"');
  });

  it("se niega a arrancar si falta una variable y nombra cuál", async () => {
    const { exit, stderr } = await boot({ TICK_SECRET: "" });
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toContain("TICK_SECRET is missing");
  });

  it("se niega a arrancar si el ajuste de redes de los conectores está mal escrito", async () => {
    const { exit, stderr } = await boot({ CONNECTOR_PRIVATE_NETWORKS: "10.0.0.0/8, permitir" });
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toContain("CONNECTOR_PRIVATE_NETWORKS must be allow, deny");
  });
});

describe("arranque en modo serverless: compara la base con las migraciones (ADR 0065)", () => {
  const serverless = {
    RUN_MODE: "serverless",
    CACHE_DRIVER: "postgres",
    FILES_DRIVER: "s3",
    S3_ENDPOINT: "https://s3.example.test",
    S3_REGION: "us-east-1",
    S3_BUCKET: "inventado",
    S3_ACCESS_KEY_ID: "llave-inventada",
    S3_SECRET_ACCESS_KEY: "clave-s3-inventada-7731",
    // Without the address header, serverless does not start (ADR 0133). A made-up name.
    CLIENT_IP_HEADER: "x-direccion-inventada",
  };

  /** The check is replaced by whatever one wants it to do: here what the start does is tested. */
  async function bootWith(env: Record<string, string>, check: () => Promise<void>) {
    vi.doMock("./server/startup-migrations", () => ({ checkStartupMigrations: check }));
    try {
      return await boot(env);
    } finally {
      vi.doUnmock("./server/startup-migrations");
    }
  }

  it("con la base al día arranca", async () => {
    const check = vi.fn(async () => {});
    const { exit } = await bootWith(serverless, check);
    expect(check).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
  });

  it("si la base no calza, se niega a arrancar y escribe el mismo error de migrate", async () => {
    const { exit, stderr } = await bootWith(serverless, async () => {
      throw new MigrationJournalError([
        { kind: "unknown", createdAt: "9999", foundHash: "a".repeat(64) },
      ]);
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toContain("do not match the migration files of this version");
    expect(stderr).not.toContain(valid.DATABASE_URL);
  });

  it("si no pudo comprobar, se niega a arrancar", async () => {
    const { exit, stderr } = await bootWith(serverless, async () => {
      throw new MigrationCheckError("database", "ECONNREFUSED");
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toContain("(ECONNREFUSED)");
  });

  it.each(["ECONNREFUSED", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", undefined])(
    "logs that it could not compare, not that the database does not match (%s)",
    async (code) => {
      const { stdout } = await bootWith(serverless, async () => {
        throw new MigrationCheckError("database", code);
      });
      expect(stdout).toContain('"msg":"app.migrations_check_failed"');
      expect(stdout).not.toContain("app.migrations_mismatch");
      expect(stdout.includes(`"errorCode":"${code}"`)).toBe(code !== undefined);
    },
  );

  it("un error de otra clase no se escribe tal cual: puede traer la dirección de la base", async () => {
    const { exit, stderr, stdout } = await bootWith(serverless, async () => {
      throw new Error(`connect ECONNREFUSED ${valid.DATABASE_URL} clave-s3-inventada-7731`);
    });
    expect(exit).toHaveBeenCalledWith(1);
    for (const secret of ["localhost:5432", "app:app", "ECONNREFUSED", "clave-s3-inventada-7731"]) {
      expect(stderr + stdout).not.toContain(secret);
    }
    expect(stdout).toContain('"msg":"app.migrations_check_failed"');
  });

  it("de un error de otra clase quedan su clase y su código, para poder diagnosticarlo", async () => {
    const { exit, stderr, stdout } = await bootWith(serverless, async () => {
      throw Object.assign(new TypeError(`Invalid URL ${valid.DATABASE_URL}`), {
        code: "ERR_INVALID_URL",
      });
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(stdout).toContain('"msg":"app.migrations_check_failed"');
    expect(stdout).toContain('"errorClass":"TypeError"');
    expect(stdout).toContain('"errorCode":"ERR_INVALID_URL"');
    for (const secret of ["localhost:5432", "app:app", "Invalid URL"]) {
      expect(stderr + stdout).not.toContain(secret);
    }
  });

  it("ni la clase ni el código salen si traen otra cosa que un nombre corto", async () => {
    // An error built to leak: its name, its code and even the name of its class carry the database
    // address or a password.
    const hostile = { [`clave ${valid.DATABASE_URL}`]: class extends Error {} };
    const Hostile = Object.values(hostile)[0] as new (message: string) => Error;
    // The class really carries that name: if not, its case would pass without testing anything.
    expect(Hostile.name).toContain(valid.DATABASE_URL);
    const cases: unknown[] = [
      Object.assign(new Error("nada"), {
        name: valid.DATABASE_URL,
        code: valid.DATABASE_URL,
      }),
      Object.assign(new Error("nada"), { name: "clave-s3-inventada-7731", code: "app:app" }),
      Object.assign(new Error("nada"), { code: "clave_en_minusculas_7731" }),
      Object.assign(new Error("nada"), { code: { toString: () => "app:app" } }),
      new Hostile("nada"),
      `texto suelto ${valid.DATABASE_URL}`,
      { code: `X${"A".repeat(60)}` },
      null,
    ];
    for (const thrown of cases) {
      const { exit, stderr, stdout } = await bootWith(serverless, async () => {
        throw thrown;
      });
      expect(exit).toHaveBeenCalledWith(1);
      expect(stdout).toContain('"msg":"app.migrations_check_failed"');
      expect(stdout).not.toContain("errorCode");
      for (const secret of [
        "localhost",
        "5432",
        "app:app",
        "clave",
        "7731",
        "texto suelto",
        "AAAAAAAAAA",
      ]) {
        expect(stderr + stdout).not.toContain(secret);
      }
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("en modo servidor no compara: ahí `migrate` ya corrió antes (compose.yaml)", async () => {
    const check = vi.fn(async () => {});
    const { exit } = await bootWith({}, check);
    expect(check).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("arranque con la caché en Redis (tarea 29, ADR 0097)", () => {
  const redis = {
    CACHE_DRIVER: "redis",
    REDIS_URL: "redis://:clave-redis-inventada-7731@cache.example.test:6379/0",
    PLAINTEXT_NETWORKS: "cache.example.test",
  };
  const serverless = {
    ...redis,
    RUN_MODE: "serverless",
    FILES_DRIVER: "s3",
    S3_ENDPOINT: "https://s3.example.test",
    S3_REGION: "us-east-1",
    S3_BUCKET: "inventado",
    S3_ACCESS_KEY_ID: "llave-inventada",
    S3_SECRET_ACCESS_KEY: "clave-s3-inventada-7731",
    // Without the address header, serverless does not start (ADR 0133). A made-up name.
    CLIENT_IP_HEADER: "x-direccion-inventada",
  };

  it("en modo servidor arranca, lo dice, y no escribe la clave de Redis", async () => {
    const { exit, stdout, stderr } = await boot(redis);
    expect(exit).not.toHaveBeenCalled();
    expect(stdout).toContain('"msg":"app.start"');
    expect(stdout).toContain('"cacheDriver":"redis"');
    expect(stdout + stderr).not.toContain("clave-redis-inventada-7731");
  });

  it("en modo serverless arranca igual, después de comparar la base con sus migraciones", async () => {
    const check = vi.fn(async () => {});
    vi.doMock("./server/startup-migrations", () => ({ checkStartupMigrations: check }));
    try {
      const { exit, stdout, stderr } = await boot(serverless);
      expect(check).toHaveBeenCalledOnce();
      expect(exit).not.toHaveBeenCalled();
      expect(stdout).toContain('"cacheDriver":"redis"');
      expect(stdout + stderr).not.toContain("clave-redis-inventada-7731");
    } finally {
      vi.doUnmock("./server/startup-migrations");
    }
  });

  it("no abre ninguna conexión al arrancar: un Redis que no está no impide arrancar", async () => {
    // The server of `REDIS_URL` does not exist; starting does not look at it.
    const { exit } = await boot(redis);
    expect(exit).not.toHaveBeenCalled();
  });

  it("con redis:// hacia una máquina sin declarar se niega a arrancar, en los dos modos, y no repite la clave", async () => {
    for (const env of [redis, serverless]) {
      const { exit, stderr, stdout } = await boot({ ...env, PLAINTEXT_NETWORKS: "" });
      expect(exit).toHaveBeenCalledWith(1);
      expect(stderr).toContain("REDIS_URL");
      expect(stderr).toContain("PLAINTEXT_NETWORKS");
      expect(stderr + stdout).not.toContain("clave-redis-inventada-7731");
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("sin dirección, o con una mal escrita, se niega a arrancar, nombra la variable y no repite la clave", async () => {
    for (const REDIS_URL of [
      "",
      "cache.example.test:6379",
      "redis://:clave-redis-inventada-7731@cache.example.test:99999",
    ]) {
      const { exit, stderr, stdout } = await boot({ ...redis, REDIS_URL });
      expect(exit).toHaveBeenCalledWith(1);
      expect(stderr).toContain("REDIS_URL");
      expect(stderr + stdout).not.toContain("clave-redis-inventada-7731");
      expect(stderr + stdout).not.toContain("cache.example.test");
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });
});

describe("arranque en modo serverless: la conexión a la base y al almacén va cifrada (ADR 0120)", () => {
  const serverless = {
    RUN_MODE: "serverless",
    CACHE_DRIVER: "postgres",
    FILES_DRIVER: "s3",
    S3_ENDPOINT: "https://s3.example.test",
    S3_REGION: "us-east-1",
    S3_BUCKET: "inventado",
    S3_ACCESS_KEY_ID: "llave-inventada",
    S3_SECRET_ACCESS_KEY: "clave-s3-inventada-7731",
    // Without the address header, serverless does not start (ADR 0133). A made-up name.
    CLIENT_IP_HEADER: "x-direccion-inventada",
  };
  const remote = (query = "") =>
    `postgres://app:clave-db-inventada-5521@db.example.test:5432/app${query}`;

  /**
   * It starts with the migration comparison replaced: here only what it demands before is tested.
   */
  async function bootChecked(env: Record<string, string>) {
    const check = vi.fn(async () => {});
    vi.doMock("./server/startup-migrations", () => ({ checkStartupMigrations: check }));
    try {
      return { ...(await boot(env)), check };
    } finally {
      vi.doUnmock("./server/startup-migrations");
    }
  }

  it.each(["", "?sslmode=disable", "?sslmode=no-verify"])(
    "con la base de afuera sin TLS (%s) no arranca, lo dice y no escribe la clave ni la dirección",
    async (query) => {
      const { exit, stderr, stdout, check } = await bootChecked({
        ...serverless,
        DATABASE_URL: remote(query),
      });
      expect(exit).toHaveBeenCalledWith(1);
      expect(stderr).toContain("DATABASE_URL");
      expect(stderr).toContain("db.example.test");
      expect(stderr).toContain("PLAINTEXT_NETWORKS");
      expect(stdout + stderr).not.toContain("clave-db-inventada-5521");
      expect(stdout + stderr).not.toContain("postgres://");
      // It does not even get to open a connection to compare the migrations.
      expect(check).not.toHaveBeenCalled();
    },
  );

  it("con la base de afuera cifrada y verificada arranca", async () => {
    const { exit, check } = await bootChecked({
      ...serverless,
      DATABASE_URL: remote("?sslmode=verify-full"),
    });
    expect(exit).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledOnce();
  });

  it("con la base en la propia máquina o declarada arranca sin TLS", async () => {
    const local = await bootChecked({ ...serverless });
    expect(local.exit).not.toHaveBeenCalled();
    const declared = await bootChecked({
      ...serverless,
      DATABASE_URL: remote(),
      PLAINTEXT_NETWORKS: "db.example.test",
    });
    expect(declared.exit).not.toHaveBeenCalled();
    expect(declared.check).toHaveBeenCalledOnce();
  });

  it("con el almacén por http:// hacia otra máquina no arranca", async () => {
    const refused = await bootChecked({
      ...serverless,
      S3_ENDPOINT: "http://s3.example.test:9000",
    });
    expect(refused.exit).toHaveBeenCalledWith(1);
    expect(refused.stderr).toContain("S3_ENDPOINT uses http:// to s3.example.test");
    expect(refused.check).not.toHaveBeenCalled();
  });

  it("con el almacén por http:// hacia un servidor declarado arranca", async () => {
    const declared = await bootChecked({
      ...serverless,
      S3_ENDPOINT: "http://s3.example.test:9000",
      PLAINTEXT_NETWORKS: "s3.example.test",
    });
    expect(declared.exit).not.toHaveBeenCalled();
    expect(declared.check).toHaveBeenCalledOnce();
  });

  it("en modo servidor la base de otra máquina también pide TLS", async () => {
    const { exit, stderr } = await boot({ DATABASE_URL: remote() });
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toContain("DATABASE_URL has no TLS to");
  });

  it("en modo servidor arranca con la base declarada, como la del compose", async () => {
    const host = new URL(remote()).hostname;
    const { exit } = await boot({ DATABASE_URL: remote(), PLAINTEXT_NETWORKS: host });
    expect(exit).not.toHaveBeenCalled();
  });

  it("con NODE_TLS_REJECT_UNAUTHORIZED=0 no arranca en ningún modo, y dice cómo arreglarlo", async () => {
    const { exit, stderr } = await boot({ NODE_TLS_REJECT_UNAUTHORIZED: "0" });
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toContain("NODE_TLS_REJECT_UNAUTHORIZED is 0");
    expect(stderr).toContain("NODE_EXTRA_CA_CERTS");
  });
});
