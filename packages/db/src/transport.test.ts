/**
 * The encryption of the database connection in serverless mode (ADR 0120).
 *
 * The rule looks at what the driver (`pg`) is going to do, not at the words of the address. The
 * table of forms below is the one that goes red the day `pg` changes what one means: for example,
 * if `require` moved to libpq's semantics (encrypt without verifying), `require` would stop being
 * among the verified forms and the installation using it would be rejected. That is why the guides
 * ask for `verify-full`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@mixto/core";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, createDatabase, poolConfig } from "./client";
import {
  assertDatabaseTransport,
  type DatabaseTransport,
  databaseTransportProblems,
  readDatabaseCommandConfig,
  readDatabaseTransport,
} from "./transport";

const REMOTE = "db.ejemplo.test";
const url = (query = "", host = REMOTE) =>
  `postgres://app:clave-inventada-5521@${host}:5432/mixto${query}`;

beforeEach(() => {
  // What the driver reads from the environment: let the machine running the test not decide it.
  for (const name of ["PGSSLMODE", "PGHOST", "PGSSLNEGOTIATION"]) vi.stubEnv(name, "");
});
afterEach(() => vi.unstubAllEnvs());

describe("lo que el conductor hace con cada forma de pedir (o no pedir) TLS", () => {
  const forms: readonly [string, string, DatabaseTransport][] = [
    ["sin nada", "", "none"],
    ["sslmode=disable", "?sslmode=disable", "none"],
    ["ssl=0", "?ssl=0", "none"],
    ["sslmode=prefer", "?sslmode=prefer", "verified"],
    ["sslmode=require", "?sslmode=require", "verified"],
    ["sslmode=verify-ca", "?sslmode=verify-ca", "verified"],
    ["sslmode=verify-full", "?sslmode=verify-full", "verified"],
    ["ssl=true", "?ssl=true", "verified"],
    ["ssl=1", "?ssl=1", "verified"],
    ["sslmode=no-verify", "?sslmode=no-verify", "unverified"],
    // With libpq's semantics, `require` and `prefer` encrypt without checking who answers.
    ["uselibpqcompat y require", "?uselibpqcompat=true&sslmode=require", "unverified"],
    ["uselibpqcompat y prefer", "?uselibpqcompat=true&sslmode=prefer", "unverified"],
    ["uselibpqcompat y verify-full", "?uselibpqcompat=true&sslmode=verify-full", "verified"],
    ["uselibpqcompat y disable", "?uselibpqcompat=true&sslmode=disable", "none"],
  ];

  it.each(forms)("%s", (_name, query, expected) => {
    expect(readDatabaseTransport(url(query))?.transport).toBe(expected);
  });

  it("PGSSLMODE cuenta cuando la dirección no dice nada, y la dirección manda sobre él", () => {
    const byEnv: readonly [string, DatabaseTransport][] = [
      ["disable", "none"],
      ["require", "verified"],
      ["verify-full", "verified"],
      ["no-verify", "unverified"],
    ];
    for (const [mode, expected] of byEnv) {
      vi.stubEnv("PGSSLMODE", mode);
      expect(readDatabaseTransport(url())?.transport, `PGSSLMODE=${mode}`).toBe(expected);
    }
    vi.stubEnv("PGSSLMODE", "require");
    expect(readDatabaseTransport(url("?sslmode=disable"))?.transport).toBe("none");
    expect(readDatabaseTransport(url("?sslmode=no-verify"))?.transport).toBe("unverified");
  });

  it("uselibpqcompat with verify-ca does not check the server name: it is not verified", () => {
    const folder = mkdtempSync(join(tmpdir(), "mixto-ca-"));
    const ca = join(folder, "ca.pem");
    // The driver only reads the file when it builds the client; it does not parse it without connecting.
    writeFileSync(ca, "autoridad inventada");
    try {
      const query = `?uselibpqcompat=true&sslmode=verify-ca&sslrootcert=${encodeURIComponent(ca)}`;
      expect(readDatabaseTransport(url(query))?.transport).toBe("unverified");
      expect(
        databaseTransportProblems({ DATABASE_URL: url(query), PLAINTEXT_NETWORKS: [] }),
      ).not.toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("una forma que el conductor no puede leer no se da por buena", () => {
    // Without an authority of its own, libpq does not allow `verify-ca`; and a certificate that is
    // not there is not read.
    expect(readDatabaseTransport(url("?uselibpqcompat=true&sslmode=verify-ca"))).toBeUndefined();
    expect(
      readDatabaseTransport(url("?sslmode=verify-full&sslrootcert=/no/existe/ca.pem")),
    ).toBeUndefined();
  });
});

describe("a quién conecta el conductor", () => {
  it("el de la dirección, y `?host=` y `PGHOST` cuando la dirección no lo trae", () => {
    expect(readDatabaseTransport(url())?.host).toBe(REMOTE);
    // A `host` parameter overrides that of the address: what counts is where the connection will
    // go.
    expect(readDatabaseTransport(url("?host=otro.ejemplo.test", "localhost"))?.host).toBe(
      "otro.ejemplo.test",
    );
    vi.stubEnv("PGHOST", "desde-el-entorno.ejemplo.test");
    expect(readDatabaseTransport("postgres://app:clave@/mixto")?.host).toBe(
      "desde-el-entorno.ejemplo.test",
    );
  });

  it("sin servidor en ninguna parte, el conductor usa la propia máquina", () => {
    expect(readDatabaseTransport("postgres://app:clave@/mixto")?.host).toBe("localhost");
  });
});

describe("databaseTransportProblems", () => {
  const problems = (database: string, declared: string[] = []) =>
    databaseTransportProblems({ DATABASE_URL: database, PLAINTEXT_NETWORKS: declared });

  it("cifrada y verificada, pasa hacia cualquier servidor", () => {
    for (const query of ["?sslmode=verify-full", "?sslmode=require", "?ssl=true"]) {
      expect(problems(url(query)), query).toEqual([]);
    }
  });

  it("sin TLS hacia otra máquina, se rechaza y dice qué falta", () => {
    for (const query of ["", "?sslmode=disable", "?ssl=0"]) {
      const [found, ...rest] = problems(url(query));
      expect(rest).toEqual([]);
      expect(found?.variable).toBe("DATABASE_URL");
      expect(found?.problem).toContain(REMOTE);
      expect(found?.problem).toContain("has no TLS");
      expect(found?.problem).toContain("sslmode=verify-full");
      expect(found?.problem).toContain("PLAINTEXT_NETWORKS");
    }
  });

  it("cifrada pero sin verificar hacia otra máquina, también se rechaza", () => {
    for (const query of ["?sslmode=no-verify", "?uselibpqcompat=true&sslmode=require"]) {
      const [found] = problems(url(query));
      expect(found?.problem, query).toContain("without checking its certificate");
    }
  });

  it("la propia máquina no necesita TLS: localhost, 127.0.0.1, ::1 y un socket de Unix", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(problems(url("", host)), host).toEqual([]);
    }
    expect(problems("postgres://app:clave@%2Fvar%2Frun%2Fpostgresql/mixto")).toEqual([]);
    expect(problems("postgres://app:clave@localhost/mixto?host=/var/run/postgresql")).toEqual([]);
  });

  it("lo que cuenta es el servidor al que conecta el conductor, no el que dice la dirección", () => {
    // The address says localhost, but `?host=` sends it to another machine.
    expect(problems(url("?host=otra.ejemplo.test", "localhost"))).toHaveLength(1);
    vi.stubEnv("PGHOST", "otra.ejemplo.test");
    expect(problems("postgres://app:clave@/mixto")).toHaveLength(1);
  });

  it("un servidor declarado en PLAINTEXT_NETWORKS no necesita TLS, y uno que no, sí", () => {
    expect(problems(url(), [REMOTE])).toEqual([]);
    expect(problems(url("", "10.1.2.3"), ["10.0.0.0/8"])).toEqual([]);
    expect(problems(url("?sslmode=no-verify"), ["ejemplo.test"])).toEqual([]);
    expect(problems(url(), ["otro.ejemplo.test"])).toHaveLength(1);
    expect(problems(url("", "11.1.2.3"), ["10.0.0.0/8"])).toHaveLength(1);
    // The name is not resolved: a range does not cover a name.
    expect(problems(url(), ["10.0.0.0/8"])).toHaveLength(1);
  });

  it("una dirección que el conductor no lee se rechaza", () => {
    const [found] = problems(url("?sslmode=verify-full&sslrootcert=/no/existe/ca.pem"));
    expect(found?.variable).toBe("DATABASE_URL");
    expect(found?.problem).toContain("could not be read");
  });

  it("ningún mensaje lleva la dirección, la clave, el usuario ni la ruta del certificado", () => {
    const texts: string[] = [];
    for (const query of [
      "",
      "?sslmode=no-verify",
      "?sslmode=verify-full&sslrootcert=/no/existe/ca-secreta.pem",
    ]) {
      const database = url(query);
      texts.push(JSON.stringify(problems(database)));
      try {
        assertDatabaseTransport({ DATABASE_URL: database, PLAINTEXT_NETWORKS: [] });
      } catch (error) {
        texts.push(error instanceof Error ? error.message : String(error));
        texts.push(
          JSON.stringify(error instanceof Error && "details" in error ? error.details : ""),
        );
      }
    }
    const all = texts.join("\n");
    expect(all).toContain(REMOTE);
    for (const secret of ["clave-inventada-5521", "app:", "ca-secreta", "postgres://"]) {
      expect(all, secret).not.toContain(secret);
    }
  });
});

describe("assertDatabaseTransport", () => {
  it("lanza config_invalid, como loadConfig, con el problema por variable", () => {
    let thrown: unknown;
    try {
      assertDatabaseTransport({ DATABASE_URL: url(), PLAINTEXT_NETWORKS: [] });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "config_invalid" });
    expect((thrown as Error).message).toMatch(
      /^Invalid configuration, the app will not start:\n {2}- DATABASE_URL has no TLS/,
    );
    expect(() =>
      assertDatabaseTransport({
        DATABASE_URL: url("?sslmode=verify-full"),
        PLAINTEXT_NETWORKS: [],
      }),
    ).not.toThrow();
  });
});

describe("la regla y el pool miran lo mismo", () => {
  it("createDatabase abre el pool con la configuración que la regla lee", async () => {
    const database = url("?sslmode=no-verify");
    const db = createDatabase(database, { poolMax: 3 });
    try {
      expect(db.$client.options).toMatchObject(poolConfig(database, { poolMax: 3 }));
      expect(db.$client.options.connectionString).toBe(database);
    } finally {
      await closeDatabase(db);
    }
  });
});

describe("lo que revisa un comando antes de conectarse", () => {
  it("con la base cifrada, local o declarada, entrega la dirección", () => {
    for (const env of [
      { DATABASE_URL: url("?sslmode=verify-full") },
      { DATABASE_URL: url("", "localhost") },
      { DATABASE_URL: url(), PLAINTEXT_NETWORKS: `db,${REMOTE}` },
    ]) {
      expect(readDatabaseCommandConfig(env)).toEqual({ ok: true, databaseUrl: env.DATABASE_URL });
    }
  });

  it("sin cifrar hacia otra máquina, sin dirección o sin comprobar certificados, no la entrega", () => {
    const cases = [
      [{ DATABASE_URL: url() }, "DATABASE_URL"],
      [{}, "DATABASE_URL"],
      [
        { DATABASE_URL: url("?sslmode=verify-full"), NODE_TLS_REJECT_UNAUTHORIZED: "0" },
        "NODE_TLS_REJECT_UNAUTHORIZED",
      ],
    ] as const;
    for (const [env, variable] of cases) {
      const result = readDatabaseCommandConfig(env);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.problems.map((problem) => problem.variable)).toEqual([variable]);
      expect(JSON.stringify(result.problems)).not.toContain("clave-inventada-5521");
      // The log covers what looks like a secret: the warning cannot look like it, or it arrives
      // cut.
      expect(redact(result.problems)).toEqual(result.problems);
    }
  });
});

describe("el conductor no baja a texto plano", () => {
  const databaseUrl = process.env.TEST_DATABASE_URL;

  it.skipIf(!databaseUrl)(
    "pedir TLS a una base que no lo tiene falla, no conecta en claro (por eso `prefer` es TLS)",
    async () => {
      if (!databaseUrl) return;
      const plain = new Client({ connectionString: databaseUrl });
      await plain.connect();
      const { rows } = await plain.query<{ ssl: string }>("show ssl");
      await plain.end();
      // A test database with TLS does not serve for this check.
      if (rows[0]?.ssl === "on") return;
      for (const mode of ["prefer", "require"]) {
        const target = new URL(databaseUrl);
        target.searchParams.set("sslmode", mode);
        const client = new Client({ connectionString: target.toString() });
        await expect(client.connect(), `sslmode=${mode}`).rejects.toThrow();
        client.connection.stream.destroy();
      }
    },
  );
});
