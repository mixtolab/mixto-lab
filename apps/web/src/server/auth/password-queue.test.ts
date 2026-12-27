/**
 * La contraseña no se frena detrás de entradas inventadas (ADR 0133). La fila de turnos de
 * cada proceso tiene un largo máximo: lo que llega con la fila llena se rechaza en el acto, sin
 * transformar nada, y no cuenta como intento fallido.
 *
 * Nada de esto mide tiempo: cada transformación queda detenida hasta que la prueba la suelta, y se
 * cuenta cuántas terminaron antes de que una entrada tuviera su respuesta. Con 2 turnos, una
 * entrada que espera detrás de N terminadas tarda N/2 rondas de unos 270 ms con el costo real.
 */
import { createLogger } from "@mixto/core";
import { authThrottle, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AuthConfig, createAuth } from "./auth";
import {
  createTurns,
  hashPassword,
  PASSWORD_QUEUE_MAX,
  PASSWORD_TURNS,
  PasswordQueueFull,
  verifyPassword,
} from "./password-hash";
import { ADDRESS_THROTTLE } from "./policy";
import { type AuthService, createAuthService, type SignInResult } from "./service";
import { emailKey } from "./throttle";
import { createUserWithPassword } from "./users";

/**
 * Lo que la prueba ve de la fila del proceso: cuántas llegaron a pedir turno, qué contraseñas se
 * transformaron y cuántas terminaron. Mientras `paused`, ninguna transformación termina.
 */
const queue = vi.hoisted(() => {
  const state = {
    arrivals: 0,
    derived: [] as string[],
    finished: 0,
    paused: false,
    gate: Promise.resolve(),
    open: () => {},
    pause() {
      state.paused = true;
      state.gate = new Promise<void>((resolve) => {
        state.open = resolve;
      });
    },
    resume() {
      state.paused = false;
      state.open();
    },
    reset() {
      state.arrivals = 0;
      state.derived.length = 0;
      state.finished = 0;
    },
  };
  return state;
});

// El mismo código de la app, con el costo chico y una fila propia armada con los valores de la
// app (`PASSWORD_TURNS`, `PASSWORD_QUEUE_MAX`), para poder contarla.
vi.mock("./password-hash", async (importOriginal) => {
  const real = await importOriginal<typeof import("./password-hash")>();
  const { CHEAP_COST } = await import("./testing/cheap-password-hash");
  const turns = real.createTurns(real.PASSWORD_TURNS, real.PASSWORD_QUEUE_MAX);
  const counted: typeof turns = (run, options) => {
    queue.arrivals += 1;
    return turns(run, options);
  };
  const derive: typeof real.deriveWithScrypt = async (password, salt, params) => {
    queue.derived.push(password);
    if (queue.paused) await queue.gate;
    try {
      return await real.deriveWithScrypt(password, salt, params);
    } finally {
      queue.finished += 1;
    }
  };
  const hasher = real.createPasswordHasher(CHEAP_COST, derive, counted);
  return {
    ...real,
    SCRYPT_COST: CHEAP_COST,
    hashPassword: hasher.hashPassword,
    verifyPassword: hasher.verifyPassword,
    needsRehash: hasher.needsRehash,
  };
});

const BASE_CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "s".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};
const PASSWORD = "una clave bien larga 1";
const INVENTED = "una clave que no es de nadie";
/** Lo más que puede tener delante una entrada que la fila admite: las que corren y las que esperan. */
const MOST_AHEAD = PASSWORD_TURNS + PASSWORD_QUEUE_MAX;

let t: TestDatabase;
let db: Database;
const logLines: string[] = [];

function build(config: Partial<AuthConfig> = {}): AuthService {
  const logger = createLogger({ level: "debug", sink: (line) => logLines.push(line) });
  const auth = createAuth({ db, config: { ...BASE_CONFIG, ...config }, logger });
  return createAuthService(auth, db, logger);
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  queue.resume();
  await t.drop();
});
beforeEach(async () => {
  queue.resume();
  queue.reset();
  logLines.length = 0;
  await db.delete(authThrottle);
});

let counter = 0;
async function newPerson() {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona-fila${counter}@example.test`,
    name: `Persona ${counter}`,
    password: PASSWORD,
  });
}

/** Una entrada en curso, y cuántas transformaciones habían terminado cuando tuvo su respuesta. */
function track(attempt: Promise<{ result: SignInResult }>) {
  const seen = { finishedBefore: -1, result: null as SignInResult | null };
  const done = attempt.then(({ result }) => {
    seen.finishedBefore = queue.finished;
    seen.result = result;
  });
  return { seen, done };
}

const reasonOf = (result: SignInResult | null) =>
  result === null ? "pending" : result.ok ? "ok" : result.reason;

describe("la fila de contraseñas tiene un largo máximo", { timeout: 60_000 }, () => {
  it("el largo deja pasar lo que una dirección lanza a la vez antes de que la frene su límite", () => {
    // Si no cupiera, una sola dirección llenaría la fila y dejaría afuera a las demás.
    expect(PASSWORD_TURNS).toBe(2);
    expect(PASSWORD_QUEUE_MAX).toBe(32);
    expect(PASSWORD_TURNS + PASSWORD_QUEUE_MAX).toBeGreaterThan(ADDRESS_THROTTLE.maxFailures);
  });

  it("mirar el largo y ponerse en la fila van juntos: lo que llega a la vez no la pasa de largo", async () => {
    const turns = createTurns(2, 3);
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ran = 0;
    const attempts = Array.from({ length: 10 }, () =>
      turns(async () => {
        ran += 1;
        await blocked;
      }),
    );
    // Esperar el turno igual, con la fila llena, es solo para quien lo pide.
    const waiting = turns(async () => "esperó", { whenFull: "wait" });
    release();
    const settled = await Promise.allSettled(attempts);
    const rejected = settled.filter((s) => s.status === "rejected");
    expect(rejected).toHaveLength(5);
    for (const r of rejected) {
      expect(r.status === "rejected" ? r.reason : null).toBeInstanceOf(PasswordQueueFull);
    }
    expect(ran).toBe(5);
    expect(await waiting).toBe("esperó");
  });

  it("la reproducción del issue: 120 entradas inventadas sin dirección, y la buena no espera detrás", async () => {
    const service = build();
    const person = await newPerson();
    queue.reset();
    queue.pause();
    const invented = Array.from({ length: 120 }, (_, i) =>
      track(
        service.signIn({ email: `inventado${i}@example.test`, password: INVENTED }, new Headers()),
      ),
    );
    await vi.waitFor(() => expect(queue.arrivals).toBe(120), { timeout: 30_000 });
    const good = track(service.signIn({ email: person.email, password: PASSWORD }, new Headers()));
    await vi.waitFor(() => expect(good.seen.result).not.toBeNull(), { timeout: 30_000 });
    // La buena tuvo su respuesta sin que terminara ninguna de las inventadas: no esperó en la fila.
    expect(good.seen.finishedBefore).toBeLessThanOrEqual(MOST_AHEAD);
    expect(good.seen.finishedBefore).toBe(0);
    expect(good.seen.result).toEqual({ ok: false, reason: "rate_limited" });

    // Con la fila llena, el correo que existe y el que no reciben lo mismo, sin transformar nada.
    const wrong = await service.signIn({ email: person.email, password: INVENTED }, new Headers());
    const nobody = await service.signIn(
      { email: "nadie-fila@example.test", password: INVENTED },
      new Headers(),
    );
    expect([wrong.result, nobody.result]).toEqual([
      { ok: false, reason: "rate_limited" },
      { ok: false, reason: "rate_limited" },
    ]);
    expect(queue.derived).toHaveLength(PASSWORD_TURNS);
    expect(queue.derived).not.toContain(PASSWORD);

    queue.resume();
    await Promise.all(invented.map((attempt) => attempt.done));
    const reasons = invented.map((attempt) => reasonOf(attempt.seen.result));
    expect(reasons.filter((r) => r === "invalid_credentials")).toHaveLength(MOST_AHEAD);
    expect(reasons.filter((r) => r === "rate_limited")).toHaveLength(120 - MOST_AHEAD);
    // Solo se transformaron las que la fila admitió.
    expect(queue.derived).toHaveLength(MOST_AHEAD);
    // Las rechazadas por la fila no cuentan como intento fallido de su correo.
    const counted = await db.select().from(authThrottle);
    expect(counted.filter((row) => row.failures > 0)).toHaveLength(MOST_AHEAD);
    const [wrongRow] = await db
      .select()
      .from(authThrottle)
      .where(eq(authThrottle.key, emailKey(person.email)));
    expect(wrongRow?.failures ?? 0).toBe(0);
    expect(
      logLines.filter(
        (line) => line.includes('"auth.sign_in_blocked"') && line.includes('"queue"'),
      ),
    ).not.toHaveLength(0);

    // Con la fila vacía, la misma persona entra.
    const again = await service.signIn({ email: person.email, password: PASSWORD }, new Headers());
    expect(again.result.ok).toBe(true);
  });

  it("con la dirección de cada uno: 120 inventadas desde una, y la buena desde otra entra en turnos contados", async () => {
    const service = build({ CLIENT_IP_HEADER: "x-client-address" });
    const from = (address: string) => new Headers({ "x-client-address": address });
    const person = await newPerson();
    queue.reset();
    queue.pause();
    const invented = Array.from({ length: 120 }, (_, i) =>
      track(
        service.signIn(
          { email: `inventado-dir${i}@example.test`, password: INVENTED },
          from("203.0.113.80"),
        ),
      ),
    );
    // Llegan a la fila solo las que el límite de la dirección dejó pasar; las demás ya respondieron.
    await vi.waitFor(
      () => {
        expect(queue.arrivals).toBe(ADDRESS_THROTTLE.maxFailures);
        const answered = invented.filter((attempt) => attempt.seen.result !== null);
        expect(answered).toHaveLength(120 - ADDRESS_THROTTLE.maxFailures);
      },
      { timeout: 30_000 },
    );
    const good = track(
      service.signIn({ email: person.email, password: PASSWORD }, from("203.0.113.81")),
    );
    await vi.waitFor(() => expect(queue.arrivals).toBe(ADDRESS_THROTTLE.maxFailures + 1));
    queue.resume();
    await good.done;
    await Promise.all(invented.map((attempt) => attempt.done));
    expect(good.seen.result).toEqual({ ok: true, userId: person.id });
    // Tuvo delante solo las que cabían en el límite de la otra dirección: a lo más 16 rondas.
    expect(good.seen.finishedBefore).toBeLessThanOrEqual(MOST_AHEAD);
    expect(good.seen.finishedBefore).toBe(ADDRESS_THROTTLE.maxFailures + 1);
    const reasons = invented.map((attempt) => reasonOf(attempt.seen.result));
    expect(reasons.filter((r) => r === "invalid_credentials")).toHaveLength(
      ADDRESS_THROTTLE.maxFailures,
    );
    expect(reasons.filter((r) => r === "too_many_attempts")).toHaveLength(
      120 - ADDRESS_THROTTLE.maxFailures,
    );
    expect(reasons).not.toContain("rate_limited");
  });

  it("quien ya probó quién es espera su turno con la fila llena; lo demás se rechaza", async () => {
    const stored = await hashPassword(PASSWORD);
    queue.reset();
    queue.pause();
    const full = Array.from({ length: MOST_AHEAD }, () => verifyPassword(stored, INVENTED));
    await vi.waitFor(() => expect(queue.arrivals).toBe(MOST_AHEAD));
    await expect(verifyPassword(stored, PASSWORD)).rejects.toBeInstanceOf(PasswordQueueFull);
    await expect(hashPassword(PASSWORD)).rejects.toBeInstanceOf(PasswordQueueFull);
    const waited = verifyPassword(stored, PASSWORD, { whenFull: "wait" });
    queue.resume();
    expect(await waited).toBe(true);
    expect(await Promise.all(full)).toEqual(Array.from({ length: MOST_AHEAD }, () => false));
  });
});
