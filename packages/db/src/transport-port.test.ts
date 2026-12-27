/**
 * El puerto al que conecta el conductor de la base (ADR 0121). La regla de los conectores
 * lo usa para no dejarlos llegar a la base de la app: tiene que ser el que `pg` va a usar, no el
 * que dice el texto de la dirección. Las direcciones y claves son inventadas.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDatabaseTransport } from "./transport";

beforeEach(() => {
  // Lo que el conductor lee del entorno: que la máquina que corre la prueba no lo decida.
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
    // La dirección manda sobre el entorno.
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
