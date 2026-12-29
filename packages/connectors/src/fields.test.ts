import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  assertFieldValues,
  assertTypedValues,
  type ConnectorField,
  fieldListProblems,
  fieldListSchema,
  parseFieldValues,
  secretKeysOf,
} from "./fields";

const label = { en: "Label", es: "Etiqueta" };

const FIELDS: readonly ConnectorField[] = [
  { key: "host", kind: "text", label, required: true },
  { key: "port", kind: "integer", label, required: false, default: 7000, min: 1, max: 65535 },
  {
    key: "auth",
    kind: "select",
    label,
    required: true,
    default: "password",
    options: [
      { value: "password", label },
      { value: "key", label },
    ],
  },
  {
    key: "password",
    kind: "secret",
    label,
    required: true,
    visibleWhen: { field: "auth", equals: "password" },
  },
  {
    key: "privateKey",
    kind: "secret",
    label,
    required: true,
    multiline: true,
    visibleWhen: { field: "auth", equals: ["key"] },
  },
  { key: "secure", kind: "boolean", label, required: false },
  { key: "note", kind: "text", label, required: false, maxLength: 10 },
];

const problemsOf = (input: unknown) => {
  const result = parseFieldValues(FIELDS, input);
  return result.ok ? [] : result.problems;
};

describe("validar valores contra una lista de campos", () => {
  it("devuelve los valores con sus valores por defecto", () => {
    const result = parseFieldValues(FIELDS, { host: "datos.ejemplo.test", password: "abc" });
    expect(result).toEqual({
      ok: true,
      values: { host: "datos.ejemplo.test", port: 7000, auth: "password", password: "abc" },
    });
  });

  it("los valores devueltos no se pueden cambiar", () => {
    const result = parseFieldValues(FIELDS, { host: "h", password: "abc" });
    expect(result.ok && Object.isFrozen(result.values)).toBe(true);
  });

  it("un texto vacío o nulo cuenta como ausente", () => {
    expect(problemsOf({ host: "", password: "abc" })).toEqual([
      { field: "host", problem: "required" },
    ]);
    expect(problemsOf({ host: "h", password: null })).toEqual([
      { field: "password", problem: "required" },
    ]);
    const result = parseFieldValues(FIELDS, { host: "h", password: "abc", port: "", note: "" });
    expect(result.ok && result.values).toEqual({
      host: "h",
      port: 7000,
      auth: "password",
      password: "abc",
    });
  });

  it("un campo condicional solo existe cuando se cumple su condición", () => {
    // Con llave: la contraseña no se pide, y si viene se descarta.
    const withKey = parseFieldValues(FIELDS, {
      host: "h",
      auth: "key",
      privateKey: "linea 1\nlinea 2",
      password: "sobra",
    });
    expect(withKey.ok && withKey.values).toEqual({
      host: "h",
      port: 7000,
      auth: "key",
      privateKey: "linea 1\nlinea 2",
    });
    expect(problemsOf({ host: "h", auth: "key" })).toEqual([
      { field: "privateKey", problem: "required" },
    ]);
  });

  it("nombra cada campo con problema y su motivo", () => {
    expect(
      problemsOf({
        host: 12,
        port: 70000,
        auth: "token",
        secure: "yes",
        note: "demasiado largo",
        otro: 1,
      }),
    ).toEqual([
      { field: "otro", problem: "unknown_field" },
      { field: "host", problem: "invalid_type" },
      { field: "port", problem: "too_large" },
      { field: "auth", problem: "not_an_option" },
      { field: "secure", problem: "invalid_type" },
      { field: "note", problem: "too_long" },
    ]);
    expect(problemsOf({ host: "h", password: "abc", port: 0 })).toEqual([
      { field: "port", problem: "too_small" },
    ]);
    expect(problemsOf({ host: "h", password: "abc", port: 1.5 })).toEqual([
      { field: "port", problem: "invalid_type" },
    ]);
    expect(problemsOf({ host: "h", password: "abc", port: "7000" })).toEqual([
      { field: "port", problem: "invalid_type" },
    ]);
  });

  it("un campo de una línea no acepta saltos de línea ni caracteres de control", () => {
    expect(problemsOf({ host: "a\r\nX-Otra: 1", password: "abc" })).toEqual([
      { field: "host", problem: "invalid_characters" },
    ]);
    expect(problemsOf({ host: "h", password: "a\u0000b" })).toEqual([
      { field: "password", problem: "invalid_characters" },
    ]);
    // Tampoco los del segundo bloque de control ni los separadores de línea y de párrafo.
    for (const odd of ["a\u0085b", "a\u009fb", "a\u2028b", "a\u2029b", "a\u007fb"]) {
      expect(problemsOf({ host: odd, password: "abc" })).toEqual([
        { field: "host", problem: "invalid_characters" },
      ]);
      expect(problemsOf({ host: "h", auth: "key", privateKey: odd })).toEqual([
        { field: "privateKey", problem: "invalid_characters" },
      ]);
    }
    // Las letras con tilde y los demás alfabetos no son caracteres de control.
    expect(problemsOf({ host: "año-東京.ejemplo.test", password: "abc" })).toEqual([]);
    // En uno de varias líneas, el salto sí; el resto de los caracteres de control, no.
    expect(problemsOf({ host: "h", auth: "key", privateKey: "a\n\tb\r\n" })).toEqual([]);
    expect(problemsOf({ host: "h", auth: "key", privateKey: "a\u0007b" })).toEqual([
      { field: "privateKey", problem: "invalid_characters" },
    ]);
  });

  it("lo que no es un objeto se rechaza entero", () => {
    for (const input of [null, "x", 12, [], new Map()]) {
      expect(problemsOf(input)).toEqual([{ field: "", problem: "invalid_type" }]);
    }
  });

  it("no se confunde con las claves que todo objeto ya trae", () => {
    // `constructor` existe en cualquier objeto: no es un valor que alguien haya escrito.
    const fields: ConnectorField[] = [{ key: "name", kind: "text", label, required: false }];
    expect(parseFieldValues(fields, {})).toEqual({ ok: true, values: {} });
    expect(parseFieldValues(fields, JSON.parse('{"__proto__": {"name": "x"}}'))).toEqual({
      ok: false,
      problems: [{ field: "__proto__", problem: "unknown_field" }],
    });
  });

  it("el error nombra los campos y nunca trae un valor", () => {
    let thrown: unknown;
    try {
      assertFieldValues(FIELDS, { host: "h", password: 123456789, note: "secreto-largo-123" });
    } catch (error) {
      thrown = error;
    }
    expect(isAppError(thrown)).toBe(true);
    if (!isAppError(thrown)) return;
    expect(thrown.code).toBe("validation_failed");
    expect(thrown.details).toEqual({
      reason: "invalid_fields",
      problems: [
        { field: "password", problem: "invalid_type" },
        { field: "note", problem: "too_long" },
      ],
    });
    const everything = JSON.stringify([thrown.message, thrown.details]);
    expect(everything).not.toContain("123456789");
    expect(everything).not.toContain("secreto-largo-123");
    expect(assertFieldValues(FIELDS, { host: "h", password: "abc" })).toMatchObject({ host: "h" });
  });

  it("dice cuáles campos son secretos", () => {
    expect(secretKeysOf(FIELDS)).toEqual(["password", "privateKey"]);
  });
});

describe("declarar una lista de campos", () => {
  it("la lista de ejemplo es válida y coherente", () => {
    expect(fieldListSchema.safeParse(FIELDS).success).toBe(true);
    expect(fieldListProblems(FIELDS)).toEqual([]);
  });

  it("el esquema rechaza un campo mal declarado", () => {
    const bad: unknown[] = [
      { key: "Host", kind: "text", label, required: true },
      { key: "constructor", kind: "text", label, required: true },
      { key: "host", kind: "text", label: { en: "Only English" }, required: true },
      { key: "host", kind: "text", label, required: true, extra: 1 },
      { key: "host", kind: "password", label, required: true },
      { key: "host", kind: "text", label },
      { key: "pick", kind: "select", label, required: true, options: [] },
      { key: "pass", kind: "secret", label, required: true, default: "abc" },
    ];
    for (const field of bad) {
      expect(fieldListSchema.safeParse([field]).success, JSON.stringify(field)).toBe(false);
    }
  });

  it("encuentra lo que el esquema no ve campo por campo", () => {
    const option = { value: "a", label };
    const problems = fieldListProblems([
      { key: "mode", kind: "select", label, required: true, options: [option, option] },
      { key: "mode", kind: "text", label, required: false },
      { key: "limit", kind: "integer", label, required: false, min: 10, max: 1, default: 50 },
      { key: "pick", kind: "select", label, required: false, options: [option], default: "z" },
      { key: "token", kind: "secret", label, required: true },
      {
        key: "a",
        kind: "text",
        label,
        required: false,
        visibleWhen: { field: "later", equals: "x" },
      },
      {
        key: "b",
        kind: "text",
        label,
        required: false,
        visibleWhen: { field: "token", equals: "x" },
      },
      {
        key: "c",
        kind: "text",
        label,
        required: false,
        visibleWhen: { field: "pick", equals: "nunca" },
      },
    ]);
    expect(problems).toEqual([
      '"mode" repeats an option',
      'field "mode" is declared twice',
      '"limit" has min greater than max',
      '"limit" has a default that its own rules reject',
      '"pick" has a default that its own rules reject',
      '"a" depends on "later", which is not declared before it',
      '"b" cannot depend on a secret field',
      '"c" depends on a value that "pick" can never have',
    ]);
  });
});

describe("the addresses a person types", () => {
  const ADDRESSES: readonly ConnectorField[] = [
    { key: "host", kind: "text", label, required: true, format: "server" },
    { key: "replicas", kind: "text", label, required: false, format: "servers" },
    { key: "own", kind: "boolean", label, required: false },
    {
      key: "url",
      kind: "text",
      label,
      required: false,
      format: "web_address",
      visibleWhen: { field: "own", equals: true },
    },
    { key: "note", kind: "text", label, required: false },
  ];
  const PASTED = "db://reader:invented-secret-77@db.example.test";
  const failure = (work: () => unknown): unknown => {
    try {
      work();
    } catch (error) {
      if (isAppError(error)) {
        expect(JSON.stringify([error.message, error.details])).not.toContain("invented");
        return error.details.problems;
      }
      throw error;
    }
    throw new Error("expected it to fail");
  };

  it("each one has to have the form its field declares, and the error does not repeat it", () => {
    const input = { host: PASTED, replicas: PASTED, own: true, url: PASTED, note: PASTED };
    expect(failure(() => assertTypedValues(ADDRESSES, input))).toEqual([
      { field: "host", problem: "not_a_server" },
      { field: "replicas", problem: "not_a_server_list" },
      { field: "url", problem: "not_a_web_address" },
    ]);
    const good = {
      host: "db.example.test",
      replicas: "one.example.test:7000",
      own: true,
      url: "https://api.example.test/v2",
      note: PASTED,
    };
    expect(assertTypedValues(ADDRESSES, good)).toEqual(good);
  });

  it("a field that does not apply is not checked", () => {
    expect(assertTypedValues(ADDRESSES, { host: "db", url: PASTED })).toEqual({ host: "db" });
  });

  it("what was stored is still read, and passes while nobody changes it", () => {
    const stored = { host: PASTED };
    expect(assertFieldValues(ADDRESSES, stored)).toEqual(stored);
    expect(assertTypedValues(ADDRESSES, { host: PASTED, note: "x" }, stored)).toEqual({
      host: PASTED,
      note: "x",
    });
    expect(failure(() => assertTypedValues(ADDRESSES, { host: `${PASTED}/x` }, stored))).toEqual([
      { field: "host", problem: "not_a_server" },
    ]);
  });

  it.each([{}, { replicas: "" }, { replicas: null }, { replicas: undefined }])(
    "a stored address without its form is asked for again instead of being lost: %j",
    (typed) => {
      const stored = { host: "db", replicas: PASTED };
      expect(failure(() => assertTypedValues(ADDRESSES, { host: "db", ...typed }, stored))).toEqual(
        [{ field: "replicas", problem: "address_required" }],
      );
    },
  );

  it("a stored address goes away without asking when its field stops applying or it was good", () => {
    const hidden = { host: "db", own: true, url: PASTED };
    expect(assertTypedValues(ADDRESSES, { host: "db", own: false }, hidden)).toEqual({
      host: "db",
      own: false,
    });
    expect(assertTypedValues(ADDRESSES, { host: "db" }, { host: "db", replicas: "one" })).toEqual({
      host: "db",
    });
  });

  it("the declaration has to agree with itself", () => {
    const base = { kind: "text", label, required: false } as const;
    expect(
      fieldListProblems([
        { ...base, key: "a", format: "server", multiline: true },
        { ...base, key: "b", format: "server", default: "db:1" },
        { ...base, key: "c", format: "web_address", example: "api.example.test" },
      ]),
    ).toEqual([
      '"a" is an address and accepts several lines',
      '"b" has a default without the form it declares',
      '"c" has an example without the form it declares',
    ]);
    expect(fieldListSchema.safeParse([{ ...base, key: "a", format: "email" }]).success).toBe(false);
  });
});
