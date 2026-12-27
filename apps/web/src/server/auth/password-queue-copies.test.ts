/**
 * La fila de contraseñas llena, entre dos copias del módulo (revisión, ADR 0133).
 *
 * La app carga `password-hash` más de una vez en el mismo proceso: el paso previo (`proxy.ts`), las
 * pantallas y las rutas de la API traen cada una su copia (ver `AppError` en `@mixto/core`). La fila
 * es una sola, de la primera copia que se cargó, que es la del paso previo. La entrada, en cambio,
 * la arma la copia que primero la pide: la de las pantallas, cuando la primera visita del proceso
 * llega sin sesión.
 *
 * Así, el rechazo por fila llena lo lanza una copia y lo recibe otra. Si esa otra no lo reconoce, la
 * entrada no responde "hay muchas entradas a la vez": sale un error sin atrapar, y el intento queda
 * contado contra el correo y la dirección aunque no se comparó nada.
 */
import { createLogger } from "@mixto/core";
import { authThrottle, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthConfig } from "./auth";
import type * as PasswordHash from "./password-hash";
import type { AuthService } from "./service";

type Holder = typeof globalThis & { __mixtoPasswordTurns?: PasswordHash.Turns };
const holder = globalThis as Holder;

const CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "s".repeat(40),
  CLIENT_IP_HEADER: "x-client-address",
  TRUSTED_PROXIES: [],
};
const PASSWORD = "una clave bien larga 1";
const ADDRESS = "203.0.113.90";

let t: TestDatabase;
let db: Database;
let previous: PasswordHash.Turns | undefined;
/** La copia que se cargó primero: la fila del proceso es la suya. */
let first: typeof PasswordHash;
/** La copia que arma la entrada. */
let second: typeof PasswordHash;
let service: AuthService;
let person: { id: string; email: string };

/** Ocupa los turnos y la fila entera con trabajo que no termina hasta que se lo suelta. */
function fillQueue(): { release: () => void; done: Promise<unknown> } {
  const turns = holder.__mixtoPasswordTurns;
  if (!turns) throw new Error("la fila del proceso no existe");
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = Array.from({ length: first.PASSWORD_TURNS + first.PASSWORD_QUEUE_MAX }, () =>
    turns(() => blocked),
  );
  return { release, done: Promise.all(running) };
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  previous = holder.__mixtoPasswordTurns;
  delete holder.__mixtoPasswordTurns;
  // Como al arrancar: una copia se carga primero y deja la fila del proceso...
  vi.resetModules();
  first = await import("./password-hash");
  // ...y otra copia, cargada después, arma la entrada.
  vi.resetModules();
  second = await import("./password-hash");
  const { createAuth } = await import("./auth");
  const { createAuthService } = await import("./service");
  const { createUserWithPassword } = await import("./users");
  const logger = createLogger({ level: "error", sink: () => {} });
  service = createAuthService(createAuth({ db, config: CONFIG, logger }), db, logger);
  person = await createUserWithPassword(db, {
    email: "persona-copias@example.test",
    name: "Persona",
    password: PASSWORD,
  });
});
afterAll(async () => {
  if (previous) holder.__mixtoPasswordTurns = previous;
  else delete holder.__mixtoPasswordTurns;
  await t.drop();
});

describe("la fila llena, entre dos copias del módulo", { timeout: 60_000 }, () => {
  it("las dos copias comparten una sola fila, la de la que se cargó primero", () => {
    expect(second.PasswordQueueFull).not.toBe(first.PasswordQueueFull);
    expect(second.createTurns).not.toBe(first.createTurns);
  });

  it("el rechazo que lanza una copia lo reconoce la otra, y lo demás no", async () => {
    const full = fillQueue();
    try {
      const refused: unknown = await second.hashPassword(PASSWORD).catch((e: unknown) => e);
      // Lo lanzó la fila de la primera copia; lo pregunta la segunda.
      expect(refused).toBeInstanceOf(first.PasswordQueueFull);
      expect(refused instanceof second.PasswordQueueFull).toBe(true);
      expect(new second.PasswordQueueFull() instanceof first.PasswordQueueFull).toBe(true);
    } finally {
      full.release();
      await full.done;
    }
    const lookalike = { name: "PasswordQueueFull", message: "the password queue is full" };
    for (const value of [new Error("x"), lookalike, null, undefined, "PasswordQueueFull"]) {
      expect(value instanceof second.PasswordQueueFull).toBe(false);
    }
  });

  it("con la fila llena, la entrada responde `rate_limited` y el intento no queda contado", async () => {
    await db.delete(authThrottle);
    const from = () => new Headers({ "x-client-address": ADDRESS });
    const full = fillQueue();
    let outcomes: unknown[];
    try {
      outcomes = await Promise.all(
        [
          { email: person.email, password: PASSWORD },
          { email: "nadie-copias@example.test", password: PASSWORD },
        ].map((input) =>
          service.signIn(input, from()).then(
            ({ result }) => result,
            (error: unknown) => ({ threw: error instanceof Error ? error.name : String(error) }),
          ),
        ),
      );
    } finally {
      full.release();
      await full.done;
    }
    expect(outcomes).toEqual([
      { ok: false, reason: "rate_limited" },
      { ok: false, reason: "rate_limited" },
    ]);
    // No se comparó nada: ni el correo ni la dirección cargan con un intento fallido.
    const counted = await db.select().from(authThrottle);
    expect(counted.filter((row) => row.failures > 0).map((row) => row.key)).toEqual([]);
    // Con la fila vacía, la misma persona entra.
    const again = await service.signIn({ email: person.email, password: PASSWORD }, from());
    expect(again.result).toEqual({ ok: true, userId: person.id });
  });
});
