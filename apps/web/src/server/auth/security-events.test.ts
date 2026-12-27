/**
 * Los eventos de seguridad de la entrada (SR-07, ADR 0122), contra una base real: una entrada que
 * funciona, una salida, un intento fallido y un intento bloqueado dejan cada uno su línea, con la
 * persona y la ruta, y ninguna lleva la contraseña, el token ni el correo escrito. Los datos son
 * inventados.
 */
import { createHash } from "node:crypto";
import { createLogger } from "@mixto/core";
import { account, authThrottle, type Database, session } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AuthConfig, createAuth } from "./auth";
import { hashPassword } from "./password-hash";
import { EMAIL_THROTTLE, SECURITY_LOG_LIMITS } from "./policy";
import { createSecurityLog } from "./security-log";
import { type AuthService, createAuthService, type WithHeaders } from "./service";
import { createUserWithPassword } from "./users";

// Cuentan intentos y cruzan sesiones: corren el mismo scrypt con un costo chico.
// Y deja correr algo justo después de comprobar una contraseña: así una prueba cambia la guardada
// en el momento en que una entrada ya la dio por buena.
const hooks = vi.hoisted(() => ({ afterVerify: null as null | (() => Promise<void>) }));
vi.mock("./password-hash", async (importOriginal) => {
  const cheap = (await import("./testing/cheap-password-hash")).withCheapCost(
    await importOriginal(),
  );
  return {
    ...cheap,
    verifyPassword: async (hash: string, password: string) => {
      const ok = await cheap.verifyPassword(hash, password);
      const run = hooks.afterVerify;
      hooks.afterVerify = null;
      await run?.();
      return ok;
    },
  };
});

let t: TestDatabase;
let db: Database;

const CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "s".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};
const PASSWORD = "una clave bien larga 1";
const WRONG = "otra clave que nadie usa 9";
const START = new Date("2031-03-04T10:00:00Z").getTime();

type Line = Record<string, unknown>;

/**
 * Lo que una prueba usa para entrar y para leer el registro: sus líneas, su reloj y un servicio
 * que escribe solo ahí. Nada de esto se comparte entre pruebas (ADR 0168): a una prueba que
 * Vitest corta por plazo no se le detiene el bucle, y con las listas en el módulo seguía
 * escribiendo en las que la prueba siguiente ya estaba contando.
 */
function openLog(
  options: {
    level?: "debug" | "info";
    config?: AuthConfig;
    resolveAddress?: () => null;
    /** Si el servicio anota la dirección que trae la petición. Por defecto, sí. */
    addressFromHeader?: boolean;
  } = {},
) {
  let at = START;
  const lines: Line[] = [];
  const raw: string[] = [];
  const logger = createLogger({
    level: options.level ?? "debug",
    sink: (line) => {
      raw.push(line);
      lines.push(JSON.parse(line) as Line);
    },
  });
  const now = () => new Date(at);
  const securityLog = createSecurityLog({ logger, now, timers: false });
  const auth = createAuth({
    db,
    config: options.config ?? CONFIG,
    logger,
    now,
    securityLog,
    ...(options.resolveAddress ? { resolveAddress: options.resolveAddress } : {}),
  });
  const service: AuthService = createAuthService(auth, db, logger, {
    securityLog,
    ...(options.addressFromHeader === false
      ? {}
      : { addressOf: (headers: Headers) => headers.get("x-test-address") }),
  });
  return {
    service,
    securityLog,
    lines,
    raw,
    named: (msg: string) => lines.filter((line) => line.msg === msg),
    everything: () => raw.join("\n"),
    /** Adelanta el reloj del registro y del límite: es lo único que mueve sus ventanas. */
    advance(ms: number) {
      at += ms;
    },
  };
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  await db.delete(authThrottle);
});

let counter = 0;
async function newPerson() {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona.registro${counter}@example.test`,
    name: `Persona ${counter}`,
    password: PASSWORD,
  });
}

const request = (extra: Record<string, string> = {}) =>
  new Headers({
    "x-request-id": "req-prueba-0001",
    "x-mixto-path": "/login",
    "x-test-address": "198.51.100.7",
    ...extra,
  });

function cookiesFrom(response: WithHeaders<unknown>): Headers {
  const pairs = response.responseHeaders
    .getSetCookie()
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("entrar con contraseña", () => {
  it("una entrada que funciona deja auth.signed_in con la persona y la ruta", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    expect(signedIn.result).toEqual({ ok: true, userId: person.id });

    expect(log.named("auth.signed_in")).toEqual([
      expect.objectContaining({
        level: "info",
        userId: person.id,
        method: "password",
        route: "/login",
        requestId: "req-prueba-0001",
        address: "198.51.100.7",
      }),
    ]);
    expect(log.named("auth.sign_in_failed")).toHaveLength(0);
  });

  it("no lleva la contraseña, el token de la sesión, la cookie ni el correo", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    const cookie = cookiesFrom(signedIn).get("cookie") ?? "";
    const token = decodeURIComponent(cookie.split("=")[1] ?? "").split(".")[0] ?? "";
    expect(token.length).toBeGreaterThan(10);
    const written = log.everything();
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain(token);
    expect(written).not.toContain(person.email);
  });

  it("una entrada que la librería dio por buena pero que ya no vale se anota como fallo, no como entrada", async () => {
    const log = openLog();
    const person = await newPerson();
    // Mientras se comprueba la contraseña, otra cosa la cambia (un enlace de recuperación): la
    // sesión que nace con la de antes no vale.
    hooks.afterVerify = async () => {
      await db
        .update(account)
        .set({ password: await hashPassword("una clave distinta 7") })
        .where(eq(account.userId, person.id));
    };
    const attempt = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(log.named("auth.signed_in")).toHaveLength(0);
    expect(log.named("auth.sign_in_failed")).toEqual([
      expect.objectContaining({ reason: "session_superseded", userId: person.id }),
    ]);
  });
});

describe("intentos fallidos", () => {
  it("contraseña equivocada de una cuenta que existe: auth.sign_in_failed con su persona", async () => {
    const log = openLog();
    const person = await newPerson();
    await log.service.signIn({ email: person.email, password: WRONG }, request());
    expect(log.named("auth.sign_in_failed")).toEqual([
      expect.objectContaining({
        level: "warn",
        reason: "invalid_credentials",
        known: true,
        userId: person.id,
        route: "/login",
        requestId: "req-prueba-0001",
        address: "198.51.100.7",
      }),
    ]);
    expect(log.everything()).not.toContain(WRONG);
    expect(log.everything()).not.toContain(person.email);
  });

  it("un correo que no existe también se anota, sin persona y sin el correo", async () => {
    const log = openLog();
    await log.service.signIn({ email: "nadie.registro@example.test", password: WRONG }, request());
    const [line] = log.named("auth.sign_in_failed");
    expect(line).toMatchObject({ known: false, reason: "invalid_credentials" });
    expect(line).not.toHaveProperty("userId");
    expect(log.everything()).not.toContain("nadie.registro");
  });

  it("cinco intentos bajo el bloqueo dejan cinco líneas, una por intento", async () => {
    const log = openLog();
    const person = await newPerson();
    for (let i = 0; i < 5; i += 1) {
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    expect(log.named("auth.sign_in_failed")).toHaveLength(5);
    expect(log.named("auth.sign_in_failed").every((line) => line.userId === person.id)).toBe(true);
  });

  it("si lo escrito en el campo del correo es una contraseña pegada por error, ni ella ni su huella llegan al registro", async () => {
    const log = openLog();
    const pasted = "Mi-Clave-Secreta-Pegada-123";
    await log.service.signIn({ email: pasted, password: pasted }, request());
    await log.service.signIn({ email: `${pasted}@example.test`, password: WRONG }, request());
    const written = log.everything();
    expect(log.named("auth.sign_in_failed")).toHaveLength(2);
    for (const secret of [pasted, pasted.toLowerCase(), WRONG]) {
      expect(written).not.toContain(secret);
      expect(written).not.toContain(sha(secret));
      expect(written).not.toContain(`e:${sha(secret)}`);
    }
    // Ni la huella con la que el límite cuenta los intentos del correo.
    expect(written).not.toContain(sha(`${pasted.toLowerCase()}@example.test`));
  });

  it("el correo o la contraseña vacíos también se anotan", async () => {
    const log = openLog();
    await log.service.signIn({ email: "", password: WRONG }, request());
    await log.service.signIn({ email: "alguien@example.test", password: "" }, request());
    expect(log.named("auth.sign_in_failed")).toHaveLength(2);
  });

  it("sin la cabecera de dirección configurada no se anota ninguna dirección", async () => {
    const log = openLog();
    const headers = request();
    headers.delete("x-test-address");
    await log.service.signIn({ email: "nadie@example.test", password: WRONG }, headers);
    expect(log.named("auth.sign_in_failed")[0]).not.toHaveProperty("address");
  });

  it("un intento que el límite rechaza deja auth.sign_in_blocked, una vez, y el resto en el resumen", async () => {
    const log = openLog();
    const person = await newPerson();
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    for (let i = 0; i < 20; i += 1) {
      const blocked = await log.service.signIn({ email: person.email, password: WRONG }, request());
      expect(blocked.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
    }
    expect(log.named("auth.sign_in_blocked")).toHaveLength(1);
    expect(log.named("auth.sign_in_blocked")[0]).toMatchObject({ by: "email" });
    // Un intento bloqueado no es un fallo más: no se cuenta dos veces.
    expect(log.named("auth.sign_in_failed")).toHaveLength(EMAIL_THROTTLE.maxFailures);
    log.advance(61_000);
    await log.service.signIn({ email: "otra.persona@example.test", password: WRONG }, request());
    expect(log.everything()).not.toContain(sha(person.email));
  });
});

describe("salir", () => {
  it("al salir queda auth.signed_out con la persona y la ruta", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    log.lines.length = 0;
    log.raw.length = 0;
    const cookies = cookiesFrom(signedIn);
    cookies.set("x-request-id", "req-salida-0001");
    cookies.set("x-mixto-path", "/api/auth/sign-out");
    await log.service.signOut(cookies);
    expect(log.named("auth.signed_out")).toEqual([
      expect.objectContaining({
        level: "info",
        userId: person.id,
        route: "/api/auth/sign-out",
        requestId: "req-salida-0001",
      }),
    ]);
    const token =
      decodeURIComponent((cookies.get("cookie") ?? "").split("=")[1] ?? "").split(".")[0] ?? "";
    expect(log.everything()).not.toContain(token);
  });

  it("salir sin sesión no es una salida: no deja línea", async () => {
    const log = openLog();
    await log.service.signOut(new Headers());
    expect(log.named("auth.signed_out")).toHaveLength(0);
  });

  it("si la base no borra la sesión, no queda auth.signed_out: la sesión sigue viva", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    const cookies = cookiesFrom(signedIn);
    const token =
      decodeURIComponent((cookies.get("cookie") ?? "").split("=")[1] ?? "").split(".")[0] ?? "";
    log.lines.length = 0;
    log.raw.length = 0;
    // La base lee pero no borra: la librería sola atraparía el error, vencería la cookie y diría
    // que salió.
    await db.execute(sql`
      create function test_refuse_session_delete() returns trigger language plpgsql as
      $$ begin raise exception 'borrado rechazado por la prueba'; end $$`);
    await db.execute(sql`
      create trigger test_refuse_session_delete before delete on session
      for each row execute function test_refuse_session_delete()`);
    try {
      // La salida falla: no hay respuesta con la cookie vencida que entregar.
      await expect(log.service.signOut(cookies)).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger test_refuse_session_delete on session`);
      await db.execute(sql`drop function test_refuse_session_delete()`);
    }
    const alive = await db.select({ id: session.id }).from(session).where(eq(session.token, token));
    expect(alive).toHaveLength(1);
    expect(log.named("auth.signed_out")).toHaveLength(0);
    expect(log.everything()).not.toContain(token);
    // Con la base de vuelta, la misma cookie sí sale, y entonces sí se anota.
    await log.service.signOut(cookies);
    expect(log.named("auth.signed_out")).toEqual([expect.objectContaining({ userId: person.id })]);
    expect(log.everything()).not.toContain(token);
  });
});

describe("abrir una sesión sin contraseña", () => {
  it("startSession deja auth.signed_in con method session_start", async () => {
    const log = openLog();
    const person = await newPerson();
    await log.service.startSession(person.id, request({ "x-mixto-path": "/setup" }));
    expect(log.named("auth.signed_in")).toEqual([
      expect.objectContaining({ userId: person.id, method: "session_start", route: "/setup" }),
    ]);
  });
});

describe("una rociada no tapa a los demás", () => {
  it("mil intentos desde direcciones distintas llenan el tope del evento; el intento de otra persona queda contado y el resumen lo dice", async () => {
    const log = openLog();
    const victim = await newPerson();
    // El tope global del evento se llena casi entero llamando al registro, que es el mismo que
    // usa el servicio; los últimos entran por la entrada de verdad y cruzan el tope. Las 250
    // entradas de antes recorrían todas la misma rama.
    const cap = SECURITY_LOG_LIMITS["auth.sign_in_failed"].global;
    const real = 10;
    for (let i = 0; i < cap - real / 2; i += 1) {
      log.securityLog.signInFailed(
        { reason: "invalid_credentials", userId: null },
        { address: `203.0.113.${i}` },
      );
    }
    for (let i = 0; i < real; i += 1) {
      await log.service.signIn(
        { email: `no.existe.${i}@example.test`, password: WRONG },
        request({ "x-test-address": `192.0.2.${i}` }),
      );
    }
    const before = log.named("auth.sign_in_failed").length;
    expect(before).toBe(cap);
    await log.service.signIn({ email: victim.email, password: WRONG }, request());
    // El tope global del evento ya estaba lleno: el intento de la otra persona no tiene detalle...
    expect(log.named("auth.sign_in_failed")).toHaveLength(before);
    expect(log.named("auth.sign_in_failed").some((line) => line.userId === victim.id)).toBe(false);
    // ... pero entra en la cuenta de lo suprimido, que sale al cerrar la ventana.
    const written = before;
    log.advance(61_000);
    await log.service.signIn({ email: "una.mas@example.test", password: WRONG }, request());
    // La librería tiene su propio cupo y su propio resumen: aquí se mira el de los fallos.
    const ofFailures = (msg: string) =>
      log.named(msg).filter((line) => line.event === "auth.sign_in_failed");
    expect(ofFailures("security_log.summary")).toEqual([
      // Los reales que no cupieron y el de la otra persona.
      expect.objectContaining({ written, suppressedByGlobal: real / 2 + 1 }),
    ]);
    expect(ofFailures("security_log.limited")).toHaveLength(1);
    // Los demás eventos siguen escribiendo con detalle mientras tanto.
    const person = await newPerson();
    await log.service.signIn({ email: person.email, password: PASSWORD }, request());
    expect(log.named("auth.signed_in")).toHaveLength(1);
  });
});

describe("quien prueba miles de contraseñas no llena el registro", () => {
  it("intentos fallidos muy por encima de los topes dejan un número acotado de líneas, de cualquier nombre, y lo demás queda contado", async () => {
    // La instalación limita por dirección y las peticiones no la traen: el peor caso, porque
    // además de la línea de la librería cada intento dejaba el aviso de dirección sin resolver.
    const log = openLog({
      level: "info",
      config: { ...CONFIG, CLIENT_IP_HEADER: "x-client-address" },
      resolveAddress: () => null,
      addressFromHeader: false,
    });
    const person = await newPerson();
    // Los tres topes que este camino toca son de 10 por ventana (por sujeto en los fallos y en
    // cada mensaje de la librería; en total en el aviso de dirección): con 25 intentos cada uno
    // se pasa por 15 o más. Más intentos recorren la misma rama y solo alargan la prueba.
    const attempts = 25;
    for (let i = 0; i < attempts; i += 1) {
      await log.service.signIn(
        { email: `no.existe.${i}@example.test`, password: WRONG },
        request(),
      );
    }
    for (let i = 0; i < 5; i += 1) {
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    // Con detalle: 10 fallos sin cuenta y los 5 de la cuenta; 10 y 5 de la librería (un cupo por
    // mensaje); 10 avisos de dirección; y un aviso de límite por cada evento que llegó a su tope.
    expect(log.named("auth.sign_in_failed")).toHaveLength(15);
    expect(log.named("auth.library")).toHaveLength(15);
    expect(log.named("auth.address_unresolved")).toHaveLength(10);
    expect(log.named("security_log.limited")).toHaveLength(3);
    expect(log.lines).toHaveLength(43);
    // Nada se pierde sin rastro: al cerrar la ventana, cada evento dice cuánto no se detalló.
    log.advance(61_000);
    await log.service.signIn({ email: "una.mas@example.test", password: WRONG }, request());
    const suppressed = Object.fromEntries(
      log.named("security_log.summary").map((line) => [line.event, line.suppressed]),
    );
    expect(suppressed).toEqual({
      "auth.sign_in_failed": attempts - 10,
      "auth.library": attempts - 10,
      "auth.address_unresolved": attempts + 5 - 10,
    });
  });

  it("una sola cuenta martillada más allá del bloqueo tampoco deja una línea por intento", async () => {
    const log = openLog();
    const person = await newPerson();
    const blocked = 40;
    // Va lento: entre un intento y el siguiente pasa un segundo del reloj del producto, 49 en
    // total, dentro de una ventana de un minuto. Las líneas dependen de ese reloj, nunca de
    // cuánto tarde la máquina.
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures + blocked; i += 1) {
      if (i > 0) log.advance(1000);
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    // Los diez fallos antes del bloqueo, con su línea de la librería cada uno; un solo aviso de
    // bloqueo; y el aviso de que se empezó a limitar. Los rechazados no suman nada más.
    expect(log.named("auth.sign_in_failed")).toHaveLength(EMAIL_THROTTLE.maxFailures);
    expect(log.named("auth.library")).toHaveLength(EMAIL_THROTTLE.maxFailures);
    expect(log.named("auth.sign_in_blocked")).toHaveLength(1);
    expect(log.named("security_log.limited")).toEqual([
      expect.objectContaining({ event: "auth.sign_in_blocked" }),
    ]);
    expect(log.lines).toHaveLength(2 * EMAIL_THROTTLE.maxFailures + 2);
    log.advance(61_000);
    await log.service.signIn({ email: "otra.mas@example.test", password: WRONG }, request());
    expect(log.named("security_log.summary")).toEqual([
      expect.objectContaining({ event: "auth.sign_in_blocked", suppressed: blocked - 1 }),
    ]);
  });
});
