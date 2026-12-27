/**
 * La consola del proceso pasa por el registro (ADR 0123). Cada prueba usa una consola de Node
 * de verdad (`new Console`) que escribe en dos salidas que la prueba lee: así se ve lo que de
 * verdad se imprime, no solo que el método se cambió.
 */
import { Console } from "node:console";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { redact, routeConsoleThroughLog } from "./log";

// Todo inventado.
const TOKEN = "token-de-sesion-inventado-4201";
const PASSWORD = "clave-inventada-4202";
const KEY = "llave-inventada-4203";
const SECRETS = [TOKEN, PASSWORD, KEY];

interface Captured {
  target: Console;
  /** Las líneas de la salida estándar y de la de error, en el orden en que salieron. */
  out(): string[];
  err(): string[];
  restore(): void;
}

const opened: Captured[] = [];

afterEach(() => {
  for (const captured of opened.splice(0)) captured.restore();
});

function sink(into: string[]): Writable {
  return new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      into.push(String(chunk));
      done();
    },
  });
}

function lines(chunks: string[]): string[] {
  return chunks
    .join("")
    .split("\n")
    .filter((line) => line !== "");
}

/** Una consola de Node con sus dos salidas a la vista, ya cambiada (o no, con `route: false`). */
function captured(options: { route?: boolean; before?: (target: Console) => void } = {}): Captured {
  const out: string[] = [];
  const err: string[] = [];
  const target = new Console({ stdout: sink(out), stderr: sink(err) });
  options.before?.(target);
  const restore = options.route === false ? () => {} : routeConsoleThroughLog(target);
  const result = { target, out: () => lines(out), err: () => lines(err), restore };
  opened.push(result);
  return result;
}

/** Cada línea tiene que ser una línea del registro: JSON, sin sangría. */
function parsed(raw: string[]): Record<string, unknown>[] {
  return raw.map((line) => {
    expect(line.startsWith("{"), line).toBe(true);
    return JSON.parse(line) as Record<string, unknown>;
  });
}

/** La forma del error de consulta de la capa de datos: los valores en el mensaje y en `params`. */
function failedQuery(): Error {
  const query = 'update "account" set "password" = $1 where "user_id" = $2 and "key" = $3';
  const params = [PASSWORD, TOKEN, KEY];
  const cause = Object.assign(new Error("canceling statement due to statement timeout"), {
    name: "error",
    severity: "ERROR",
    code: "57014",
  });
  return Object.assign(new Error(`Failed query: ${query}\nparams: ${params}`, { cause }), {
    query,
    params,
  });
}

function expectNoSecrets(raw: string[]): void {
  const all = raw.join("\n");
  for (const secret of SECRETS) expect(all).not.toContain(secret);
  expect(all).not.toContain("params");
}

describe("la consola pasa por el registro", () => {
  it("log, info, debug y dirxml: una línea por llamada, a la salida estándar, con su nivel", () => {
    const c = captured();
    c.target.log("hola %s, son %d", "mundo", 3, { password: PASSWORD, n: 1 });
    c.target.info("información");
    c.target.debug("detalle", { token: TOKEN });
    c.target.dirxml({ apiKey: KEY });
    const out = parsed(c.out());
    expect(c.err()).toEqual([]);
    expect(out).toMatchObject([
      {
        level: "info",
        msg: "console.log",
        text: "hola mundo, son 3",
        args: [{ password: "[redacted]", n: 1 }],
      },
      { level: "info", msg: "console.info", text: "información" },
      { level: "debug", msg: "console.debug", text: "detalle", args: [{ token: "[redacted]" }] },
      { level: "info", msg: "console.dirxml", args: [{ apiKey: "[redacted]" }] },
    ]);
    expectNoSecrets(c.out());
  });

  it("warn y error: a la salida de error; un error de consulta sale sin sus valores", () => {
    const c = captured();
    c.target.warn("cuidado", `password=${PASSWORD}`);
    // Así imprime Next un error que nadie atrapó: una marca y el error tal cual.
    c.target.error("⨯", failedQuery());
    expect(c.out()).toEqual([]);
    const err = parsed(c.err());
    expect(err).toMatchObject([
      { level: "warn", msg: "console.warn", text: "cuidado password=[redacted]" },
      {
        level: "error",
        msg: "console.error",
        text: "⨯",
        args: [
          {
            message: expect.stringMatching(/^Failed query: update "account" set /),
            cause: { code: "57014", message: "canceling statement due to statement timeout" },
          },
        ],
      },
    ]);
    expectNoSecrets(c.err());
  });

  it("un error en una marca de formato tampoco se vuelve texto", () => {
    const c = captured();
    c.target.error("falló: %s", failedQuery());
    const [line] = parsed(c.err());
    expect(line).toMatchObject({ text: "falló: %s", args: [{ name: "Error" }] });
    expectNoSecrets(c.err());
  });

  it("dir y table tapan los valores que muestran", () => {
    const c = captured();
    c.target.dir({ token: TOKEN, nivel: 2 }, { depth: 0 });
    c.target.table([{ usuario: "persona", password: PASSWORD }], ["usuario"]);
    expect(parsed(c.out())).toMatchObject([
      { msg: "console.dir", args: [{ token: "[redacted]", nivel: 2 }] },
      { msg: "console.table", args: [[{ usuario: "persona", password: "[redacted]" }]] },
    ]);
    expectNoSecrets(c.out());
  });

  it("trace lleva los pasos de su traza, a la salida de error", () => {
    const c = captured();
    c.target.trace("por aquí", failedQuery());
    const [line] = parsed(c.err());
    expect(line).toMatchObject({ level: "warn", msg: "console.trace", text: "por aquí" });
    expect(String(line?.stack)).toContain("    at ");
    expect(String(line?.stack)).toContain("log-console.test.ts");
    expectNoSecrets(c.err());
  });

  it("assert escribe solo si su primer argumento es falso", () => {
    const c = captured();
    c.target.assert(true, "no se escribe", TOKEN);
    c.target.assert(1 > 2, "no se cumplió con %s", "la condición", failedQuery());
    c.target.assert(false);
    expect(parsed(c.err())).toMatchObject([
      {
        level: "error",
        msg: "console.assert",
        text: "Assertion failed: no se cumplió con la condición",
        args: [{ name: "Error" }],
      },
      { msg: "console.assert", text: "Assertion failed" },
    ]);
    expect(c.err()).toHaveLength(2);
    expectNoSecrets(c.err());
  });

  it("group no corre la sangría: ninguna línea empieza con espacios", () => {
    const c = captured();
    c.target.group("grupo");
    c.target.log("adentro");
    c.target.groupCollapsed();
    c.target.log("más adentro");
    c.target.groupEnd();
    c.target.groupEnd();
    c.target.log("afuera");
    expect(parsed(c.out())).toMatchObject([
      { msg: "console.group", text: "grupo" },
      { msg: "console.log", text: "adentro" },
      { msg: "console.log", text: "más adentro" },
      { msg: "console.log", text: "afuera" },
    ]);
  });

  it("count, time, timeLog y timeEnd siguen andando, y sus datos salen tapados", () => {
    const c = captured();
    c.target.count("vueltas");
    c.target.count("vueltas");
    c.target.countReset("vueltas");
    c.target.count("vueltas");
    c.target.time("tarea");
    c.target.timeLog("tarea", { token: TOKEN });
    c.target.timeEnd("tarea");
    const out = parsed(c.out());
    expect(out.map((line) => line.text)).toEqual([
      "vueltas: 1",
      "vueltas: 2",
      "vueltas: 1",
      expect.stringMatching(/^tarea: \d/),
      expect.stringMatching(/^tarea: \d/),
    ]);
    expect(out[3]).toMatchObject({ args: [{ token: "[redacted]" }] });
    expectNoSecrets(c.out());
  });

  it("los métodos que no imprimen valores quedan como estaban", () => {
    const plain = new Console({ stdout: sink([]), stderr: sink([]) });
    const c = captured();
    for (const name of ["count", "countReset", "time", "timeLog", "timeEnd", "groupEnd"] as const) {
      expect(c.target[name].name).toBe(plain[name].name);
      expect(Object.getOwnPropertyDescriptor(c.target, name)?.value).not.toBe(
        Object.getOwnPropertyDescriptor(c.target, "log")?.value,
      );
    }
    expect(c.target.log).not.toBe(plain.log);
  });

  it("la línea se entrega al método que había antes, sin escribir por su cuenta", () => {
    const delivered: unknown[][] = [];
    const c = captured({
      before: (target) => {
        // Como Next, que cambia los métodos de la consola antes que la app.
        const previous = target.error;
        target.error = (...args: unknown[]) => {
          delivered.push(args);
          previous(...args);
        };
      },
    });
    c.target.error("⨯", failedQuery());
    expect(delivered).toHaveLength(1);
    const [args] = delivered;
    expect(args).toHaveLength(1);
    expect(JSON.parse(String(args?.[0]))).toMatchObject({ msg: "console.error", text: "⨯" });
    expect(parsed(c.err())).toHaveLength(1);
  });

  it("si el `log` es heredado y no propio, la línea va al heredado: no se pierde", () => {
    const out: string[] = [];
    const base = new Console({ stdout: sink(out), stderr: sink([]) });
    // Una consola que tiene `info` propio y hereda `log` de otra.
    const target: Console = Object.create(base);
    Object.defineProperty(target, "info", { value: base.info, writable: true, configurable: true });
    const restore = routeConsoleThroughLog(target);
    try {
      target.info("hola", { token: TOKEN });
    } finally {
      restore();
    }
    expect(parsed(lines(out))).toMatchObject([
      { msg: "console.info", text: "hola", args: [{ token: "[redacted]" }] },
    ]);
    expectNoSecrets(lines(out));
  });

  it("llamarla otra vez no envuelve dos veces, y deshacerla devuelve la consola", () => {
    const c = captured();
    const again = routeConsoleThroughLog(c.target);
    c.target.log("una vez");
    expect(parsed(c.out())).toMatchObject([{ msg: "console.log", text: "una vez" }]);
    again();
    c.target.log("plano");
    expect(c.out().at(-1)).toBe("plano");
    // Deshacer dos veces no rompe nada.
    c.restore();
    c.target.log("sigue plano");
    expect(c.out().at(-1)).toBe("sigue plano");
  });

  it("sin cambiarla, la consola imprime el error entero: lo que esta pieza evita", () => {
    const c = captured({ route: false });
    c.target.error("⨯", failedQuery());
    const all = c.err().join("\n");
    expect(all).toContain(TOKEN);
    expect(all).toContain("params");
  });

  it("nunca lanza, tampoco con un valor que no se puede escribir", () => {
    const c = captured();
    const circular: Record<string, unknown> = { token: TOKEN };
    circular.self = circular;
    const hostile = {
      get boom(): string {
        throw new Error(TOKEN);
      },
    };
    expect(() => c.target.log("raro", circular, hostile, Symbol("s"), 10n)).not.toThrow();
    const [line] = parsed(c.out());
    expect(line).toMatchObject({ msg: "console.log", text: "raro Symbol(s) 10" });
    expectNoSecrets(c.out());
  });
});

/**
 * Revisión (ADR 0123, "Cambios de la revisión"): lo que llega por la consola lo eligió
 * otro y puede ser enorme. La consola de Node lo corta (100 elementos, 10 000 caracteres, los
 * primeros bytes de un binario); la cambiada también, o un `console.log` de un arreglo de bytes
 * deja al proceso sin memoria.
 */
describe("la consola cambiada tiene topes, como la de Node", () => {
  it("un binario sale con su tamaño, no byte por byte", () => {
    const c = captured();
    const withSecret = Buffer.from(`password=${PASSWORD}`);
    c.target.log(
      "binario",
      new Uint8Array(200_000),
      withSecret,
      new ArrayBuffer(64),
      new DataView(new ArrayBuffer(8)),
      { adentro: new Float64Array(10) },
    );
    const [line] = parsed(c.out());
    expect(line).toMatchObject({
      text: "binario",
      args: [
        "[binary 200000 bytes]",
        `[binary ${withSecret.byteLength} bytes]`,
        "[binary 64 bytes]",
        "[binary 8 bytes]",
        { adentro: "[binary 80 bytes]" },
      ],
    });
    expect(c.out().join("").length).toBeLessThan(1000);
  });

  it("una colección larga se corta en 100 elementos y lo dice", () => {
    const c = captured();
    const many = Array.from({ length: 100_000 }, (_, i) => i);
    c.target.log(
      many,
      new Set(many),
      new Map(many.map((i) => [`k${i}`, i])),
      Object.fromEntries(many.map((i) => [`k${i}`, i])),
    );
    const [list, set, map, object] = (parsed(c.out())[0]?.args ?? []) as [
      unknown[],
      unknown[],
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(list).toHaveLength(101);
    expect(list.slice(0, 3)).toEqual([0, 1, 2]);
    expect(list.at(-1)).toBe("[truncated]");
    expect(set).toHaveLength(101);
    expect(set.at(-1)).toBe("[truncated]");
    expect(Object.keys(map)).toHaveLength(101);
    expect(map).toMatchObject({ k0: 0, k99: 99, "[truncated]": true });
    expect(Object.keys(object)).toHaveLength(101);
    expect(object).toMatchObject({ k0: 0, k99: 99, "[truncated]": true });
    // Una colección corta sale entera y sin marca.
    c.target.log([1, 2, 3], { a: 1 });
    expect(parsed(c.out())[1]).toMatchObject({ args: [[1, 2, 3], { a: 1 }] });
    expect(c.out()[1]).not.toContain("[truncated]");
  });

  it("un texto largo dentro de un objeto se corta; el texto suelto de la llamada sale entero", () => {
    const c = captured();
    const long = "a".repeat(50_000);
    c.target.log(long, { adentro: long, corto: "b" });
    const [line] = parsed(c.out());
    expect(line?.text).toBe(long);
    const [inner] = (line?.args ?? []) as [{ adentro: string; corto: string }];
    expect(inner.adentro).toBe(`${"a".repeat(10_000)}[truncated]`);
    expect(inner.corto).toBe("b");
  });

  it("un secreto no se salva por quedar partido en el corte: primero se tapa", () => {
    const c = captured();
    // La contraseña de la dirección queda a caballo del carácter 10 000.
    const text = `${"a".repeat(9_990)} postgres://usuario:${PASSWORD}@servidor/base`;
    c.target.log({ text });
    expectNoSecrets(c.out());
    expect(c.out().join("")).not.toContain(PASSWORD.slice(0, 6));
  });

  it("la línea entera tiene un tope de valores: un grafo denso no la hace crecer sin fin", () => {
    const c = captured();
    // 30 nodos, cada uno con todos los que le siguen: sin tope son más de 600 000 valores.
    const nodes: Record<string, unknown>[] = Array.from({ length: 30 }, () => ({}));
    nodes.forEach((node, i) => {
      for (let j = i + 1; j < nodes.length; j += 1) node[`n${j}`] = nodes[j];
    });
    c.target.log("grafo", nodes[0], { token: TOKEN });
    const raw = c.out().join("");
    expect(raw.length).toBeLessThan(300_000);
    expect(raw).toContain("[truncated]");
    expect(parsed(c.out())[0]).toMatchObject({ msg: "console.log", text: "grafo" });
    expectNoSecrets(c.out());
  });

  it("el registro de la app y `redact` no llevan esos topes", () => {
    const many = Array.from({ length: 500 }, (_, i) => i);
    const bytes = new Uint8Array([1, 2, 3]);
    const long = "a".repeat(20_000);
    expect(redact({ many, bytes, long })).toEqual({
      many,
      bytes: { 0: 1, 1: 2, 2: 3 },
      long,
    });
  });
});
