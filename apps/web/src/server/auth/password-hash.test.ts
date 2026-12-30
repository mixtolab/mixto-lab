/**
 * Tests of the password transformer (ADR 0096), with the app's cost. They show two points of another
 * change: the new hash uses the OWASP cost and keeps its parameters, and a hash with the previous
 * parameters (N = 16384, r = 16, p = 1) still signs in and asks to be redone. The passwords are made
 * up.
 */
import { scryptSync } from "node:crypto";
import { hashPassword as libraryHash } from "better-auth/crypto";
import { describe, expect, it } from "vitest";
import { scryptWork } from "./password-cost";
import {
  createPasswordHasher,
  createTurns,
  type Derive,
  deriveWithScrypt,
  hashPassword,
  needsRehash,
  PASSWORD_QUEUE_MAX,
  PASSWORD_TURNS,
  SCRYPT_COST,
  verifyPassword,
} from "./password-hash";
import { CHEAP_COST } from "./testing/cheap-password-hash";
import { isRealCostWork, realCostWatch } from "./testing/real-cost";

/**
 * Hashes the library left with its previous format, generated on 21-Nov-2026 with
 * `better-auth/crypto` 1.7.25. They go written as is: if the old format were read wrong (the salt
 * as bytes and not as text, another length, without NFKC), these tests fail even if the new code is
 * consistent with itself.
 */
const LEGACY = {
  ascii: {
    password: "clave de antes, de 2026",
    hash: "bb90d94a27afc347d2b70c37336b43bd:63877dbb78b65caf76fa6211c815825d02f0c18ec7499ce327493dda564a2bc42deeeb8b149c671d42a00a1ce20cd2b0f1bb109f803170789eac51bc05fd78e7",
  },
  // Wide letters and a ligature: NFKC turns them into "Clave fijada añeja".
  unicode: {
    password: "Ｃｌａｖｅ ﬁjada añeja",
    hash: "6e4c1a3378f3df28e12d367ab0cc4548:4a8b235c4f18ea6ef764d3240f7c09d7b1b8643401683d651c0ccb7952037d1a00f41b97b53a6d4097e07f816186df11864a07a19e8077d2c696f8e753ca0eec",
  },
};

const PASSWORD = "una frase inventada para el hash 7";

type Call = { N: number; r: number; p: number; keyBytes: number };

/** The work of one transformation (N·r·p) and that of a comparison today. */
const workOf = (calls: Call[]) => calls.reduce((sum, c) => sum + c.N * c.r * c.p, 0);
const TODAY_WORK = 131_072 * 8;

/**
 * A transformer that notes with which parameters it transforms each time, and how many
 * transformations it got to have in progress at once.
 */
function counting() {
  const calls: Call[] = [];
  const running = { now: 0, most: 0 };
  const derive: Derive = async (password, salt, params) => {
    calls.push(params);
    running.now += 1;
    running.most = Math.max(running.most, running.now);
    try {
      return await deriveWithScrypt(password, salt, params);
    } finally {
      running.now -= 1;
    }
  };
  return { calls, running, hasher: createPasswordHasher(SCRYPT_COST, derive) };
}

/**
 * A transformer the test unblocks by hand: each transformation stays in progress until released
 * (`release`) or made to fail (`fail`). `until` waits until transformation number `n` has arrived:
 * the fact, not the clock.
 */
function manual() {
  const calls: {
    salt: Buffer | string;
    params: Call;
    release: () => void;
    fail: (error: Error) => void;
  }[] = [];
  const heard: (() => void)[] = [];
  const derive: Derive = (_password, salt, params) =>
    new Promise((resolve, reject) => {
      calls.push({
        salt,
        params,
        release: () => resolve(Buffer.alloc(params.keyBytes)),
        fail: reject,
      });
      heard.shift()?.();
    });
  const until = async (n: number) => {
    while (calls.length < n) await new Promise<void>((resolve) => heard.push(resolve));
  };
  return { calls, derive, until };
}

/** A well-formed hash of today, of any password: 16 bytes of salt and 32 of result. */
const TODAY_SALT = Buffer.alloc(16, 7);
const TODAY_STORED = `$scrypt$ln=17,r=8,p=1$${TODAY_SALT.toString("base64").replace(/=+$/, "")}$${"B".repeat(43)}`;

describe("el hash nuevo", { timeout: 30_000 }, () => {
  it("usa el costo de OWASP (N = 2^17, r = 8, p = 1) y lo guarda junto al hash", async () => {
    expect(SCRYPT_COST).toEqual({ ln: 17, r: 8, p: 1 });
    const stored = await hashPassword(PASSWORD);
    const match = /^\$scrypt\$ln=17,r=8,p=1\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(stored);
    expect(match).not.toBeNull();
    // 16 bytes of salt and 32 of result.
    expect(Buffer.from(match?.[1] ?? "", "base64")).toHaveLength(16);
    expect(Buffer.from(match?.[2] ?? "", "base64")).toHaveLength(32);
    expect(needsRehash(stored)).toBe(false);
  });

  it("entra con la contraseña y no con otra; la sal cambia en cada hash", async () => {
    const one = await hashPassword(PASSWORD);
    const two = await hashPassword(PASSWORD);
    expect(one).not.toBe(two);
    expect(await verifyPassword(one, PASSWORD)).toBe(true);
    expect(await verifyPassword(two, PASSWORD)).toBe(true);
    expect(await verifyPassword(one, `${PASSWORD} `)).toBe(false);
    expect(await verifyPassword(one, "")).toBe(false);
  });

  it("los parámetros salen de lo guardado: un costo distinto entra y pide rehacerse", async () => {
    // What a version with another cost (lower or higher than today's) would leave.
    const older = await createPasswordHasher({ ln: 15, r: 8, p: 1 }).hashPassword(PASSWORD);
    expect(older.startsWith("$scrypt$ln=15,r=8,p=1$")).toBe(true);
    expect(await verifyPassword(older, PASSWORD)).toBe(true);
    expect(await verifyPassword(older, "otra cosa")).toBe(false);
    expect(needsRehash(older)).toBe(true);
  });

  it("compara con NFKC: la misma contraseña con otro teclado entra", async () => {
    const stored = await hashPassword("Ｃｌａｖｅ ﬁjada añeja");
    expect(await verifyPassword(stored, "Clave fijada añeja")).toBe(true);
  });
});

describe("el hash viejo, con los parámetros de antes", { timeout: 30_000 }, () => {
  it("entra con la contraseña y no con otra, y pide rehacerse", async () => {
    for (const { password, hash } of Object.values(LEGACY)) {
      expect(await verifyPassword(hash, password)).toBe(true);
      expect(await verifyPassword(hash, `${password}x`)).toBe(false);
      expect(needsRehash(hash)).toBe(true);
    }
    // The wide-letter one also signs in written with common letters: the old format used NFKC.
    expect(await verifyPassword(LEGACY.unicode.hash, "Clave fijada añeja")).toBe(true);
  });

  it("entra uno recién hecho por la librería", async () => {
    const stored = await libraryHash(PASSWORD);
    expect(stored).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await verifyPassword(stored, PASSWORD)).toBe(true);
    expect(needsRehash(stored)).toBe(true);
  });

  it("comparar uno viejo hace el trabajo de uno de hoy, una transformación tras otra", async () => {
    const { calls, running, hasher } = counting();
    expect(await hasher.verifyPassword(LEGACY.ascii.hash, "no es la clave")).toBe(false);
    // The old one does a quarter; what is missing (6 of 8) is transformed next.
    expect(calls).toEqual([
      { N: 16_384, r: 16, p: 1, keyBytes: 64 },
      { N: 131_072, r: 6, p: 1, keyBytes: 32 },
    ]);
    expect(workOf(calls)).toBe(TODAY_WORK);
    // Not at once: with two in progress it would take what one of today's takes only if there is
    // another free thread.
    expect(running.most).toBe(1);
    // And it does not answer with the second step still in progress.
    expect(running.now).toBe(0);
  });
});

describe("toda comparación hace el trabajo de una de hoy (SA-05)", { timeout: 30_000 }, () => {
  it("uno de hoy con menos costo se completa hasta el de hoy", async () => {
    // What stays saved the day `SCRYPT_COST` goes up, until its owner signs in.
    const older = await createPasswordHasher({ ln: 15, r: 8, p: 1 }).hashPassword(PASSWORD);
    const { calls, running, hasher } = counting();
    expect(await hasher.verifyPassword(older, "no es la clave")).toBe(false);
    expect(calls).toEqual([
      { N: 32_768, r: 8, p: 1, keyBytes: 32 },
      { N: 131_072, r: 6, p: 1, keyBytes: 32 },
    ]);
    expect(workOf(calls)).toBe(TODAY_WORK);
    expect(running.most).toBe(1);
  });

  it("lo guardado, sea lo que sea, y entre o no: el mismo trabajo y de a una", async () => {
    const stored = {
      "de hoy": await hashPassword(PASSWORD),
      "de hoy con la mitad del costo": await createPasswordHasher({
        ln: 16,
        r: 8,
        p: 1,
      }).hashPassword(PASSWORD),
      "de hoy con la cuarta parte": await createPasswordHasher({ ln: 15, r: 8, p: 1 }).hashPassword(
        PASSWORD,
      ),
      viejo: await libraryHash(PASSWORD),
      "no es un hash": "texto suelto",
    };
    for (const [what, hash] of Object.entries(stored)) {
      for (const typed of [PASSWORD, "no es la clave"]) {
        const { calls, running, hasher } = counting();
        const enters = await hasher.verifyPassword(hash, typed);
        expect(enters, what).toBe(typed === PASSWORD && what !== "no es un hash");
        expect(workOf(calls), what).toBe(TODAY_WORK);
        expect(running.most, what).toBe(1);
        expect(running.now, what).toBe(0);
      }
    }
  });

  it("si falta poco, el relleno usa parámetros que scrypt acepta y suma lo mismo", async () => {
    // With 7 of 8 done r = 1 is needed, and scrypt does not accept N = 2^17 with r = 1: N = 2^16
    // goes with r = 2.
    const almost = await createPasswordHasher({ ln: 17, r: 7, p: 1 }).hashPassword(PASSWORD);
    const { calls, hasher } = counting();
    expect(await hasher.verifyPassword(almost, PASSWORD)).toBe(true);
    expect(calls).toEqual([
      { N: 131_072, r: 7, p: 1, keyBytes: 32 },
      { N: 65_536, r: 2, p: 1, keyBytes: 32 },
    ]);
    expect(workOf(calls)).toBe(TODAY_WORK);
  });

  it("uno de hoy con el costo de hoy no transforma nada de más", async () => {
    const { calls, hasher } = counting();
    expect(await hasher.verifyPassword(await hashPassword(PASSWORD), PASSWORD)).toBe(true);
    expect(calls).toEqual([{ N: 131_072, r: 8, p: 1, keyBytes: 32 }]);
  });

  it("lo guardado con más costo que el de hoy entra y no se completa con nada", async () => {
    const stronger = await createPasswordHasher({ ln: 18, r: 8, p: 1 }).hashPassword(PASSWORD);
    const { calls, hasher } = counting();
    expect(await hasher.verifyPassword(stronger, PASSWORD)).toBe(true);
    expect(calls).toEqual([{ N: 262_144, r: 8, p: 1, keyBytes: 32 }]);
  });
});

describe("lo que no es un hash", { timeout: 30_000 }, () => {
  it("no entra, no lanza y cuesta lo de una comparación de hoy", async () => {
    const { calls, hasher } = counting();
    for (const stored of [
      "",
      "texto suelto",
      "abc:def",
      "$scrypt$ln=17,r=8,p=1$sal",
      // Out-of-range parameters: the process is not asked for that memory.
      "$scrypt$ln=30,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      // Within the ranges, but with more than 8 times today's work: 16 GiB of memory, or 16 times
      // the time.
      "$scrypt$ln=22,r=32,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "$scrypt$ln=17,r=8,p=16$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      // Within the ranges and the work cap, but scrypt rejects them (N >= 2^(16·r)).
      "$scrypt$ln=17,r=1,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "$scrypt$ln=16,r=1,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA",
    ]) {
      expect(await hasher.verifyPassword(stored, PASSWORD)).toBe(false);
      expect(hasher.needsRehash(stored)).toBe(true);
    }
    expect(calls.every((c) => c.N === 131_072 && c.r === 8 && c.p === 1)).toBe(true);
    expect(calls).toHaveLength(10);
  });
});

describe("los turnos: de a pocas, en fila y sin soltar el turno entre los dos pasos", {
  timeout: 30_000,
}, () => {
  it("nada se mete entre los dos pasos de una comparación", async () => {
    const { calls, derive, until } = manual();
    const hasher = createPasswordHasher(SCRYPT_COST, derive, createTurns(1, PASSWORD_QUEUE_MAX));
    // A comparison arrives against an old hash and, behind, another against one of today.
    const old = hasher.verifyPassword(LEGACY.ascii.hash, "no es la clave");
    const next = hasher.verifyPassword(TODAY_STORED, "no es la clave");
    await until(1);
    // The second waits its turn: it has not transformed anything yet.
    expect(calls.map((call) => call.params.N)).toEqual([16_384]);

    calls[0]?.release();
    await until(2);
    // The second step of the old one goes before the comparison that arrived while the first ran.
    // Without the turn it was left behind, and a burst launched right after gave it away.
    expect(calls[1]?.params).toEqual({ N: 131_072, r: 6, p: 1, keyBytes: 32 });
    expect(calls).toHaveLength(2);

    calls[1]?.release();
    await until(3);
    expect(calls[2]?.params).toEqual({ N: 131_072, r: 8, p: 1, keyBytes: 32 });
    expect(calls[2]?.salt).toEqual(TODAY_SALT);
    calls[2]?.release();
    expect(await old).toBe(false);
    expect(await next).toBe(false);
    expect(calls).toHaveLength(3);
  });

  it("en el proceso no corren más de PASSWORD_TURNS a la vez, sean hashes o comparaciones", async () => {
    expect(PASSWORD_TURNS).toBe(2);
    // Without passing turns, it uses the process ones, like `hashPassword` and `verifyPassword`.
    const { running, hasher } = counting();
    await Promise.all([
      hasher.hashPassword(PASSWORD),
      hasher.verifyPassword(LEGACY.ascii.hash, "no es la clave"),
      hasher.hashPassword(PASSWORD),
      hasher.verifyPassword(TODAY_STORED, "no es la clave"),
      hasher.verifyPassword("texto suelto", "no es la clave"),
      hashPassword(PASSWORD),
    ]);
    expect(running.most).toBe(PASSWORD_TURNS);
    expect(running.now).toBe(0);
  });

  it("la fila es por orden de llegada", async () => {
    const turns = createTurns(1, PASSWORD_QUEUE_MAX);
    const order: string[] = [];
    let open = () => {};
    const closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    const first = turns(async () => {
      await closed;
      order.push("primero");
    });
    const rest = ["segundo", "tercero", "cuarto"].map((name) =>
      turns(async () => {
        order.push(name);
      }),
    );
    open();
    await Promise.all([first, ...rest]);
    expect(order).toEqual(["primero", "segundo", "tercero", "cuarto"]);
  });

  it("el turno se entrega también cuando la transformación falla", async () => {
    const { calls, derive, until } = manual();
    const hasher = createPasswordHasher(SCRYPT_COST, derive, createTurns(1, PASSWORD_QUEUE_MAX));
    const broken = hasher.hashPassword(PASSWORD);
    const next = hasher.hashPassword(PASSWORD);
    await until(1);
    calls[0]?.fail(new Error("scrypt falló en la prueba"));
    await expect(broken).rejects.toThrow("scrypt falló en la prueba");
    // If the turn were lost, the next would never get to transform.
    await until(2);
    calls[1]?.release();
    expect(await next).toMatch(/^\$scrypt\$ln=17,r=8,p=1\$/);
  });
});

describe("el vigía del costo real no queda mudo (ADR 0207)", { timeout: 30_000 }, () => {
  // If the watcher stopped counting (another threshold, another scrypt function, another library),
  // all files would pass green even if they transformed with the app's cost.
  const counted = () => realCostWatch()?.expensive ?? Number.NaN;

  it("cuenta transformar y comparar con el costo de la app", async () => {
    expect(realCostWatch()).not.toBeNull();
    const before = counted();
    const stored = await hashPassword(PASSWORD);
    expect(counted()).toBe(before + 1);
    // Comparing with the old format is two calls, of 1/4 and 3/4 of today's work.
    await verifyPassword(LEGACY.ascii.hash, "no es la clave");
    expect(counted()).toBe(before + 2);
    await verifyPassword(stored, PASSWORD);
    expect(counted()).toBe(before + 3);
  });

  it("ve también scryptSync, con el costo de la app", () => {
    const before = counted();
    const N = 2 ** SCRYPT_COST.ln;
    const { r, p } = SCRYPT_COST;
    scryptSync(PASSWORD, "sal de la prueba", 32, { N, r, p, maxmem: 256 * r * N });
    expect(counted()).toBe(before + 1);
  });

  it("el costo chico queda bajo el umbral, y lo que el vigía cuenta es el costo de la app", () => {
    expect(isRealCostWork(scryptWork(SCRYPT_COST))).toBe(true);
    expect(isRealCostWork(scryptWork(CHEAP_COST))).toBe(false);
  });
});
