/**
 * The full password queue, between two copies of the module (review, ADR 0133).
 *
 * The app loads `password-hash` more than once in the same process: the pre-step (`proxy.ts`), the
 * screens and the API routes each bring their copy (see `AppError` in `@mixto/core`). The queue is a
 * single one, from the first copy loaded, which is that of the pre-step. The sign-in, on the other
 * hand, is built by the copy that first asks for it: that of the screens, when the process's first
 * visit arrives without a session.
 *
 * So, the full-queue rejection is thrown by one copy and received by another. If that other does not
 * recognize it, the sign-in does not answer "there are many sign-ins at once": an uncaught error
 * comes out, and the attempt stays counted against the email and the address even though nothing was
 * compared.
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
/** The copy loaded first: the process queue is its own. */
let first: typeof PasswordHash;
/** The copy that builds the sign-in. */
let second: typeof PasswordHash;
let service: AuthService;
let person: { id: string; email: string };

/** Takes up the turns and the whole queue with work that does not finish until released. */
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
  // As on starting: one copy loads first and leaves the process queue...
  vi.resetModules();
  first = await import("./password-hash");
  // ...and another copy, loaded later, builds the sign-in.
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
      // The first copy's queue threw it; the second asks about it.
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
    // Nothing was compared: neither the email nor the address are charged with a failed attempt.
    const counted = await db.select().from(authThrottle);
    expect(counted.filter((row) => row.failures > 0).map((row) => row.key)).toEqual([]);
    // With the queue empty, the same person signs in.
    const again = await service.signIn({ email: person.email, password: PASSWORD }, from());
    expect(again.result).toEqual({ ok: true, userId: person.id });
  });
});
