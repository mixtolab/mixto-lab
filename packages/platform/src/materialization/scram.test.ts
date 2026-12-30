/**
 * The verifier of a role's password. That Postgres accepts it and that the password gets in is
 * tested by the store tests (each session enters with a role created that way); here, its shape.
 */
import { describe, expect, it } from "vitest";
import { SCRAM_ITERATIONS, scramVerifier } from "./scram";

const salt = new Uint8Array(16).map((_, index) => index);

describe("scramVerifier", () => {
  it("tiene la forma que guarda Postgres y no lleva la clave", () => {
    const verifier = scramVerifier("clave-inventada-1", salt);
    expect(verifier).toMatch(
      /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/,
    );
    expect(verifier).toContain(`$${SCRAM_ITERATIONS}:${Buffer.from(salt).toString("base64")}$`);
    expect(verifier).not.toContain("clave-inventada-1");
  });

  it("da lo mismo para la misma clave y sal, y otra cosa si cambia cualquiera", () => {
    const first = scramVerifier("clave-inventada-1", salt);
    expect(scramVerifier("clave-inventada-1", salt)).toBe(first);
    expect(scramVerifier("clave-inventada-2", salt)).not.toBe(first);
    expect(
      scramVerifier(
        "clave-inventada-1",
        salt.map((byte) => byte + 1),
      ),
    ).not.toBe(first);
  });

  it("no acepta claves que la preparación de SCRAM podría cambiar, ni sales cortas", () => {
    expect(() => scramVerifier("con espacio", salt)).toThrow();
    expect(() => scramVerifier("ñandú", salt)).toThrow();
    expect(() => scramVerifier("", salt)).toThrow();
    expect(() => scramVerifier("clave", new Uint8Array(8))).toThrow();
  });
});
