/**
 * The port the database driver connects to (ADR 0121). The connector rule uses it so as not to let
 * them reach the app database: it has to be the one `pg` is going to use, not the one the address
 * text says. The addresses and passwords are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDatabaseTransport } from "./transport";

beforeEach(() => {
  // What the driver reads from the environment: let the machine running the test not decide it.
  for (const name of ["PGSSLMODE", "PGHOST", "PGPORT"]) vi.stubEnv(name, "");
});
afterEach(() => vi.unstubAllEnvs());

describe("a qué puerto conecta el conductor", () => {
  it("el de la dirección, o 5432 si no lo dice", () => {
    expect(readDatabaseTransport("postgres://app:clave@db.ejemplo.test:6543/mixto")?.port).toBe(
      6543,
    );
    expect(readDatabaseTransport("postgres://app:clave@db.ejemplo.test/mixto")?.port).toBe(5432);
  });

  it("`?port=` y `PGPORT` cuentan como cuentan para el conductor", () => {
    expect(
      readDatabaseTransport("postgres://app:clave@db.ejemplo.test/mixto?port=7000")?.port,
    ).toBe(7000);
    vi.stubEnv("PGPORT", "6000");
    expect(readDatabaseTransport("postgres://app:clave@db.ejemplo.test/mixto")?.port).toBe(6000);
    // The address rules over the environment.
    expect(readDatabaseTransport("postgres://app:clave@db.ejemplo.test:6543/mixto")?.port).toBe(
      6543,
    );
  });

  it("con un socket de Unix, el número del socket", () => {
    expect(
      readDatabaseTransport("postgres://app:clave@/mixto?host=/var/run/postgresql&port=5433"),
    ).toMatchObject({ host: "/var/run/postgresql", port: 5433 });
  });
});
