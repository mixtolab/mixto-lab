/**
 * How a password is stored (ADR 0096). It is the only place that transforms or compares it: the
 * authentication library, creating an account, changing the password and using a link go through
 * here.
 *
 * - **Today's format.** scrypt with the cost OWASP recommends (N = 2^17, r = 8, p = 1, about 128
 *   MiB per attempt), a random 16-byte salt and a 32-byte result. It is stored in the PHC format,
 *   with the parameters in sight: `$scrypt$ln=17,r=8,p=1$<salt>$<result>`, in base64 without
 *   padding. Comparing reads the parameters of what is stored, so raising the cost tomorrow does
 *   not require migrating anything: what is stored with the earlier cost still gets in and is
 *   redone on signing in.
 * - **Old format**, the one the library left until ADR 0096: `<salt>:<result>`, in hex, with N =
 *   16384, r = 16, p = 1 and 64 bytes, and the salt used as text (its 32 hex characters, not the 16
 *   bytes). It still gets in, and `needsRehash` says it has to be redone.
 * - Before transforming it, the password goes through NFKC, the same as in the old format: the same
 *   password typed with another keyboard gives the same.
 * - Every comparison does the work of one of today, whatever is stored: the old format, a today's
 *   format with less cost or something not recognized. What the stored one lacks is completed with
 *   another transformation, right after (see `fill`). If not, the sign-in time would say which
 *   emails have an account: the library, when the email does not exist, transforms the password
 *   with today's cost (SA-05).
 * - Each transformation or comparison takes a turn and holds it until it finishes (see
 *   `createTurns`). There are `PASSWORD_TURNS` turns per process; the others wait in a queue, in
 *   the order they arrived. That way nothing gets in between the two steps of a comparison, and the
 *   threads not of a turn are left for the rest of the process.
 * - The queue has a maximum length, `PASSWORD_QUEUE_MAX` (ADR 0133). What arrives with the queue
 *   full is rejected right away with `PasswordQueueFull`, without transforming anything: nobody
 *   waits behind more than `PASSWORD_QUEUE_MAX` others. That is what happens by default; whoever
 *   already proved who they are (an open session, a link, an invitation) may ask to wait their turn
 *   (`whenFull: "wait"`).
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { brandErrorClass, hasErrorBrand } from "@mixto/core";
import { SCRYPT_COST, type ScryptCost, scryptWork as work } from "./password-cost";

// The cost lives in `password-cost.ts`, which imports nothing (see there why); here it is exported
// again, and the `vi.mock` of the small cost replaces this `SCRYPT_COST`.
export { SCRYPT_COST, type ScryptCost } from "./password-cost";

const SALT_BYTES = 16;
const KEY_BYTES = 32;

/**
 * What is accepted on reading a today's format. Outside this it is not compared: absurd parameters
 * in the database must not ask the process for gigabytes of memory or minutes of work.
 */
const LIMITS = { ln: [10, 22], r: [1, 32], p: [1, 16] } as const;

/**
 * Cap of the work on comparing: 8 times today's, about 1 GiB of memory at most. It lets the cost be
 * raised later (it rises with `SCRYPT_COST`) and cuts, for example, ln = 22 with r = 32, which is
 * within the ranges but would ask for 16 GiB.
 */
const MAX_WORK = 8 * work(SCRYPT_COST);

/** The format the library left: N = 16384, r = 16, p = 1, 64 bytes. */
const LEGACY = { N: 16_384, r: 16, p: 1, keyBytes: 64 } as const;
const LEGACY_FORMAT = /^([0-9a-f]{32}):([0-9a-f]{128})$/;

const CURRENT_FORMAT =
  /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{1,64})\$([A-Za-z0-9+/]{1,128})$/;

/**
 * How many passwords are transformed or compared at once in the process (proposal of the review,
 * ADR 0096). Each turn takes a libuv thread and up to 128 MiB while it lasts.
 *
 * They are 2 of the 4 threads libuv brings from the factory. With one turn per thread, the second
 * step of a comparison finds its thread free as soon as the first ends, and 2 threads are left for
 * the other things that use them (reading files, resolving names). It assumes libuv has at least 2
 * threads; with `UV_THREADPOOL_SIZE=1` two turns share the thread, and what a comparison takes
 * depends again, by up to one transformation, on what was stored. Nothing is lost.
 */
export const PASSWORD_TURNS = 2;

/**
 * How many can wait in the process queue, besides the `PASSWORD_TURNS` running (ADR 0133). Past
 * this, a sign-in is rejected right away.
 *
 * It has to fit what a single address can throw at once before its limit slows it
 * (`ADDRESS_THROTTLE.maxFailures`, 30, counted before comparing): that way a single address does
 * not fill the queue and leave the others out (the rule of ADR 0125: no shared quota fits within
 * that of a single source). A test demands it. With today's cost a sign-in takes about 270 ms; with
 * 2 turns, the last one of the queue waits 16 rounds, about 4.6 s.
 */
export const PASSWORD_QUEUE_MAX = 32;

/** The brand of a `PasswordQueueFull`, the same in every copy of this module (see `AppError`). */
const QUEUE_FULL_BRAND = Symbol.for("mixto.auth.PasswordQueueFull");

/**
 * The queue was full: nothing was transformed or compared.
 *
 * It is recognized by its brand and not by the identity of the class. There is a single queue per
 * process (that of the copy of this module that loaded first), but the app loads this module more
 * than once: the pre-step, the screens and the routes each bring their copy. The copy that owns the
 * queue throws the rejection and the one that built the sign-in catches it, which may be another.
 * Without the brand, that other one would not recognize it: the sign-in would end in an uncaught
 * error and the attempt would stay counted.
 */
export class PasswordQueueFull extends Error {
  /**
   * `instanceof PasswordQueueFull` looks at the brand, so it holds between copies of the module. The
   * class has no children: a child would inherit this same question and would have to declare its own
   * brand.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return hasErrorBrand(value, QUEUE_FULL_BRAND);
  }

  constructor() {
    super("the password queue of this process is full");
    this.name = "PasswordQueueFull";
  }
}

brandErrorClass(PasswordQueueFull.prototype, QUEUE_FULL_BRAND);

/**
 * What to do if the queue is full: reject (`"reject"`, the usual) or wait for the turn anyway
 * (`"wait"`), only for whoever already proved who they are by another way.
 */
export interface TurnOptions {
  whenFull?: "reject" | "wait";
}

/**
 * Runs something inside a turn: waits for its own, runs and hands it to the next one. With the
 * queue full it rejects with `PasswordQueueFull` without running anything, unless asked to wait.
 */
export type Turns = <T>(run: () => Promise<T>, options?: TurnOptions) => Promise<T>;

/**
 * Turns in a queue. At most `limit` run at once; the others wait in the order they arrived, and
 * whoever finishes hands their turn to the first of the queue (nobody cuts in). The turn is handed
 * over also if what was running failed. At most `maxWaiting` wait in the queue: looking at the
 * length and joining the queue happen in the same step, with nothing in between, so what arrives at
 * once does not go past it.
 */
export function createTurns(limit: number, maxWaiting: number): Turns {
  let free = limit;
  const waiting: (() => void)[] = [];
  return async (run, options = {}) => {
    if (free > 0) free -= 1;
    else if (waiting.length >= maxWaiting && options.whenFull !== "wait") {
      throw new PasswordQueueFull();
    } else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

// The same as the database and the session: a single queue per process, also when the module is
// loaded more than once.
const holder = globalThis as typeof globalThis & { __mixtoPasswordTurns?: Turns };

function processTurns(): Turns {
  holder.__mixtoPasswordTurns ??= createTurns(PASSWORD_TURNS, PASSWORD_QUEUE_MAX);
  return holder.__mixtoPasswordTurns;
}

/** Transforms with scrypt. It is the piece the tests count; everything else calls this one. */
export type Derive = (
  password: string,
  salt: Buffer | string,
  params: { N: number; r: number; p: number; keyBytes: number },
) => Promise<Buffer>;

export const deriveWithScrypt: Derive = (password, salt, { N, r, p, keyBytes }) =>
  new Promise((resolve, reject) => {
    // scrypt asks for 128·r·(N + p + 2) bytes; Node cuts at 32 MiB if not told otherwise.
    const maxmem = 128 * r * (N + p + 2) + 1024 * 1024;
    scrypt(password.normalize("NFKC"), salt, keyBytes, { N, r, p, maxmem }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });

const toBase64 = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");

interface Parsed {
  kind: "current";
  cost: ScryptCost;
  salt: Buffer;
  key: Buffer;
}

interface ParsedLegacy {
  kind: "legacy";
  salt: string;
  key: Buffer;
}

function within(value: number, [min, max]: readonly [number, number]): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Reads what is stored. Null if it is neither of the two formats or brings parameters out of range.
 */
function parse(stored: string): Parsed | ParsedLegacy | null {
  const legacy = LEGACY_FORMAT.exec(stored);
  if (legacy?.[1] && legacy[2]) {
    return { kind: "legacy", salt: legacy[1], key: Buffer.from(legacy[2], "hex") };
  }
  const current = CURRENT_FORMAT.exec(stored);
  if (!current?.[4] || !current[5]) return null;
  const cost = { ln: Number(current[1]), r: Number(current[2]), p: Number(current[3]) };
  if (!within(cost.ln, LIMITS.ln) || !within(cost.r, LIMITS.r) || !within(cost.p, LIMITS.p)) {
    return null;
  }
  if (work(cost) > MAX_WORK) return null;
  // scrypt requires N < 2^(128·r/8). Without this line, `ln=17,r=1` throws instead of returning false.
  if (cost.ln >= 16 * cost.r) return null;
  const salt = Buffer.from(current[4], "base64");
  const key = Buffer.from(current[5], "base64");
  if (salt.length < SALT_BYTES || key.length < KEY_BYTES) return null;
  return { kind: "current", cost, salt, key };
}

const scryptParams = (cost: ScryptCost, keyBytes: number) => ({
  N: 2 ** cost.ln,
  r: cost.r,
  p: cost.p,
  keyBytes,
});

const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

export interface PasswordHasher {
  /**
   * Transforms a new password with today's cost, with its salt and its parameters. With the queue
   * full it throws `PasswordQueueFull`, unless `whenFull: "wait"`.
   */
  hashPassword(password: string, options?: TurnOptions): Promise<string>;
  /**
   * Says whether the password is the stored one, in either of the two formats. With the queue full
   * it throws `PasswordQueueFull`, unless `whenFull: "wait"`; nothing else makes it throw.
   */
  verifyPassword(stored: string, password: string, options?: TurnOptions): Promise<boolean>;
  /**
   * Says whether what is stored is not in today's format with today's cost: it has to be redone.
   */
  needsRehash(stored: string): boolean;
}

/**
 * Builds the transformer with a cost. The app uses that of `SCRYPT_COST`; tests that count
 * attempts, a smaller one (`./testing/cheap-password-hash`), with the same code. All share the
 * process turns, unless others are passed.
 */
export function createPasswordHasher(
  cost: ScryptCost = SCRYPT_COST,
  derive: Derive = deriveWithScrypt,
  turns: Turns = processTurns(),
): PasswordHasher {
  const current = scryptParams(cost, KEY_BYTES);
  const today = work(cost);

  /**
   * Completes the work of a today's comparison. `done` is the work (N·r·p) already done with what
   * is stored; what is missing is transformed with today's N and p and a smaller r, and discarded.
   * With the old format, which does a quarter, r is 6 of 8.
   *
   * It goes after the comparison and not at the same time, inside the same turn. That way each
   * comparison takes a single thread and adds the same work as one of today, and no other
   * transformation gets in between the two steps. Both things are needed:
   * - at the same time, an old format did 1.25 times the work on two threads, and took the same
   *   only if there was a free thread;
   * - right after but without a turn, the second step was left behind everything that had arrived
   *   while the first ran, and a burst launched right after gave it away.
   *
   * r is rounded up: less work than today is never done. What is stored with more work than today's
   * is not completed with anything.
   *
   * scrypt only accepts N smaller than 2^(16·r). If little is missing and r comes out so small that
   * today's N does not fit, N is halved and r is doubled: it is the same work, and the filler never
   * throws because of its parameters.
   */
  const fill = async (password: string, done: number): Promise<void> => {
    let { N } = current;
    let r = Math.ceil((today - done) / (N * current.p));
    if (r < 1) return;
    while (N >= 2 ** (16 * r)) {
      N /= 2;
      r *= 2;
    }
    await derive(password, randomBytes(SALT_BYTES), { ...current, N, r });
  };

  return {
    hashPassword(password, options) {
      return turns(async () => {
        const salt = randomBytes(SALT_BYTES);
        const key = await derive(password, salt, current);
        return `$scrypt$ln=${cost.ln},r=${cost.r},p=${cost.p}$${toBase64(salt)}$${toBase64(key)}`;
      }, options);
    },

    verifyPassword(stored, password, options) {
      return turns(async () => {
        const parsed = parse(stored);
        if (!parsed) {
          await fill(password, 0);
          return false;
        }
        const params =
          parsed.kind === "current" ? scryptParams(parsed.cost, parsed.key.length) : LEGACY;
        const key = await derive(password, parsed.salt, params);
        // Whether it gets in or not: how long it takes does not say with what cost it was stored.
        await fill(password, params.N * params.r * params.p);
        return sameBytes(key, parsed.key);
      }, options);
    },

    needsRehash(stored) {
      const parsed = parse(stored);
      return (
        parsed?.kind !== "current" ||
        parsed.cost.ln !== cost.ln ||
        parsed.cost.r !== cost.r ||
        parsed.cost.p !== cost.p ||
        parsed.salt.length !== SALT_BYTES ||
        parsed.key.length !== KEY_BYTES
      );
    },
  };
}

const hasher = createPasswordHasher();

export const hashPassword = (password: string, options?: TurnOptions): Promise<string> =>
  hasher.hashPassword(password, options);

export const verifyPassword = (
  stored: string,
  password: string,
  options?: TurnOptions,
): Promise<boolean> => hasher.verifyPassword(stored, password, options);

export const needsRehash = (stored: string): boolean => hasher.needsRehash(stored);
