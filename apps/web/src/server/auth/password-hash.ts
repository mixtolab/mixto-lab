/**
 * Cómo se guarda una contraseña (ADR 0096). Es el único lugar que la transforma o la compara: la
 * librería de autenticación, crear una cuenta, cambiar la contraseña y usar un enlace pasan por
 * aquí.
 *
 * - **Formato de hoy.** scrypt con el costo que recomienda OWASP (N = 2^17, r = 8, p = 1, unos
 *   128 MiB por intento), una sal al azar de 16 bytes y 32 bytes de resultado. Se guarda en el
 *   formato PHC, con los parámetros a la vista: `$scrypt$ln=17,r=8,p=1$<sal>$<resultado>`, en
 *   base64 sin relleno. Comparar lee los parámetros de lo guardado, así que subir el costo mañana
 *   no exige migrar nada: lo guardado con el costo de antes sigue entrando y se rehace al entrar.
 * - **Formato viejo**, el que dejaba la librería hasta el ADR 0096: `<sal>:<resultado>`, en hex,
 *   con N = 16384, r = 16, p = 1 y 64 bytes, y la sal usada como texto (sus 32 caracteres hex, no
 *   los 16 bytes). Sigue entrando, y `needsRehash` dice que hay que rehacerlo.
 * - Antes de transformarla, la contraseña pasa por NFKC, igual que en el formato viejo: la misma
 *   contraseña escrita con otro teclado da lo mismo.
 * - Toda comparación hace el trabajo de una de hoy, sea cual sea lo guardado: el formato viejo, un
 *   formato de hoy con menos costo o algo que no se reconoce. Lo que le falta a lo guardado se
 *   completa con otra transformación, a continuación (ver `fill`). Si no, el tiempo de la entrada
 *   diría qué correos tienen cuenta: la librería, cuando el correo no existe, transforma la
 *   contraseña con el costo de hoy (SA-05).
 * - Cada transformación o comparación toma un turno y lo tiene hasta terminar (ver `createTurns`).
 *   Hay `PASSWORD_TURNS` turnos por proceso; las demás esperan en fila, en el orden en que
 *   llegaron. Así nada se mete entre los dos pasos de una comparación, y los hilos que no son de
 *   un turno quedan para el resto del proceso.
 * - La fila tiene un largo máximo, `PASSWORD_QUEUE_MAX` (ADR 0133). Lo que llega con la fila
 *   llena se rechaza en el acto con `PasswordQueueFull`, sin transformar nada: nadie espera detrás
 *   de más de `PASSWORD_QUEUE_MAX` otras. Es lo que pasa por omisión; quien ya probó quién es (una
 *   sesión abierta, un enlace, una invitación) puede pedir esperar su turno (`whenFull: "wait"`).
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { brandErrorClass, hasErrorBrand } from "@mixto/core";
import { SCRYPT_COST, type ScryptCost, scryptWork as work } from "./password-cost";

// El costo vive en `password-cost.ts`, que no importa nada (ver allí por qué); aquí se vuelve a
// exportar, y el `vi.mock` del costo chico reemplaza este `SCRYPT_COST`.
export { SCRYPT_COST, type ScryptCost } from "./password-cost";

const SALT_BYTES = 16;
const KEY_BYTES = 32;

/**
 * Lo que se acepta al leer un formato de hoy. Fuera de esto no se compara: unos parámetros
 * absurdos en la base no deben pedirle al proceso gigas de memoria ni minutos de trabajo.
 */
const LIMITS = { ln: [10, 22], r: [1, 32], p: [1, 16] } as const;

/**
 * Tope del trabajo al comparar: 8 veces el de hoy, unos 1 GiB de memoria a lo más. Deja subir el
 * costo más adelante (sube con `SCRYPT_COST`) y corta, por ejemplo, ln = 22 con r = 32, que está
 * dentro de los rangos pero pediría 16 GiB.
 */
const MAX_WORK = 8 * work(SCRYPT_COST);

/** El formato que dejaba la librería: N = 16384, r = 16, p = 1, 64 bytes. */
const LEGACY = { N: 16_384, r: 16, p: 1, keyBytes: 64 } as const;
const LEGACY_FORMAT = /^([0-9a-f]{32}):([0-9a-f]{128})$/;

const CURRENT_FORMAT =
  /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{1,64})\$([A-Za-z0-9+/]{1,128})$/;

/**
 * Cuántas contraseñas se transforman o comparan a la vez en el proceso (propuesta de la revisión,
 * ADR 0096). Cada turno ocupa un hilo de libuv y hasta 128 MiB mientras dura.
 *
 * Son 2 de los 4 hilos que libuv trae de fábrica. Con un turno por hilo, el segundo paso de una
 * comparación encuentra su hilo libre apenas termina el primero, y quedan 2 hilos para lo demás
 * que los usa (leer archivos, resolver nombres). Supone que libuv tiene por lo menos 2 hilos; con
 * `UV_THREADPOOL_SIZE=1` dos turnos se reparten el hilo, y lo que tarda una comparación vuelve a
 * depender, en hasta una transformación, de lo que había guardado. No se pierde nada.
 */
export const PASSWORD_TURNS = 2;

/**
 * Cuántas pueden esperar en la fila del proceso, además de las `PASSWORD_TURNS` que corren (ADR
 * 0133). Pasado esto, una entrada se rechaza en el acto.
 *
 * Tiene que caber lo que una sola dirección puede lanzar a la vez antes de que la frene su límite
 * (`ADDRESS_THROTTLE.maxFailures`, 30, contados antes de comparar): así una dirección sola no llena
 * la fila y deja afuera a las demás (la regla del ADR 0125: ningún cupo compartido cabe en el de
 * una sola fuente). Lo exige una prueba. Con el costo de hoy una entrada tarda unos 270 ms; con 2
 * turnos, la última de la fila espera 16 rondas, unos 4,6 s.
 */
export const PASSWORD_QUEUE_MAX = 32;

/** La marca de un `PasswordQueueFull`, la misma en cada copia de este módulo (ver `AppError`). */
const QUEUE_FULL_BRAND = Symbol.for("mixto.auth.PasswordQueueFull");

/**
 * La fila estaba llena: no se transformó ni se comparó nada.
 *
 * Se reconoce por su marca y no por la identidad de la clase. La fila es una sola por proceso (la
 * de la copia de este módulo que se cargó primero), pero la app carga este módulo más de una vez:
 * el paso previo, las pantallas y las rutas traen cada una su copia. El rechazo lo lanza la copia
 * dueña de la fila y lo atrapa la que armó la entrada, que puede ser otra. Sin la marca, esa otra
 * no lo reconocería: la entrada terminaría en un error sin atrapar y el intento quedaría contado.
 */
export class PasswordQueueFull extends Error {
  /**
   * `instanceof PasswordQueueFull` mira la marca, así vale entre copias del módulo. La clase no tiene
   * hijas: una hija heredaría esta misma pregunta y tendría que declarar su propia marca.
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
 * Qué hacer si la fila está llena: rechazar (`"reject"`, lo de siempre) o esperar el turno igual
 * (`"wait"`), solo para quien ya probó quién es por otro lado.
 */
export interface TurnOptions {
  whenFull?: "reject" | "wait";
}

/**
 * Corre algo dentro de un turno: espera el suyo, corre y lo entrega al que sigue. Con la fila
 * llena rechaza con `PasswordQueueFull` sin correr nada, salvo que se pida esperar.
 */
export type Turns = <T>(run: () => Promise<T>, options?: TurnOptions) => Promise<T>;

/**
 * Turnos en fila. A lo más `limit` corren a la vez; los demás esperan en el orden en que llegaron,
 * y quien termina le entrega su turno al primero de la fila (nadie se cuela). El turno se entrega
 * también si lo que corría falló. En la fila esperan a lo más `maxWaiting`: mirar el largo y
 * ponerse en la fila pasan en el mismo paso, sin nada entre medio, así que lo que llega a la vez
 * no la pasa de largo.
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

// Igual que la base y la sesión: una sola fila por proceso, también cuando el módulo se carga más
// de una vez.
const holder = globalThis as typeof globalThis & { __mixtoPasswordTurns?: Turns };

function processTurns(): Turns {
  holder.__mixtoPasswordTurns ??= createTurns(PASSWORD_TURNS, PASSWORD_QUEUE_MAX);
  return holder.__mixtoPasswordTurns;
}

/** Transforma con scrypt. Es la pieza que las pruebas cuentan; todo lo demás llama a esta. */
export type Derive = (
  password: string,
  salt: Buffer | string,
  params: { N: number; r: number; p: number; keyBytes: number },
) => Promise<Buffer>;

export const deriveWithScrypt: Derive = (password, salt, { N, r, p, keyBytes }) =>
  new Promise((resolve, reject) => {
    // scrypt pide 128·r·(N + p + 2) bytes; Node corta en 32 MiB si no se le dice otra cosa.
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

/** Lee lo guardado. Nulo si no es ninguno de los dos formatos o trae parámetros fuera de rango. */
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
   * Transforma una contraseña nueva con el costo de hoy, con su sal y sus parámetros. Con la fila
   * llena lanza `PasswordQueueFull`, salvo `whenFull: "wait"`.
   */
  hashPassword(password: string, options?: TurnOptions): Promise<string>;
  /**
   * Dice si la contraseña es la guardada, en cualquiera de los dos formatos. Con la fila llena
   * lanza `PasswordQueueFull`, salvo `whenFull: "wait"`; nada más la hace lanzar.
   */
  verifyPassword(stored: string, password: string, options?: TurnOptions): Promise<boolean>;
  /** Dice si lo guardado no está en el formato de hoy con el costo de hoy: hay que rehacerlo. */
  needsRehash(stored: string): boolean;
}

/**
 * Arma el transformador con un costo. La app usa el de `SCRYPT_COST`; las pruebas que cuentan
 * intentos, uno menor (`./testing/cheap-password-hash`), con el mismo código. Todos comparten los
 * turnos del proceso, salvo que se les pasen otros.
 */
export function createPasswordHasher(
  cost: ScryptCost = SCRYPT_COST,
  derive: Derive = deriveWithScrypt,
  turns: Turns = processTurns(),
): PasswordHasher {
  const current = scryptParams(cost, KEY_BYTES);
  const today = work(cost);

  /**
   * Completa el trabajo de una comparación de hoy. `done` es el trabajo (N·r·p) que ya se hizo con
   * lo guardado; lo que falta se transforma con el N y el p de hoy y un r más chico, y se descarta.
   * Con el formato viejo, que hace la cuarta parte, el r es 6 de 8.
   *
   * Va después de la comparación y no a la vez, dentro del mismo turno. Así cada comparación
   * ocupa un solo hilo y suma el mismo trabajo que una de hoy, y ninguna otra transformación se le
   * mete entre los dos pasos. Las dos cosas hacen falta:
   * - a la vez, un formato viejo hacía 1,25 veces el trabajo en dos hilos, y tardaba lo mismo solo
   *   si había un hilo libre;
   * - a continuación pero sin turno, el segundo paso quedaba detrás de todo lo que hubiera llegado
   *   mientras corría el primero, y una ráfaga lanzada justo después lo delataba.
   *
   * El r se redondea hacia arriba: nunca se hace menos trabajo que hoy. Lo guardado con más
   * trabajo que el de hoy no se completa con nada.
   *
   * scrypt solo acepta N menor que 2^(16·r). Si falta poco y el r sale tan chico que el N de hoy
   * no cabe, se baja N a la mitad y se dobla r: es el mismo trabajo, y el relleno nunca lanza por
   * sus parámetros.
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
        // Entre o no entre: lo que tarda no dice con qué costo estaba guardada.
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
