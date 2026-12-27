/**
 * Toda entrada que falla pasa una vez por el transformador de Mixto Lab (`./password-hash`), también
 * cuando el correo no existe o la cuenta no tiene contraseña (SA-05, ADR 0096). Ahí la librería
 * transforma la contraseña igual, para tardar lo mismo, y tiene que hacerlo con el costo de hoy:
 * con el suyo de fábrica, que cuesta la cuarta parte, el tiempo de la respuesta diría qué correos
 * tienen cuenta.
 *
 * Aquí se cuenta por dónde pasa cada entrada, no cuánto tarda. Cuánto trabajo hace cada forma de
 * comparar lo prueba `password-hash.test.ts`. Las personas y las contraseñas son inventadas.
 */
import { createLogger } from "@mixto/core";
import { account, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AuthConfig, createAuth } from "./auth";
import { hashPassword, verifyPassword } from "./password-hash";
import { type AuthService, createAuthService } from "./service";
import { CREDENTIAL_PROVIDER, createUserWithPassword } from "./users";

// El mismo código con el costo chico (se cuentan llamadas, no trabajo), y con cada función
// envuelta para ver quién la llama.
vi.mock("./password-hash", async (importOriginal) => {
  const cheap = (await import("./testing/cheap-password-hash")).withCheapCost(
    await importOriginal(),
  );
  return {
    ...cheap,
    hashPassword: vi.fn(cheap.hashPassword),
    verifyPassword: vi.fn(cheap.verifyPassword),
  };
});

const CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "p".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};
const PASSWORD = "una frase para contar entradas 6";
const WRONG = "no es la frase de nadie 77";
const INVALID = { ok: false, reason: "invalid_credentials" };

let t: TestDatabase;
let db: Database;
let service: AuthService;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  const logger = createLogger({ level: "error", sink: () => {} });
  service = createAuthService(createAuth({ db, config: CONFIG, logger }), db, logger);
});
afterAll(async () => {
  await t.drop();
});
beforeEach(() => {
  vi.mocked(hashPassword).mockClear();
  vi.mocked(verifyPassword).mockClear();
});

const signIn = async (email: string, password: string) =>
  (await service.signIn({ email, password }, new Headers())).result;

describe("una entrada que falla pasa una vez por el transformador de Mixto Lab", () => {
  it("con un correo que no existe", async () => {
    expect(await signIn("nadie@huerta.example", WRONG)).toEqual(INVALID);
    expect(vi.mocked(hashPassword).mock.calls).toEqual([[WRONG]]);
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it("con una cuenta sin contraseña, que entra solo con el proveedor de identidad", async () => {
    const person = await createUserWithPassword(db, {
      email: "olga.sin.clave@huerta.example",
      name: "Olga Riquelme",
      password: PASSWORD,
    });
    await db
      .delete(account)
      .where(and(eq(account.userId, person.id), eq(account.providerId, CREDENTIAL_PROVIDER)));
    vi.mocked(hashPassword).mockClear();

    expect(await signIn(person.email, PASSWORD)).toEqual(INVALID);
    expect(vi.mocked(hashPassword).mock.calls).toEqual([[PASSWORD]]);
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it("con una cuenta que existe y otra contraseña", async () => {
    const person = await createUserWithPassword(db, {
      email: "rosa.con.clave@huerta.example",
      name: "Rosa Almonacid",
      password: PASSWORD,
    });
    vi.mocked(hashPassword).mockClear();

    expect(await signIn(person.email, WRONG)).toEqual(INVALID);
    expect(verifyPassword).toHaveBeenCalledTimes(1);
    expect(hashPassword).not.toHaveBeenCalled();
    // Y la buena entra, para que lo anterior no pase por otra cosa.
    expect(await signIn(person.email, PASSWORD)).toEqual({ ok: true, userId: person.id });
  });
});
