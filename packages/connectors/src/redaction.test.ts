/**
 * Removing a connection's secrets by their value. The passwords and keys are made up.
 */
import { AppError, createLogger, isAppError, scrub } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type ConnectorSession, checkConnector, type ResultCursor } from "./connector";
import {
  MAX_SOURCE_MESSAGE_LENGTH,
  SourceError,
  sourceErrorClass,
  toSourceErrorData,
} from "./errors";
import {
  guardConnector,
  REDACTED_SECRET,
  redactingLog,
  secretForms,
  secretRedactor,
  secretValuesOf,
} from "./redaction";
import { createConnectorRegistry } from "./registry";
import {
  createLeakyConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  LEAKY_BROKEN_USER,
  LEAKY_REJECTED_USER,
  leaksIn,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
  textsIn,
} from "./testing";

/** A password with everything that changes on writing it elsewhere: spaces, quotes, signs. */
const PASSWORD = `Cl@ve "rara" 'con' /barras\\ y +más&=?#`;
const API_KEY = "llave-api-inventada-0a1b2c3d";
const PRIVATE_KEY = [
  "-----BEGIN LLAVE INVENTADA-----",
  "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0MjQy",
  "MDEyMzQ1Njc4OWFiY2RlZmdoaWprbG1ub3BxcnN0",
  "-----END LLAVE INVENTADA-----",
].join("\n");
const SECRETS = [PASSWORD, API_KEY, PRIVATE_KEY];

const leakyConfig = (user = "lectora") => ({
  host: "fuente.ejemplo.test",
  user,
  password: PASSWORD,
  apiKey: API_KEY,
  privateKey: PRIVATE_KEY,
});

const call = () => ({ signal: new AbortController().signal });
const LIMITS = { maxRows: 100, maxBatchRows: 10, timeoutMs: 10_000 };

async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("formas de un secreto", () => {
  it("busca el secreto tal cual y como suele aparecer escrito en otro lado", () => {
    const forms = secretForms(PASSWORD);
    expect(forms).toContain(PASSWORD);
    expect(forms).toContain(encodeURIComponent(PASSWORD));
    expect(forms).toContain(new URLSearchParams({ v: PASSWORD }).toString().slice(2));
    expect(forms).toContain(JSON.stringify(PASSWORD).slice(1, -1));
    expect(forms).toContain(PASSWORD.replaceAll("'", "''"));
  });

  it("de un secreto de varias líneas busca además cada línea larga", () => {
    const forms = secretForms(PRIVATE_KEY);
    expect(forms).toContain("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0MjQy");
    expect(forms).toContain("-----BEGIN LLAVE INVENTADA-----");
    expect(secretForms("corta\nlinea")).not.toContain("corta");
  });

  it("un texto con medio carácter suelto igual se busca tal cual", () => {
    expect(secretForms("abc\ud800def")).toContain("abc\ud800def");
  });

  it("busca el secreto sin los espacios de sus extremos, como queda al recortarlo", () => {
    expect(secretForms("  clave pegada con espacios \n")).toContain("clave pegada con espacios");
    expect(secretRedactor(["clave-con-espacio "]).text("password=clave-con-espacio;")).toBe(
      `password=${REDACTED_SECRET};`,
    );
  });

  it("busca el secreto citado con barras invertidas, con y sin barra en la comilla simple", () => {
    const forms = secretForms(`a"b'c\\d`);
    expect(forms).toContain(`a"b'c\\\\d`);
    expect(forms).toContain(`a"b\\'c\\\\d`);
  });

  it("de un secreto que es un documento JSON busca además su llave ya leída", () => {
    const key = ["-----BEGIN LLAVE-----", "QUJDREVGR0hJSktMTU5PUFFSU1RV", "-----END LLAVE-----"];
    const file = JSON.stringify({
      kind: "cuenta",
      email: "robot@ejemplo.test",
      key: key.join("\n"),
    });
    const forms = secretForms(file);
    expect(forms).toContain(key.join("\n"));
    expect(forms).toContain("QUJDREVGR0hJSktMTU5PUFFSU1RV");
    // The rest of the document is not searched for on its own: it would cover data that helps
    // diagnose.
    expect(forms).not.toContain("robot@ejemplo.test");
    const redactor = secretRedactor([file]);
    expect(redactor.text("bad key: QUJDREVGR0hJSktMTU5PUFFSU1RV for robot@ejemplo.test")).toBe(
      `bad key: ${REDACTED_SECRET} for robot@ejemplo.test`,
    );
  });
});

describe("formas que cuesta más ver", () => {
  const redactor = secretRedactor(SECRETS);

  it("cualquier mezcla de signos escritos con %, en mayúsculas o minúsculas", () => {
    const address = new URL("https://fuente.ejemplo.test/v1");
    address.username = "lectora";
    address.password = PASSWORD;
    const mixes = [
      address.href,
      encodeURI(`https://fuente.ejemplo.test/v1?auth=${PASSWORD}`),
      encodeURIComponent(PASSWORD).replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase()),
      // Everything with %, even the letters.
      Array.from(new TextEncoder().encode(API_KEY), (byte) => `%${byte.toString(16)}`).join(""),
      // For a form, with only some signs written.
      PASSWORD.replaceAll("+", "%2b").replaceAll(" ", "+").replaceAll("á", "%C3%A1"),
    ];
    for (const mix of mixes) {
      expect(redactor.finds(mix), mix).toBe(true);
      expect(leaksIn(redactor.text(mix), SECRETS), mix).toEqual([]);
    }
    expect(redactor.text(`a%20b ${encodeURI(PASSWORD)} 100%`)).toBe(
      `a%20b ${REDACTED_SECRET} 100%`,
    );
  });

  it("una llave escrita con % se tapa entera, también su línea corta", () => {
    // The last line of a key is usually short, and a short line is not searched for on its own.
    // Covering the long lines first left the short one in view: the whole secret was no longer
    // recognized.
    const key = [
      "-----BEGIN LLAVE INVENTADA-----",
      "QUJDREVGR0hJSktMTU5PUFFSU1RV+ldYWVo0/jQy",
      "Y29sYQ==",
      "-----END LLAVE INVENTADA-----",
      "",
    ].join("\n");
    const lower = (text: string) => text.replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase());
    const mixes = [
      encodeURIComponent(key),
      lower(encodeURIComponent(key)),
      encodeURI(key),
      lower(encodeURI(key)),
      new URLSearchParams({ v: key }).toString().slice(2).replaceAll("%2B", "%2b"),
    ];
    const keyRedactor = secretRedactor([key]);
    for (const mix of mixes) {
      expect(keyRedactor.text(`llave=${mix};`), mix).toBe(`llave=${REDACTED_SECRET};`);
    }
  });

  it("lo que el registro deja de una clave con arroba y barra escrita en una dirección", () => {
    // On building the error, `scrub` covers up to the at sign and leaves the rest of the password
    // in view.
    const error = new SourceError("authentication", "Login failed", {
      sourceMessage: `invalid dsn fuente://lectora:${PASSWORD}@servidor/datos`,
    });
    expect(toSourceErrorData(error)?.sourceMessage).toContain("rara");
    expect(toSourceErrorData(redactor.error(error))?.sourceMessage).toBe(
      `invalid dsn fuente://lectora:${REDACTED_SECRET}@servidor/datos`,
    );
    const simple = secretRedactor(["P@ss/w0rd#1"]);
    const dsn = new SourceError("configuration", "Bad address", {
      sourceMessage: "postgres://lectora:P@ss/w0rd#1@servidor/datos",
    });
    expect(toSourceErrorData(simple.error(dsn))?.sourceMessage).toBe(
      `postgres://lectora:${REDACTED_SECRET}@servidor/datos`,
    );
  });

  it("lo que el registro deja de una clave con & escrita en un parámetro", () => {
    const param = secretRedactor(["ab&cd ef"]);
    const error = new SourceError("unavailable", "GET https://servidor/x?api_key=ab&cd ef failed");
    expect(toSourceErrorData(param.error(error))?.message).toBe(
      `GET https://servidor/x?api_key=${REDACTED_SECRET} failed`,
    );
  });

  describe("lo que el registro deja de una clave escrita como nombre y valor", () => {
    // `scrub` covers the value of `password=`, `token: `, a header or a JSON up to where it thinks
    // it ends: the first space, the closing quote, the end of the line. On building the error it
    // goes before the redactor, so of a password with those signs the redactor sees only the rest.
    // Each piece of these passwords is over 8 characters: if one remains, `leaksIn` sees it.
    const HARD = [
      PASSWORD,
      "parteuno1 partedos2 partetres3",
      "antesdel1&despues2#finalsuyo3",
      `comillas1"dobles22'simples3`,
      `comilla1",siguiente2' cierre3`,
      "lineauno1\nlineados2",
      "lineauno1\r\nlineados2 conespacio3",
      "concoma1,consigno2;cierre33)]}",
      "`inclinada1`siguiente2",
      'barra1\\"siguiente2',
      'barra1\\", siguiente2',
      "barra1\\', siguiente2 conespacio3",
      'tresbarras1\\\\\\", siguiente2 conespacio3',
      "'empieza1' conespacio2",
      `"empieza1" conespacio2`,
    ];
    const SHAPES: [string, (secret: string) => string][] = [
      ["clave=valor", (s) => `FATAL: password=${s} dbname=datos`],
      ["clave: valor", (s) => `config password: ${s}`],
      ["con espacios", (s) => `token = ${s}`],
      ["comillas dobles", (s) => `password="${s}" user=lectora`],
      ["comillas simples", (s) => `password='${s}' user=lectora`],
      ["comillas inclinadas", (s) => `token: \`${s}\`, user: lectora`],
      ["JSON", (s) => `body ${JSON.stringify({ client_secret: s, user: "lectora" })}`],
      ["cabecera", (s) => `GET /x\nAuthorization: Bearer ${s}\nAccept: json`],
      ["cabecera citada", (s) => `headers: { authorization: 'Basic ${s}', accept: 'json' }`],
      ["cookie", (s) => `Set-Cookie: sesion=${s}; Path=/`],
      ["cadena de Postgres", (s) => `host=db password=${s} dbname=datos`],
      [
        "cadena de Postgres con comillas",
        (s) => `host=db password='${s.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}' dbname=x`,
      ],
      ["valor repetido en Postgres", (s) => `Key (api_key)=(${s}) already exists.`],
      // A quoted JSON inside another text, with the password written as is or as in an unquoted
      // JSON: `scrub` ends the value at the first quote with a slash.
      ["comillas con barra", (s) => `body "{\\"client_secret\\":\\"${s}\\",\\"user\\":\\"ana\\"}"`],
      [
        "comillas con barra, la clave escrita para un JSON",
        (s) => `body "{\\"token\\":\\"${JSON.stringify(s).slice(1, -1)}\\",\\"n\\":1}"`,
      ],
      ["comillas simples con barra", (s) => `repr: {\\'password\\': \\'${s}\\', \\'n\\': 1}`],
      [
        "comillas con tres barras",
        (s) => `body "\\"{\\\\\\"api_key\\\\\\":\\\\\\"${s}\\\\\\"}\\""`,
      ],
      ["dirección", (s) => `x://lectora:${s}@servidor/datos`],
      ["parámetro", (s) => `GET https://servidor/v1?api_key=${s}&x=1`],
    ];

    /** What is checked of each password written one way: no piece remains. */
    function expectNoLeftover(said: string, secret: string) {
      const guard = secretRedactor([secret]);
      const label = JSON.stringify(said);
      // `scrub` first, on building the error, and the redactor afterwards.
      const error = new SourceError("authentication", said, { sourceMessage: said });
      const clean = guard.error(error);
      expect(leaksIn(clean, [secret]), label).toEqual([]);
      expect(leaksIn(toSourceErrorData(clean), [secret]), label).toEqual([]);
      // The redactor first and `scrub` afterwards, as in the log.
      expect(leaksIn(scrub(guard.text(said)), [secret]), label).toEqual([]);
      // The whole line of the connector's log, with trace and cause: the redactor and `scrub`.
      const lines: string[] = [];
      const log = redactingLog(createLogger({ sink: (line) => lines.push(line) }), guard);
      log.error(said, { error: new Error("wrapped", { cause: clean }), note: said });
      expect(leaksIn(JSON.parse(lines[0] ?? "{}"), [secret]), label).toEqual([]);
    }

    it.each(SHAPES)("%s: no queda ningún trozo, en ningún orden", (_, shape) => {
      for (const secret of HARD) expectNoLeftover(shape(secret), secret);
    });

    it("un JSON citado dentro de otro texto: no queda ningún trozo", () => {
      // Quoted twice, a password with `"` or `\\` is left with slashes the redactor does not search
      // for: that already happened before `scrub` covered these pairs, and is left open for a
      // password without a name in front. With a name, `scrub` covers the whole value up to the
      // quote of its level, so here go all the passwords, quoted once, twice and three times.
      for (const secret of HARD) {
        let body = JSON.stringify({ access_token: secret, user: "lectora" });
        for (let times = 1; times <= 3; times += 1) {
          body = JSON.stringify(body);
          expectNoLeftover(`body ${body}`, secret);
        }
      }
    });
  });

  it("un secreto que es una dirección con su clave, cuando el registro ya tapó la clave", () => {
    const secret = "https://robot:clave-del-robot@ganchos.ejemplo.test/entrada";
    const error = new SourceError("unavailable", `could not post to ${secret}`);
    expect(toSourceErrorData(error)?.message).toContain("ganchos.ejemplo.test");
    expect(toSourceErrorData(secretRedactor([secret]).error(error))?.message).toBe(
      `could not post to ${REDACTED_SECRET}`,
    );
  });

  it("un secreto que el registro tapa a medias, cortado por el tope en cualquier punto", () => {
    // The secret brings its own credential: `scrub` covers its password and leaves what came
    // before. If the cap cuts the message inside the mark or right after, what came before cannot
    // remain.
    const secrets = [
      "https://robot:clave-del-robot@ganchos.ejemplo.test/entrada",
      "host=db.interno.test user=lectora password=clave-larga-1 dbname=datos",
      "usuario-secreto token=parte-secreta-1 resto-secreto",
      "'empieza-citado' y-sigue-el-resto",
    ];
    for (const secret of secrets) {
      const guard = secretRedactor([secret]);
      const said = new SourceError("unavailable", "x", { sourceMessage: `x ${secret}` });
      const written = (toSourceErrorData(said)?.sourceMessage ?? "").slice(2);
      for (let kept = 1; kept <= written.length; kept += 1) {
        const filler = "x".repeat(MAX_SOURCE_MESSAGE_LENGTH - kept - 1);
        const error = new SourceError("unavailable", "Too long", {
          sourceMessage: `${filler} ${secret} y más`,
        });
        const before = toSourceErrorData(error)?.sourceMessage ?? "";
        expect(before.endsWith(`${written.slice(0, kept)}…`), `${secret} ${kept}`).toBe(true);
        expect(guard.text(before), `${secret} ${kept}`).toBe(`${filler} ${REDACTED_SECRET}…`);
        const after = toSourceErrorData(guard.error(error))?.sourceMessage ?? "";
        expect(after.startsWith(`${filler} [`), `${secret} ${kept}`).toBe(true);
        expect(REDACTED_SECRET.startsWith(after.slice(filler.length + 1, -1))).toBe(true);
      }
    }
  });

  it("el principio de un secreto que el tope del mensaje cortó en medio", () => {
    for (const kept of [1, 5, API_KEY.length - 1]) {
      const filler = "x".repeat(MAX_SOURCE_MESSAGE_LENGTH - kept - 1);
      const error = new SourceError("unavailable", "Too long", {
        sourceMessage: `${filler} ${API_KEY} y más`,
      });
      const before = toSourceErrorData(error)?.sourceMessage ?? "";
      expect(before.endsWith(`${API_KEY.slice(0, kept)}…`)).toBe(true);
      expect(redactor.text(before)).toBe(`${filler} ${REDACTED_SECRET}…`);
      // Built again, the error cuts again at its cap: what matters is that it does not remain.
      const after = toSourceErrorData(redactor.error(error))?.sourceMessage ?? "";
      expect(after.startsWith(`${filler} [`)).toBe(true);
      expect(REDACTED_SECRET.startsWith(after.slice(filler.length + 1, -1))).toBe(true);
    }
    // A short text that ends the same is not a cut message: it is not touched.
    expect(redactor.text(`termina en ${API_KEY.slice(0, 5)}…`)).toBe(
      `termina en ${API_KEY.slice(0, 5)}…`,
    );
  });

  it("un secreto muy largo se busca igual, sin fallar con un error que lo traiga escrito", () => {
    const long = Array.from({ length: 100_000 }, (_, i) => "abcXYZ019@/ +=%ñ\"'\\\n"[i % 20]).join(
      "",
    );
    const big = secretRedactor([long]);
    expect(big.text(`antes ${long} después`)).toBe(`antes ${REDACTED_SECRET} después`);
    expect(big.finds(encodeURIComponent(long))).toBe(true);
    expect(big.finds("un texto cualquiera")).toBe(false);
  });
});

describe("ocultar en textos y valores", () => {
  const redactor = secretRedactor(SECRETS);

  it("cambia cada forma por la marca y deja el resto del texto", () => {
    const said = `login ${PASSWORD} url=${encodeURIComponent(PASSWORD)} json=${JSON.stringify(PASSWORD)}`;
    const clean = redactor.text(said);
    expect(clean).toBe(`login ${REDACTED_SECRET} url=${REDACTED_SECRET} json="${REDACTED_SECRET}"`);
    expect(redactor.finds(said)).toBe(true);
    expect(redactor.finds(clean)).toBe(false);
  });

  it("cubre una contraseña escrita como clave=valor, que el registro no reconoce", () => {
    expect(redactor.text(`FATAL: pwd=${API_KEY}; server=fuente`)).toBe(
      `FATAL: pwd=${REDACTED_SECRET}; server=fuente`,
    );
  });

  it("tapa entero un secreto que contiene a otro", () => {
    const both = secretRedactor(["abcdefgh", "abcdefgh-largo"]);
    expect(both.text("x abcdefgh-largo y abcdefgh z")).toBe(
      `x ${REDACTED_SECRET} y ${REDACTED_SECRET} z`,
    );
  });

  it("un secreto con signos de expresiones regulares se busca literal", () => {
    const odd = secretRedactor(["a.b*c(d)[e]"]);
    expect(odd.text("a.b*c(d)[e] axbbc")).toBe(`${REDACTED_SECRET} axbbc`);
  });

  it("sin secretos, todo pasa igual", () => {
    const none = secretRedactor(["", ""]);
    const value = { a: "texto" };
    expect(none.empty).toBe(true);
    expect(none.value(value)).toBe(value);
    expect(none.text("texto")).toBe("texto");
    expect(none.finds("texto")).toBe(false);
  });

  it("copia objetos, listas, mapas y conjuntos a cualquier profundidad, claves incluidas", () => {
    const circular: Record<string, unknown> = { name: PASSWORD };
    circular.self = circular;
    const value = {
      list: [PASSWORD, { deep: [`x ${API_KEY}`] }],
      map: new Map([[PASSWORD, API_KEY]]),
      set: new Set([PASSWORD]),
      [API_KEY]: 1,
      at: new Date(0),
      circular,
      n: 3,
    };
    const clean = redactor.value(value);
    expect(leaksIn(clean, SECRETS)).toEqual([]);
    expect(textsIn(clean)).toContain(`x ${REDACTED_SECRET}`);
    expect(clean).toMatchObject({ n: 3, at: new Date(0) });
  });
});

describe("ocultar en errores", () => {
  const redactor = secretRedactor(SECRETS);

  it("un error de la fuente sigue siendo de su clase, sin el secreto en ninguna parte", () => {
    const original = new SourceError("authentication", `failed for ${PASSWORD}`, {
      sourceMessage: `password=${PASSWORD}`,
      cause: new Error(`driver ${API_KEY}`, { cause: { detail: PRIVATE_KEY } }),
    });
    const clean = redactor.error(original);
    expect(clean).toBeInstanceOf(SourceError);
    expect(sourceErrorClass(clean)).toBe("authentication");
    expect(toSourceErrorData(clean)).toEqual({
      errorClass: "authentication",
      message: `failed for ${REDACTED_SECRET}`,
      sourceMessage: `password=${REDACTED_SECRET}`,
    });
    expect(leaksIn(clean, SECRETS)).toEqual([]);
    // The original is not touched: whoever has it still has their own.
    expect(leaksIn(original, SECRETS)).not.toEqual([]);
  });

  it("un error de la app conserva su código y sus detalles, sin el secreto", () => {
    const original = new AppError("validation_failed", `bad ${PASSWORD}`, {
      details: { reason: "x", echo: API_KEY },
    });
    const clean = redactor.error(original);
    expect(isAppError(clean)).toBe(true);
    expect(clean).toMatchObject({
      code: "validation_failed",
      message: `bad ${REDACTED_SECRET}`,
      details: { reason: "x", echo: REDACTED_SECRET },
    });
  });

  it("cualquier otro error queda con su nombre y su código, sin el secreto", () => {
    const original = Object.assign(new TypeError(`cannot read ${PASSWORD}`), { code: "E_X" });
    const clean = redactor.error(original);
    expect(clean).toBeInstanceOf(Error);
    expect(clean).toMatchObject({ name: "TypeError", code: "E_X" });
    expect(leaksIn(clean, SECRETS)).toEqual([]);
    expect(redactor.error(`thrown text ${PASSWORD}`)).toBe(`thrown text ${REDACTED_SECRET}`);
  });

  it("un error que se nombra a sí mismo como causa no se recorre sin fin", () => {
    const original = new Error(`loop ${PASSWORD}`);
    Object.defineProperty(original, "cause", { value: original });
    expect(leaksIn(redactor.error(original), SECRETS)).toEqual([]);
  });
});

describe("el conector envuelto", () => {
  const leaky = createLeakyConnector();
  const guarded = guardConnector(leaky);

  it("sin envolver, el conector de prueba de verdad filtra", async () => {
    const context = createTestContext();
    const report = await leaky.test(leakyConfig(LEAKY_REJECTED_USER), context);
    expect(leaksIn(report, SECRETS)).not.toEqual([]);
    expect(leaksIn(context.logged, SECRETS)).not.toEqual([]);
  });

  it("toma los secretos de los campos que el manifiesto marca", () => {
    expect(secretValuesOf(leaky, leakyConfig())).toEqual(SECRETS);
    expect(secretValuesOf(leaky, { host: "x", user: "y", password: "" })).toEqual([]);
  });

  it("la prueba no devuelve ni escribe un secreto", async () => {
    const context = createTestContext();
    const report = await guarded.test(leakyConfig(LEAKY_REJECTED_USER), context);
    expect(report.ok).toBe(false);
    expect(report.steps.find((step) => step.status === "failed")?.error?.errorClass).toBe(
      "authentication",
    );
    expect(leaksIn(report, SECRETS)).toEqual([]);
    expect(context.logged.length).toBeGreaterThan(0);
    expect(leaksIn(context.logged, SECRETS)).toEqual([]);
  });

  it("una falla del conector en la prueba sale sin el secreto", async () => {
    const error = await thrown(() =>
      guarded.test(leakyConfig(LEAKY_BROKEN_USER), createTestContext()),
    );
    expect(error).toMatchObject({ name: "TypeError" });
    expect(leaksIn(error, SECRETS)).toEqual([]);
  });

  it("abrir con la credencial rechazada lanza el error de la fuente, sin el secreto", async () => {
    const context = createTestContext();
    const error = await thrown(() => guarded.open(leakyConfig(LEAKY_REJECTED_USER), context));
    expect(sourceErrorClass(error)).toBe("authentication");
    expect(leaksIn(error, SECRETS)).toEqual([]);
    expect(leaksIn(context.logged, SECRETS)).toEqual([]);
  });

  it("los errores de la sesión y de sus resultados salen sin el secreto", async () => {
    const session: ConnectorSession = await guarded.open(leakyConfig(), createTestContext());
    const { execute, check, stop } = session;
    if (!execute || !check || !stop) throw new Error("the leaky session lost a method");
    const cursor: ResultCursor = await execute(
      { sql: "select 1", params: [], limits: LIMITS },
      call(),
    );
    const failures = [
      await thrown(() => cursor.next()),
      await thrown(() => check({ job: "uno" }, call())),
      await thrown(() => stop({ job: "uno" }, call())),
      await thrown(() => session.close()),
    ];
    for (const error of failures) {
      expect(sourceErrorClass(error)).not.toBeNull();
      expect(leaksIn(error, SECRETS)).toEqual([]);
    }
    // What a result reports can also fail, and is not a promise.
    let statsError: unknown;
    try {
      cursor.stats();
    } catch (error) {
      statsError = error;
    }
    expect(sourceErrorClass(statsError)).toBe("authentication");
    expect(leaksIn(statsError, SECRETS)).toEqual([]);
  });

  it("lo que el conector suma al informe, fuera del contrato, tampoco trae un secreto", async () => {
    const context = createTestContext();
    const raw = await leaky.test(leakyConfig(), context);
    expect(leaksIn(Reflect.get(raw, "debug"), SECRETS)).not.toEqual([]);
    const report = await guarded.test(leakyConfig(), createTestContext());
    expect(Reflect.get(report, "debug")).toEqual({
      dsn: `leaky://lectora:${REDACTED_SECRET}@fuente.ejemplo.test`,
    });
    expect(report.steps[1]).toEqual({
      step: "connect",
      status: "passed",
      note: `pwd=${REDACTED_SECRET}`,
    });
    expect(leaksIn(report, SECRETS)).toEqual([]);
  });

  it("un comprobante de trabajo con un secreto no sale", async () => {
    const session = await guarded.open(leakyConfig(), createTestContext());
    const start = session.start;
    if (!start) throw new Error("the leaky session lost start");
    const error = await thrown(() =>
      start({ sql: "select 1", params: [], limits: LIMITS }, call()),
    );
    expect(error).toMatchObject({ code: "internal", details: { reason: "secret_in_ticket" } });
    expect(leaksIn(error, SECRETS)).toEqual([]);
  });

  it("tapa también los secretos que quien llama dice conocer, aunque no vengan en un campo secreto", async () => {
    // A saved secret that a conversion left in a readable field: the manifest does not mark it.
    const moved = "ficha-de-mentira-en-otro-campo";
    const config = { ...leakyConfig(), user: moved };
    const loose = await guardConnector(leaky).test(config, createTestContext());
    expect(leaksIn(loose, [moved])).not.toEqual([]);
    const context = createTestContext();
    const tight = guardConnector(leaky, [moved]);
    expect(leaksIn(await tight.test(config, context), [moved, ...SECRETS])).toEqual([]);
    expect(leaksIn(context.logged, [moved, ...SECRETS])).toEqual([]);
    const error = await thrown(() =>
      tight.open({ ...leakyConfig(LEAKY_REJECTED_USER), host: moved }, createTestContext()),
    );
    expect(leaksIn(error, [moved, ...SECRETS])).toEqual([]);
  });

  it("sigue cumpliendo el contrato y se puede anotar en el registro", () => {
    expect(() => checkConnector(guarded)).not.toThrow();
    const registry = createConnectorRegistry();
    registry.register(guarded);
    expect(registry.require("leaky").manifest).toEqual(leaky.manifest);
  });

  it("con un conector que se porta bien, todo funciona igual y las filas no se tocan", async () => {
    const memory = createMemorySqlConnector([createSampleSource()]);
    const safe = guardConnector(memory);
    const config = { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD };
    const context = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } });
    expect((await safe.test(config, context)).ok).toBe(true);
    const session = await safe.open(config, context);
    if (!session.execute) throw new Error("memory-sql has execute");
    const sql = 'select * from "tienda"."pedidos"';
    const cursor = await session.execute({ sql, params: [], limits: LIMITS }, call());
    const batch = await cursor.next();
    const plainSession = await memory.open(config, context);
    if (!plainSession.execute) throw new Error("memory-sql has execute");
    const plain = await plainSession.execute({ sql, params: [], limits: LIMITS }, call());
    expect(batch).toEqual(await plain.next());
    await Promise.all([cursor.close(), plain.close(), session.close(), plainSession.close()]);
  });
});
