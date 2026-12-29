import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { AGENT_KEY_PREFIX, createLogger, newRequestId, redact, scrub } from "./log";

function capture(level?: "debug" | "info" | "warn" | "error") {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    ...(level ? { level } : {}),
    sink: (line) => lines.push(JSON.parse(line)),
    now: () => new Date("2026-11-17T12:00:00.000Z"),
  });
  return { logger, lines };
}

describe("logger", () => {
  it("escribe una línea JSON por evento", () => {
    const { logger, lines } = capture();
    logger.info("hola", { n: 1 });
    expect(lines).toEqual([{ time: "2026-11-17T12:00:00.000Z", level: "info", msg: "hola", n: 1 }]);
  });

  it("respeta el nivel mínimo", () => {
    const { logger, lines } = capture("warn");
    logger.info("no");
    logger.warn("sí");
    expect(lines.map((l) => l.msg)).toEqual(["sí"]);
  });

  it("el hijo agrega el identificador de petición a cada línea", () => {
    const { logger, lines } = capture();
    const requestId = newRequestId();
    logger.child({ requestId }).info("x");
    expect(lines[0]?.requestId).toBe(requestId);
  });

  it("oculta secretos a cualquier profundidad", () => {
    expect(redact({ user: { password: "x", name: "a" }, headers: { authorization: "y" } })).toEqual(
      {
        user: { password: "[redacted]", name: "a" },
        headers: { authorization: "[redacted]" },
      },
    );
  });

  it("hides the other key names, a key block and the lone Redis password", () => {
    for (const name of [
      "secret_key",
      "access_key",
      "client_secret_access_key",
      "encryption_key",
      "signing_key",
      "master_key",
      "passphrase",
    ]) {
      expect(scrub(`fail ${name}=abc123inventado fin`), name).toBe(`fail ${name}=[redacted] fin`);
    }
    const block = "-----BEGIN RSA PRIVATE KEY-----\nMIIEvQinventada\n-----END RSA PRIVATE KEY-----";
    expect(scrub(`private_key: ${block} fin`)).toBe("private_key: [redacted] fin");
    expect(scrub(`sin nombre ${block} fin`)).toBe("sin nombre [redacted] fin");
    // Cut in half: the header alone is enough to hide what follows.
    expect(scrub("x -----BEGIN PRIVATE KEY-----\nMIIEvQinventada")).toBe("x [redacted]");
    expect(scrub("redis://claveinventada@cache.example.test:6379/0")).toBe(
      "redis://[redacted]@cache.example.test:6379/0",
    );
    // In other addresses, a lone value before the @ is the user name.
    expect(scrub("postgres://app@db.example.test:5432/app")).toBe(
      "postgres://app@db.example.test:5432/app",
    );
  });

  it("oculta la contraseña dentro de una dirección de conexión", () => {
    expect(scrub("postgres://app:s3cr3t@db.example.test:5432/app")).toBe(
      "postgres://app:[redacted]@db.example.test:5432/app",
    );
    expect(scrub("redis://:p@ssw0rd@cache.example.test:6379/0")).toBe(
      "redis://:[redacted]@cache.example.test:6379/0",
    );
    expect(scrub("https://x.example.test/cb?code=1&access_token=abc123#f")).toBe(
      "https://x.example.test/cb?code=1&access_token=[redacted]#f",
    );
    expect(scrub("http://localhost:3000/w/demo")).toBe("http://localhost:3000/w/demo");
    const out = JSON.stringify(
      redact({
        url: "postgres://app:s3cr3t@db/app",
        error: new Error("no conecta a x://u:s3cr3t@h"),
      }),
    );
    expect(out).not.toContain("s3cr3t");
  });

  it("oculta más nombres de secreto", () => {
    const out = redact({
      privateKey: "a",
      encryptionKey: "b",
      credentials: "c",
      dbPwd: "d",
      jwt: "e",
      key: "ajuste.visible",
    });
    expect(out).toEqual({
      privateKey: "[redacted]",
      encryptionKey: "[redacted]",
      credentials: "[redacted]",
      dbPwd: "[redacted]",
      jwt: "[redacted]",
      key: "ajuste.visible",
    });
  });

  it("no deja pasar secretos por estar muy anidados ni se cae con referencias circulares", () => {
    let deep: Record<string, unknown> = { password: "hunter2", note: "x" };
    for (let i = 0; i < 12; i += 1) deep = { inner: deep };
    expect(JSON.stringify(redact(deep))).not.toContain("hunter2");
    expect(JSON.stringify(redact(deep))).toContain("[truncated]");

    const loop: Record<string, unknown> = { name: "a" };
    loop.self = loop;
    expect(redact(loop)).toEqual({ name: "a", self: "[circular]" });
    const shared = { n: 1 };
    expect(redact({ a: shared, b: shared })).toEqual({ a: { n: 1 }, b: { n: 1 } });
  });

  it("escribe fechas, números grandes, mapas y conjuntos", () => {
    expect(
      redact({
        at: new Date("2031-01-02T03:04:05.000Z"),
        big: 2n ** 70n,
        map: new Map<string, unknown>([
          ["token", "x"],
          ["a", 1],
        ]),
        set: new Set([1, 2]),
        url: new URL("https://u:p@x.example.test/a"),
      }),
    ).toEqual({
      at: "2031-01-02T03:04:05.000Z",
      big: "1180591620717411303424",
      map: { token: "[redacted]", a: 1 },
      set: [1, 2],
      url: "https://u:[redacted]@x.example.test/a",
    });
  });

  it("de un error escribe código, detalles y causa", () => {
    const cause = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    const error = new AppError("internal", "db down", {
      cause,
      details: { table: "x", token: "t" },
    });
    expect(redact({ error })).toMatchObject({
      error: {
        name: "AppError",
        message: "db down",
        code: "internal",
        details: { table: "x", token: "[redacted]" },
        cause: { name: "Error", message: "connection refused", code: "ECONNREFUSED" },
      },
    });
  });

  it("de una consulta fallida escribe la consulta y la causa, nunca los valores enviados", () => {
    // La forma del error de consulta de la capa de datos: mensaje con los valores, y las
    // propiedades `query` y `params`.
    const query = 'insert into "account" ("user_id", "password") values ($1, $2)';
    const params = ["0190a1b2-0000-7000-8000-000000000001", "hash-de-prueba-9f8e7d"];
    const cause = Object.assign(new Error("connection terminated"), { code: "57P01" });
    const error = Object.assign(new Error(`Failed query: ${query}\nparams: ${params}`, { cause }), {
      query,
      params,
    });
    const { logger, lines } = capture();
    logger.error("setup.failed", { error });
    const line = JSON.stringify(lines[0]);
    expect(line).not.toContain("hash-de-prueba-9f8e7d");
    expect(line).not.toContain("0190a1b2-0000-7000-8000-000000000001");
    expect(lines[0]).toMatchObject({
      error: {
        message: `Failed query: ${query}`,
        cause: { message: "connection terminated", code: "57P01" },
      },
    });
    const logged = lines[0]?.error as { stack?: string };
    expect(logged.stack).toContain("    at ");
  });

  it("un campo no pisa la hora, el nivel ni el mensaje", () => {
    const { logger, lines } = capture();
    logger.info("real", { msg: "otro", level: "debug", time: "ayer" });
    expect(lines).toEqual([
      {
        time: "2026-11-17T12:00:00.000Z",
        level: "info",
        msg: "real",
        _msg: "otro",
        _level: "debug",
        _time: "ayer",
      },
    ]);
  });

  it("escribir en el registro nunca lanza un error", () => {
    const { logger, lines } = capture();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const hostile = {
      toJSON() {
        throw new Error("no");
      },
    };
    expect(() => logger.info("x", { loop, big: 1n, hostile })).not.toThrow();
    expect(lines[0]).toMatchObject({
      msg: "x",
      loop: { self: "[circular]" },
      big: "1",
      hostile: "[unserializable]",
    });
  });
});

describe("credenciales en texto libre", () => {
  // Valores inventados y distintos entre sí: si uno queda en la línea, se sabe cuál.
  const SECRET = "vlr-inventado-7f3a9c";

  /** Cada forma pedida, con el secreto en `SECRET`. */
  const FORMS: string[] = [
    `Authorization: Bearer ${SECRET}`,
    `authorization: Basic ${SECRET}`,
    `AUTHORIZATION: Bearer ${SECRET}`,
    `Proxy-Authorization: Basic ${SECRET}`,
    `Cookie: sesion=${SECRET}; tema=oscuro`,
    `Set-Cookie: sesion=${SECRET}; Path=/; HttpOnly`,
    `host=db.ejemplo.test port=5432 user=app password=${SECRET} dbname=app`,
    `host=db.ejemplo.test password = '${SECRET} con espacio' dbname=app`,
    `host=db.ejemplo.test password='${SECRET}\\'s' dbname=app`,
  ];
  const KEYS = [
    "token",
    "password",
    "passwd",
    "secret",
    "api_key",
    "apikey",
    "access_token",
    "refresh_token",
    "client_secret",
    "private_key",
  ];
  /** Cada nombre, escrito con `=` o `:`, con o sin comillas, y dentro de un JSON. */
  const PAIRS = (key: string): string[] => [
    `${key}=${SECRET}`,
    `${key}: ${SECRET}`,
    `[${key}] => ${SECRET}`,
    `"${key}" => "${SECRET}"`,
    `${key} := "${SECRET}"`,
    `${key}:\u00a0${SECRET}`,
    `${key} = ${SECRET}`,
    `${key}="${SECRET}"`,
    `${key}: '${SECRET}'`,
    `${key.toUpperCase()}=${SECRET}`,
    JSON.stringify({ user: "ana", [key]: SECRET, n: 1 }),
    JSON.stringify({ [key]: SECRET }, null, 2),
    // Un JSON citado dentro de otro texto, como queda el cuerpo de una respuesta en un error.
    JSON.stringify(JSON.stringify({ [key]: SECRET })),
  ];
  const ALL = [...FORMS, ...KEYS.flatMap(PAIRS)];

  it.each(ALL)("no deja el valor en el mensaje ni en el texto de un error: %s", (form) => {
    const { logger, lines } = capture();
    const cause = Object.assign(new Error(`driver: ${form}`), { code: "E_AUTH" });
    const error = new AppError("internal", `request failed: ${form}`, {
      cause,
      details: { note: form },
    });
    logger.error(`sent ${form} and failed`, { error, sent: form });
    const line = JSON.stringify(lines[0]);
    expect(line).not.toContain(SECRET);
    // El mensaje, el del error y su traza llevan la marca: se ve que algo se tapó.
    const logged = lines[0] as { msg: string; error: { message: string; stack: string } };
    expect(logged.msg).toContain("[redacted]");
    expect(logged.error.message).toContain("[redacted]");
    expect(logged.error.stack).toContain("[redacted]");
    expect(logged.error.stack).toContain("    at ");
    expect(scrub(form)).not.toContain(SECRET);
  });

  it("las cuatro del hallazgo, con el valor más corto", () => {
    const { logger, lines } = capture();
    const texts = ["Authorization: Bearer abc", "token=abc", "password: abc", "api_key=abc"];
    for (const text of texts) logger.error(text, { error: new Error(text) });
    for (const line of lines) expect(JSON.stringify(line)).not.toMatch(/abc/);
  });

  it("deja a la vista el nombre y lo que sigue al valor", () => {
    const cases: [string, string][] = [
      ["Authorization: Bearer tk-1\nAccept: json", "Authorization: [redacted]\nAccept: json"],
      ["Cookie: a=1; b=2", "Cookie: [redacted]"],
      ["token=tk-1 y sigue", "token=[redacted] y sigue"],
      ["password: pw-1 fin", "password: [redacted] fin"],
      ['{"token":"tk-1","user":"ana"}', '{"token":"[redacted]","user":"ana"}'],
      ['{ "password" : "pw 1", "n": 2 }', '{ "password" : "[redacted]", "n": 2 }'],
      ["{'apiKey': 'it\\'s', 'n': 2}", "{'apiKey': '[redacted]', 'n': 2}"],
      ["x-api-key: ak-1", "x-api-key: [redacted]"],
      ["host=db password=pw-1 dbname=app", "host=db password=[redacted] dbname=app"],
      ["host=db password='p w\\'1' dbname=app", "host=db password='[redacted]' dbname=app"],
      // Así nombra Postgres el valor que se repite en una llave única.
      ["Key (api_key)=(ak-1) already exists.", "Key (api_key)=[redacted] already exists."],
      ['Error: password="pw-1". Try again.', 'Error: password="[redacted]". Try again.'],
      // Una comilla pegada a una letra es parte del valor, no lo cierra.
      ["password='it''s' fin", "password='[redacted]' fin"],
      ['password="ab"cd" fin', 'password="[redacted]" fin'],
      // Sin cerrar, se tapa hasta el final: ante la duda, de más.
      ['token="tk-1 sin cerrar', 'token="[redacted]'],
      // Lo que ya tapó la regla de las direcciones queda como estaba.
      [
        "https://x.example.test/cb?access_token=tk-1#f",
        "https://x.example.test/cb?access_token=[redacted]#f",
      ],
      ["?token=tk-1&x=1", "?token=[redacted]&x=1"],
      // El nombre de un parámetro llega hasta su `=`, también con otro `?` adentro.
      ["?pass?y=1&z=2", "?pass?y=[redacted]&z=2"],
      ["?a=b?token=c", "?a=b?token=[redacted]"],
    ];
    for (const [text, expected] of cases) expect(scrub(text), text).toBe(expected);
  });

  describe("un JSON citado dentro de otro texto", () => {
    // Citar un texto dobla sus barras y le suma una a cada comilla. Un valor con espacios (una
    // llave, una frase de paso, `Bearer ...`) va entre comillas con barra: termina en la comilla
    // de su mismo nivel, no en el primer espacio.
    const quoted = (value: unknown, times: number): string => {
      let text = JSON.stringify(value);
      for (let i = 0; i < times; i += 1) text = JSON.stringify(text);
      return text;
    };
    const KEY = [
      "-----BEGIN PRIVATE KEY-----",
      "MIIEvQinventada0123456789abcdef",
      "-----END PRIVATE KEY-----",
      "",
    ].join("\n");
    const VALUES: [string, string, string[]][] = [
      ["una llave de varias líneas", KEY, ["PRIVATE KEY", "MIIEvQ"]],
      ["una frase con espacios", "frase de paso inventada", ["frase", "paso", "inventada"]],
      ["una ficha con su esquema", `Bearer ${SECRET}`, [SECRET]],
      ["un valor con comillas y barras", 'uno "dos" \\ tres\\', ["uno", "dos", "tres"]],
      ["un valor que termina en barra", "cuatro cinco\\", ["cuatro", "cinco"]],
    ];

    it.each([1, 2, 3])("citado %i veces: no queda nada del valor y sigue lo demás", (times) => {
      for (const [label, value, pieces] of VALUES) {
        for (const key of ["private_key", "password", "token", "Authorization"]) {
          const body = (inner: string) =>
            `body: ${quoted({ user: "ana", [key]: inner, n: 1 }, times)} fin`;
          const out = scrub(body(value));
          for (const piece of pieces) expect(out, `${label}, ${key}`).not.toContain(piece);
          // Lo que va antes y después del valor queda igual: se tapa el valor, no la línea.
          expect(out, `${label}, ${key}`).toBe(body("[redacted]"));
          expect(scrub(out)).toBe(out);
        }
      }
    });

    it("por el registro, en el mensaje, en un campo y en un error con su causa", () => {
      const { logger, lines } = capture();
      const account = { type: "service_account", private_key: KEY, client_email: "r@x.test" };
      for (const times of [1, 2]) {
        const text = `response ${quoted(account, times)}`;
        const cause = new Error(`driver: ${text}`);
        logger.error(text, { error: new AppError("internal", text, { cause }), sent: text });
      }
      for (const line of lines) {
        const written = JSON.stringify(line);
        expect(written).not.toContain("MIIEvQ");
        expect(written).not.toContain("PRIVATE KEY");
        expect(written).toContain("r@x.test");
      }
    });

    it("un valor mal escrito, con una comilla del mismo nivel pegada a una letra", () => {
      // Igual que con las comillas sin barra: esa comilla es parte del valor, no lo cierra.
      expect(scrub('{\\"password\\":\\"ab\\"cd\\"} fin')).toBe(
        '{\\"password\\":\\"[redacted]\\"} fin',
      );
      expect(scrub("{\\'token\\': \\'it\\'s\\', \\'n\\': 1}")).toBe(
        "{\\'token\\': \\'[redacted]\\', \\'n\\': 1}",
      );
    });

    it("sin cerrar, se tapa hasta el final", () => {
      expect(scrub('{\\"token\\":\\"tk 1 sin cerrar')).toBe('{\\"token\\":\\"[redacted]');
    });

    it("unas barras que no son las de una comilla citada: el valor va sin comillas", () => {
      // Dos barras y una comilla es una barra escrita y una comilla que cierra otra cosa.
      expect(scrub('token=\\\\"tk-1 sigue')).toBe("token=[redacted] sigue");
    });
  });

  it("una llave de agente se tapa por su forma, en cualquier parte y sin un nombre delante", () => {
    const key = `${AGENT_KEY_PREFIX}${"aB3-_".repeat(8)}xyz`;
    const texts: Record<string, string> = {
      [`el agente mandó ${key} y no entró`]: "el agente mandó [redacted] y no entró",
      [key]: "[redacted]",
      [`{"value":"${key}"}`]: '{"value":"[redacted]"}',
      [`${key},${key}`]: "[redacted],[redacted]",
      [`cortada ${key.slice(0, 20)}…`]: "cortada [redacted]…",
    };
    for (const [text, clean] of Object.entries(texts)) {
      expect(scrub(text)).toBe(clean);
      expect(scrub(clean)).toBe(clean);
    }
    // Los roles de lectura de la base comparten el comienzo y no son secretos.
    const role = "el rol mixto_reader_0123456789abcdef0123456789abcdef no existe";
    expect(scrub(role)).toBe(role);
    const { logger, lines } = capture();
    logger.warn(`llave ${key}`, {
      key,
      agentKey: key,
      value: [key, { inner: key }],
      error: new Error(`no vale ${key}`, { cause: new Error(key) }),
    });
    expect(JSON.stringify(lines)).not.toContain(AGENT_KEY_PREFIX);
  });

  it("un texto normal queda igual", () => {
    const normal = [
      "el token venció",
      "password reset sent",
      "La contraseña (password) se cambió",
      "max_tokens: 100",
      "token_type=bearer",
      "grant_type=refresh_token&scope=lectura",
      "passwordless=true",
      "password_reset_at=2026-11-20",
      "cookies: enabled",
      "Set-Cookie header missing",
      "authorization failed for user lectora",
      "secretos: 3 guardados",
      "Tokenizer: listo",
      "token:",
      "password=",
      "token:\nla línea siguiente no es el valor",
      '{"user":"ana","tokens":5,"secret_name":"llave-de-firma"}',
      "select token, password from cuentas where id = $1",
      "http://localhost:3000/w/demo?page=2&sort=name",
    ];
    for (const text of normal) expect(scrub(text), text).toBe(text);
  });

  it("tapa de más donde un nombre de secreto va delante de un valor que no lo es", () => {
    // Pasa con SQL: en un error de la fuente que repite la consulta, o en la auditoría de un
    // dataset. Se tapa igual: no hay manera de saber que el valor no es un secreto.
    expect(scrub("where token = {{token}} and n = 1")).toBe("where token = [redacted] and n = 1");
    expect(scrub("Invalid token: expected 3 parts")).toBe("Invalid token: [redacted] 3 parts");
  });

  it("pasar dos veces deja lo mismo que pasar una", () => {
    // Un error de la fuente pasa por `scrub` al armarse, otra vez al rearmarse y otra al
    // escribirse en el registro.
    const clipped = `${"x".repeat(3990)} token=${SECRET}`.slice(0, 4000).concat("…");
    for (const text of [...ALL, clipped, 'token="sin cerrar', "Cookie: a=1\nb"]) {
      const once = scrub(text);
      expect(scrub(once), text).toBe(once);
    }
    expect(scrub(clipped)).not.toContain(SECRET.slice(0, 3));
  });
});

describe("scrub con un texto largo", () => {
  const MiB = 1024 * 1024;
  const fill = (unit: string, head = "") =>
    head + unit.repeat(Math.ceil((MiB - head.length) / unit.length));

  /**
   * Cada caso es 1 MiB. Los de "sin coincidencias" hacen que una regla empiece a leer y no
   * termine de reconocer nada: es donde una expresión que retrocede se vuelve lenta. Medido el
   * 20-nov-2026: con las reglas de antes, con solo 64 KiB, `a.` tardaba 1,6 s, `?` repetido
   * 2,2 s, `?token` 0,4 s y `private-` 0,4 s, y crecía con el cuadrado del largo (con 1 MiB,
   * minutos). Con las de ahora cada caso de 1 MiB tarda menos de 35 ms.
   */
  const NONE: [string, string][] = [
    ["texto corriente", fill("lorem ipsum dolor sit amet ")],
    ["esquemas que no terminan en ://", fill("a.")],
    ["esquema con guiones", fill("private-")],
    ["un parámetro sin =", fill("token", "?")],
    ["signos de parámetro", fill("?")],
    ["signos & repetidos", fill("&")],
    ["dirección sin arroba", fill(":", "x://")],
    ["muchas :// seguidas", fill("://")],
    ["un nombre sin separador", fill("token")],
    ["un nombre y espacios", fill(" ", "token")],
    ["un nombre, su = y espacios", fill(" ", "password=")],
    ["nombres a medias", fill("api_")],
  ];
  const SOME: [string, string, number][] = [
    ["clave=valor", "token=v ", MiB / 8],
    ["JSON", '{"password":"x","a":1},', Math.ceil(MiB / 23)],
    ["cabeceras", "Authorization: Bearer x\n", Math.ceil(MiB / 24)],
    ["direcciones", "x://u:p@h ", Math.ceil(MiB / 10)],
    ["parámetros", "?token=a&", Math.ceil(MiB / 9)],
  ];

  it.each(NONE)("1 MiB sin coincidencias: %s", (_, text) => {
    const started = performance.now();
    const out = scrub(text);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(out).toBe(text);
  });

  it.each(SOME)("1 MiB con muchas coincidencias: %s", (_, unit, count) => {
    const text = unit.repeat(count);
    const started = performance.now();
    const out = scrub(text);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(out.split("[redacted]").length - 1).toBe(count);
  });

  it.each([
    ["una comilla que no se cierra", fill('token="')],
    ["barras invertidas", fill("\\", 'token="')],
    ["comillas dobladas", fill("'", "token='")],
    ["nombres pegados", fill("token:")],
    ["valor de 1 MiB", fill("v", "password=")],
    ["una comilla con barra y comillas de otro nivel", fill('\\\\\\" ', 'token=\\"')],
    ["barras sin comilla", fill("\\", "token=")],
  ])("1 MiB que es un solo valor: %s", (_, text) => {
    const started = performance.now();
    const out = scrub(text);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(out.split("[redacted]").length - 1).toBe(1);
    expect(out.length).toBeLessThan(20);
  });

  it.each([
    ["comillas con barra que se abren y se cierran", fill('token=\\"a\\", '), Math.ceil(MiB / 13)],
    // Pegada a una letra, la comilla no cierra: todo es un solo valor, hasta la última.
    ["comillas con barra pegadas a una letra", fill('token=\\"'), 1],
    ["barras detrás del nombre, sin comilla", fill("\\", "token"), 0],
    ["barras detrás de cada nombre", fill("token\\\\\\"), 0],
  ])("1 MiB de comillas con barra: %s", (_, text, count) => {
    const started = performance.now();
    const out = scrub(text);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(out.split("[redacted]").length - 1).toBe(count);
  });
});

/**
 * Los errores que manda el servidor de Postgres (ADR 0123): el mensaje se escribe solo si su
 * clase está en la lista cerrada de las que no repiten un valor recibido. Los mensajes de estos
 * casos son los de errores de verdad de Postgres 16, con valores inventados.
 */
describe("errores de Postgres", () => {
  /** Un error con la forma que entrega el conductor de Postgres. */
  function pgError(code: string, message: string, fields: Record<string, string> = {}): Error {
    return Object.assign(new Error(message), {
      name: "error",
      severity: "ERROR",
      code,
      routine: "rutina_inventada",
      ...fields,
    });
  }

  /** Una consulta fallida de la capa de datos, con sus valores y el error de Postgres de causa. */
  function failedQuery(cause: Error, params: unknown[]): Error {
    const query = 'select * from "session" where "user_id" = $1';
    return Object.assign(new Error(`Failed query: ${query}\nparams: ${params}`, { cause }), {
      query,
      params,
    });
  }

  const VALUE = "valor-recibido-inventado-4207";

  it.each([
    [
      "08P01",
      'bind message supplies 1 parameters, but prepared statement "" requires 2',
      {},
      "la conexión y el protocolo nombran mensajes, no lo que traen",
    ],
    [
      "23505",
      'duplicate key value violates unique constraint "session_pkey"',
      {
        detail: `Key (token)=(${VALUE}) already exists.`,
        schema: "public",
        table: "session",
        constraint: "session_pkey",
      },
      "la llave repetida va en `detail`, que no se escribe",
    ],
    [
      "23502",
      'null value in column "name" of relation "user" violates not-null constraint',
      { detail: `Failing row contains (${VALUE}, null).`, table: "user", column: "name" },
      "la fila va en `detail`",
    ],
    [
      "25006",
      "cannot execute INSERT in a read-only transaction",
      {},
      "nombra la orden, no sus valores",
    ],
    [
      "40P01",
      "deadlock detected",
      { detail: "Process 245 waits for ShareLock on transaction 764; blocked by process 244." },
      "los procesos van en `detail`",
    ],
    [
      "55P03",
      'could not obtain lock on row in relation "user"',
      { table: "user" },
      "nombra la tabla",
    ],
    ["57014", "canceling statement due to statement timeout", {}, "nombra el motivo del corte"],
  ])("de la clase de %s escribe el mensaje: %s", (code, message, fields, _why) => {
    const error = failedQuery(pgError(code, message, fields), [VALUE]);
    const out = redact({ error }) as { error: { cause: Record<string, unknown> } };
    expect(out.error.cause).toMatchObject({ message, code, routine: "rutina_inventada" });
    for (const [name, value] of Object.entries(fields)) {
      if (name !== "detail") expect(out.error.cause[name]).toBe(value);
    }
    expect(out.error.cause).not.toHaveProperty("detail");
    expect(JSON.stringify(out)).not.toContain(VALUE);
  });

  it.each([
    ["22P02", `invalid input syntax for type uuid: "${VALUE}"`, "la conversión repite el valor"],
    ["22003", `value "${VALUE}" is out of range for type integer`, "el número fuera de rango"],
    ["42601", `syntax error in tsquery: "a & & ${VALUE}"`, "una búsqueda de texto mal escrita"],
    ["42P01", `relation "${VALUE}" does not exist`, "un `$1::regclass`"],
    ["42704", `unrecognized configuration parameter "${VALUE}"`, "un `set_config($1, …)`"],
    ["P0001", `la función recibió ${VALUE}`, "un RAISE escribe lo que quiere"],
    ["53300", `too many connections for role "${VALUE}"`, "una clase que no se comprobó"],
    ["XX000", `algo interno con ${VALUE}`, "una clase desconocida"],
  ])("de la clase de %s no escribe el mensaje (%s): %s", (code, message) => {
    const cause = pgError(code, message, { table: "session", column: "token" });
    const { logger, lines } = capture();
    logger.error("consulta.fallida", { error: failedQuery(cause, [VALUE]) });
    const written = JSON.stringify(lines[0]);
    expect(written).not.toContain(VALUE);
    expect(lines[0]).toMatchObject({
      error: {
        message: 'Failed query: select * from "session" where "user_id" = $1',
        cause: {
          message: "[redacted]",
          code,
          routine: "rutina_inventada",
          table: "session",
          column: "token",
        },
      },
    });
    // La traza tampoco lo repite, y sigue diciendo dónde pasó.
    const logged = lines[0]?.error as { cause: { stack?: string } };
    expect(logged.cause.stack).toContain("    at ");
  });

  it("solo es un error de Postgres el que trae `severity` y un código SQLSTATE", () => {
    // Uno de Node con un código de cinco letras, sin `severity`: su mensaje se escribe como siempre.
    const pipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE", syscall: "write" });
    expect(redact(pipe)).toMatchObject({ message: "write EPIPE", code: "EPIPE" });
    // Con `severity` pero un código con otra forma, tampoco es de Postgres.
    const reset = Object.assign(new Error("read ECONNRESET"), {
      severity: "ERROR",
      code: "ECONNRESET",
    });
    expect(redact(reset)).toMatchObject({ message: "read ECONNRESET", code: "ECONNRESET" });
    const numeric = Object.assign(new Error("se cayó"), { severity: "ERROR", code: 57014 });
    expect(redact(numeric)).toMatchObject({ message: "se cayó", code: 57014 });
  });

  it("escribe el `digest` de Next si son solo dígitos", () => {
    const shown = Object.assign(new Error("falló"), { digest: "1843269477" });
    expect(redact(shown)).toMatchObject({ digest: "1843269477" });
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;/invite/${VALUE};307;`,
    });
    expect(redact(redirect)).not.toHaveProperty("digest");
    expect(JSON.stringify(redact(redirect))).not.toContain(VALUE);
  });
});

/**
 * Revisión (ADR 0123, "Cambios de la revisión"): la traza de un error cuyo mensaje se
 * rehace no puede traer un trozo del mensaje original, y un `RAISE` no escribe su texto aunque use
 * un código de la lista.
 */
describe("revisión: la traza rehecha y los RAISE", () => {
  const SECRET = "secreto-inventado-4301";

  it("un valor con forma de paso de traza no arrastra a la traza los valores que le siguen", () => {
    // El primer valor es un texto libre de varias líneas; el segundo, el secreto.
    const query = 'update "session" set "name" = $1 where "token" = $2';
    const params = ["x\n    at y", SECRET];
    const error = Object.assign(new Error(`Failed query: ${query}\nparams: ${params}`), {
      query,
      params,
    });
    const out = redact(error) as { message: string; stack: string };
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(out.stack).not.toContain("at y");
    // Sigue diciendo dónde pasó: los pasos de verdad quedan, detrás del mensaje tapado.
    expect(out.stack.startsWith(`Error: ${out.message}\n    at `)).toBe(true);
    expect(out.stack).toContain("log.test.ts");
  });

  it("tampoco la del mensaje de Postgres que se tapa", () => {
    const pg = Object.assign(
      new Error(`invalid input syntax for type uuid: "x\n    at ${SECRET}"`),
      { name: "error", severity: "ERROR", code: "22P02", routine: "string_to_uuid" },
    );
    const out = redact(pg) as { message: string; stack: string };
    expect(out.message).toBe("[redacted]");
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(out.stack.startsWith("error: [redacted]\n    at ")).toBe(true);
    expect(out.stack).toContain("log.test.ts");
  });

  it("un mensaje vacío o repetido en el nombre conserva sus pasos", () => {
    const empty = Object.assign(new Error(""), { severity: "ERROR", code: "22P02" });
    expect((redact(empty) as { stack: string }).stack).toMatch(
      /^Error: \[redacted\]\n {4}at .*log\.test\.ts/,
    );
    // `Error: Err`: el mensaje aparece antes, dentro del nombre; vale la aparición con pasos detrás.
    const inName = Object.assign(new Error("Err"), { severity: "ERROR", code: "22P02" });
    expect((redact(inName) as { stack: string }).stack).toMatch(
      /^Error: \[redacted\]\n {4}at .*log\.test\.ts/,
    );
  });

  it("si la traza no trae el mensaje del error, no se escribe ningún paso", () => {
    const query = "select 1";
    const error = Object.assign(new Error(`Failed query: ${query}\nparams: a\n    at ${SECRET}`), {
      query,
      params: ["a"],
    });
    // Alguien cambió el mensaje con la traza ya armada: no se sabe dónde termina el viejo en ella.
    expect(error.stack).toContain(SECRET);
    error.message = "otro mensaje";
    const out = redact(error) as { stack: string };
    expect(out.stack).toBe("Error: Failed query: select 1");
    // Lo mismo si lo que sigue al mensaje no son solo pasos.
    const odd = Object.assign(new Error("Failed query: q"), { query: "q", params: [] });
    odd.stack = `Error: Failed query: q\nparams: ${SECRET}\n    at paso (archivo.ts:1:1)`;
    expect(redact(odd)).toMatchObject({ stack: "Error: Failed query: q" });
  });

  it.each([
    ["23505", "la clase de la llave repetida"],
    ["23514", "la de la migración 0004, que repite el identificador del espacio"],
    ["57014", "la del plazo vencido"],
  ])("un RAISE con el código %s (%s) no escribe su texto", (code) => {
    const raised = Object.assign(new Error(`workspace ${SECRET} must keep at least one owner`), {
      name: "error",
      severity: "ERROR",
      code,
      routine: "exec_stmt_raise",
      constraint: "member_keep_one_owner",
      table: "member",
    });
    const out = redact(raised) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(out).toMatchObject({
      message: "[redacted]",
      code,
      routine: "exec_stmt_raise",
      constraint: "member_keep_one_owner",
      table: "member",
    });
    expect(String(out.stack)).toContain("    at ");
  });
});
