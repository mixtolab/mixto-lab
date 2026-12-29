import type { TestReport } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  errorsByField,
  type FormField,
  fieldErrorKey,
  groupFields,
  initialValues,
  isTestReport,
  leavesUnencrypted,
  minutesToWait,
  parseApiProblem,
  secretsToRewrite,
  stepViews,
  toConfig,
  visibleFields,
} from "./connector-form";

const field = (over: Partial<FormField> & Pick<FormField, "key" | "kind">): FormField => ({
  label: over.key,
  required: false,
  advanced: false,
  multiline: false,
  options: [],
  ...over,
});

// A made-up connector: nothing of what follows names a real one.
const FIELDS: FormField[] = [
  field({ key: "host", kind: "text", required: true }),
  field({ key: "port", kind: "integer", default: 7000 }),
  field({ key: "token", kind: "secret", required: true }),
  field({ key: "note", kind: "secret" }),
  field({
    key: "mode",
    kind: "select",
    default: "plain",
    options: [
      { value: "plain", label: "Plain" },
      { value: "tls", label: "TLS" },
    ],
    advanced: true,
  }),
  field({
    key: "ca",
    kind: "text",
    multiline: true,
    advanced: true,
    visibleWhen: { field: "mode", equals: ["tls"] },
  }),
  field({ key: "compress", kind: "boolean", default: true }),
];

describe("campos visibles y avanzados", () => {
  const keys = (fields: FormField[], values: Record<string, string | boolean>) =>
    visibleFields(fields, values).map((f) => f.key);

  it("un campo con condición solo aparece cuando se cumple", () => {
    const plain = initialValues(FIELDS);
    expect(keys(FIELDS, plain)).not.toContain("ca");
    expect(keys(FIELDS, { ...plain, mode: "tls" })).toContain("ca");
  });

  it("pliega los avanzados aparte", () => {
    const { main, advanced } = groupFields(FIELDS, { ...initialValues(FIELDS), mode: "tls" });
    expect(main.map((f) => f.key)).toEqual(["host", "port", "token", "note", "compress"]);
    expect(advanced.map((f) => f.key)).toEqual(["mode", "ca"]);
  });

  it("una condición con un número compara por el texto escrito", () => {
    const numbered = [
      field({ key: "port", kind: "integer" }),
      field({ key: "x", kind: "text", visibleWhen: { field: "port", equals: [7000] } }),
    ];
    expect(keys(numbered, { port: "7000" })).toEqual(["port", "x"]);
    expect(keys(numbered, { port: "7001" })).toEqual(["port"]);
    expect(keys(numbered, {})).toEqual(["port"]);
  });

  // A chain of conditions: the key depends on "use key", which depends on the mode.
  const CHAIN: FormField[] = [
    field({
      key: "mode",
      kind: "select",
      default: "direct",
      options: [
        { value: "direct", label: "Direct" },
        { value: "tunnel", label: "Tunnel" },
      ],
    }),
    field({ key: "useKey", kind: "boolean", visibleWhen: { field: "mode", equals: ["tunnel"] } }),
    field({
      key: "key",
      kind: "secret",
      required: true,
      visibleWhen: { field: "useKey", equals: [true] },
    }),
  ];

  it("un campo oculto no deja a la vista a los que dependen de él", () => {
    const tunnel = { ...initialValues(CHAIN), mode: "tunnel", useKey: true, key: "k" };
    expect(keys(CHAIN, tunnel)).toEqual(["mode", "useKey", "key"]);
    // On going back to direct mode, "use key" stays checked but hidden: the key no longer applies.
    const direct = { ...tunnel, mode: "direct" };
    expect(keys(CHAIN, direct)).toEqual(["mode"]);
    expect(toConfig(CHAIN, direct)).toEqual({ mode: "direct" });
  });

  it("un campo vacío cuenta con su valor por defecto para los que dependen de él", () => {
    const fields = [
      CHAIN[0] as FormField,
      field({ key: "path", kind: "text", visibleWhen: { field: "mode", equals: ["direct"] } }),
    ];
    // The server puts "direct" on the empty mode, and with that "path" applies.
    expect(keys(fields, { mode: "", path: "" })).toEqual(["mode", "path"]);
  });
});

describe("valores de partida y lo que se envía", () => {
  it("parte de los valores por defecto y deja los secretos vacíos", () => {
    expect(initialValues(FIELDS)).toEqual({
      host: "",
      port: "7000",
      token: "",
      note: "",
      mode: "plain",
      ca: "",
      compress: true,
    });
  });

  it("parte de lo guardado, y un secreto guardado nunca vuelve", () => {
    const values = initialValues(FIELDS, { host: "db.example", port: 7001, token: "no" });
    expect(values.host).toBe("db.example");
    expect(values.port).toBe("7001");
    expect(values.token).toBe("");
  });

  it("envía solo lo visible y con valor, con los enteros como número", () => {
    const values = { ...initialValues(FIELDS), host: "  db.example ", token: " s3 ", ca: "x" };
    expect(toConfig(FIELDS, values)).toEqual({
      host: "db.example",
      port: 7000,
      token: " s3 ",
      mode: "plain",
      compress: true,
    });
  });

  it("un entero que no es número se envía tal cual para que el servidor lo marque", () => {
    const values = { ...initialValues(FIELDS), port: "abc" };
    expect(toConfig(FIELDS, values).port).toBe("abc");
  });

  it("sin secretos, para comparar los datos legibles", () => {
    const values = { ...initialValues(FIELDS), host: "h", token: "t" };
    expect(Object.keys(toConfig(FIELDS, values, { secrets: false }))).not.toContain("token");
  });
});

describe("secretos guardados que hay que escribir de nuevo", () => {
  const original = initialValues(FIELDS, { host: "db.example", port: 7000, mode: "plain" });

  it("sin cambios en los datos legibles no hay que escribir ninguno", () => {
    expect(secretsToRewrite(FIELDS, ["token"], original, { ...original, token: "nuevo" })).toEqual(
      [],
    );
  });

  it("si cambia un dato legible, hay que escribir cada secreto guardado", () => {
    expect(
      secretsToRewrite(FIELDS, ["token", "note"], original, { ...original, host: "otro.example" }),
    ).toEqual(["token", "note"]);
  });

  it("sin secretos guardados no hay nada que reescribir", () => {
    expect(secretsToRewrite(FIELDS, [], original, { ...original, host: "otro" })).toEqual([]);
  });

  it("vaciar un campo que vuelve a su valor por defecto no es un cambio", () => {
    // The server saves 7000 and "plain" for the empty: the readable data stay the same.
    const emptied = { ...original, port: "", mode: "" };
    expect(secretsToRewrite(FIELDS, ["token"], original, emptied)).toEqual([]);
    expect(secretsToRewrite(FIELDS, ["token"], original, { ...original, port: " 7000 " })).toEqual(
      [],
    );
    expect(secretsToRewrite(FIELDS, ["token"], original, { ...original, port: "7001" })).toEqual([
      "token",
    ]);
  });

  it("si lo guardado no se pudo leer, se escriben todos aunque nada cambie", () => {
    expect(secretsToRewrite(FIELDS, ["token", "note"], original, original, true)).toEqual([
      "token",
      "note",
    ]);
    // A saved secret that is not a field of the connector today is not asked.
    expect(secretsToRewrite(FIELDS, ["gone"], original, original, true)).toEqual([]);
  });
});

describe("respuestas de error de la API", () => {
  const body = (code: string, details: object = {}) => ({
    error: { code, message: "x", details },
  });

  it("secrets_required nombra los campos que faltan", () => {
    expect(
      parseApiProblem(
        body("validation_failed", {
          reason: "secrets_required",
          problems: [
            { field: "token", problem: "required" },
            { field: "note", problem: "required" },
          ],
        }),
      ),
    ).toEqual({ kind: "secrets_required", fields: ["token", "note"] });
  });

  it("newer_version", () => {
    expect(parseApiProblem(body("validation_failed", { reason: "newer_version" }))).toEqual({
      kind: "newer_version",
    });
  });

  it("no_catalog", () => {
    expect(parseApiProblem(body("validation_failed", { reason: "no_catalog" }))).toEqual({
      kind: "no_catalog",
    });
  });

  it("problemas por campo", () => {
    const problem = parseApiProblem(
      body("validation_failed", {
        reason: "invalid_fields",
        problems: [
          { field: "host", problem: "required" },
          { field: "port", problem: "too_large" },
        ],
      }),
    );
    expect(problem.kind).toBe("fields");
    if (problem.kind === "fields") {
      expect(errorsByField(problem.problems)).toEqual({ host: "required", port: "tooLarge" });
    }
  });

  it("el plazo y los demás errores de la fuente traen su clase", () => {
    expect(parseApiProblem(body("source_error", { errorClass: "timeout" }))).toEqual({
      kind: "source",
      errorClass: "timeout",
    });
    expect(parseApiProblem(body("source_error"))).toEqual({
      kind: "source",
      errorClass: "unavailable",
    });
  });

  it("un error de la fuente trae qué hacer, si el conector lo dice con su forma", () => {
    const help = { text: { es: "Crea otra cuenta.", en: "Create another account." }, code: "x;" };
    expect(parseApiProblem(body("source_error", { errorClass: "permission", help }))).toEqual({
      kind: "source",
      errorClass: "permission",
      help,
    });
    expect(
      parseApiProblem(body("source_error", { errorClass: "permission", help: "otra cosa" })),
    ).toEqual({ kind: "source", errorClass: "permission" });
  });

  it("el límite de pruebas dice cuánto esperar; sin ese dato es un error general", () => {
    expect(
      parseApiProblem(
        body("rate_limited", { reason: "connection_test_limit", retryAfterSeconds: 540 }),
      ),
    ).toEqual({ kind: "rate_limited", retryAfterSeconds: 540 });
    expect(parseApiProblem(body("rate_limited", { reason: "connection_busy" }))).toEqual({
      kind: "other",
    });
    expect(parseApiProblem(body("rate_limited", { retryAfterSeconds: 0 }))).toEqual({
      kind: "other",
    });
  });

  it("la espera se dice en minutos, hacia arriba y nunca menos de uno", () => {
    expect(minutesToWait(1)).toBe(1);
    expect(minutesToWait(60)).toBe(1);
    expect(minutesToWait(61)).toBe(2);
    expect(minutesToWait(3600)).toBe(60);
  });

  it("una conexión que usan datasets dice cuántos, o que no se contó", () => {
    expect(parseApiProblem(body("conflict", { reason: "in_use", datasets: 2 }))).toEqual({
      kind: "in_use",
      datasets: 2,
    });
    expect(parseApiProblem(body("conflict", { reason: "in_use", datasets: null }))).toEqual({
      kind: "in_use",
      datasets: null,
    });
  });

  it("una conexión con una tabla cargándose no se confunde con un nombre repetido", () => {
    expect(parseApiProblem(body("conflict", { reason: "loading" }))).toEqual({ kind: "loading" });
  });

  it("permisos, ausencia, nombre repetido y lo desconocido", () => {
    expect(parseApiProblem(body("forbidden")).kind).toBe("forbidden");
    expect(parseApiProblem(body("not_found")).kind).toBe("not_found");
    expect(parseApiProblem(body("unauthenticated")).kind).toBe("unauthenticated");
    expect(parseApiProblem(body("conflict")).kind).toBe("name_taken");
    expect(parseApiProblem(body("internal")).kind).toBe("other");
    expect(parseApiProblem(null).kind).toBe("other");
    expect(parseApiProblem("texto").kind).toBe("other");
    expect(parseApiProblem({ error: { code: 5 } }).kind).toBe("other");
  });

  it("cada motivo de campo tiene su clave de idioma", () => {
    expect(fieldErrorKey("required")).toBe("required");
    expect(fieldErrorKey("too_long")).toBe("tooLong");
    expect(fieldErrorKey("not_an_option")).toBe("notAnOption");
    expect(fieldErrorKey("not_a_server")).toBe("notAServer");
    expect(fieldErrorKey("not_a_server_list")).toBe("notAServerList");
    expect(fieldErrorKey("not_a_web_address")).toBe("notAWebAddress");
    expect(fieldErrorKey("address_required")).toBe("addressRequired");
    expect(fieldErrorKey("algo_nuevo")).toBe("invalid");
  });
});

describe("lo que deja la conexión sin cifrar", () => {
  const encryption = (over: Partial<FormField> = {}) =>
    field({
      key: "encryption",
      kind: "select",
      default: "on",
      options: [
        { value: "on", label: "On" },
        { value: "off", label: "Off", unencrypted: true },
      ],
      ...over,
    });

  it("se advierte solo con la opción que lo hace", () => {
    expect(leavesUnencrypted(encryption(), { encryption: "off" })).toBe(true);
    expect(leavesUnencrypted(encryption(), { encryption: "on" })).toBe(false);
    const host = field({ key: "host", kind: "text" });
    expect(leavesUnencrypted(host, { host: "off" })).toBe(false);
  });

  it("sin elegir, cuenta el valor por defecto", () => {
    expect(leavesUnencrypted(encryption(), {})).toBe(false);
    expect(leavesUnencrypted(encryption({ default: "off" }), { encryption: "" })).toBe(true);
  });
});

describe("el diagnóstico por pasos", () => {
  const report: TestReport = {
    ok: false,
    steps: [
      { step: "resolve", status: "passed" },
      {
        step: "connect",
        status: "failed",
        error: {
          errorClass: "unavailable",
          message: "Could not connect",
          sourceMessage: "refused",
        },
      },
      { step: "authenticate", status: "skipped" },
    ],
    writeAccess: "unknown",
  };

  it("muestra los pasos en orden, con la clase y el mensaje de la fuente solo donde falló", () => {
    expect(stepViews(report)).toEqual([
      { step: "resolve", status: "passed" },
      { step: "connect", status: "failed", errorClass: "unavailable", sourceMessage: "refused" },
      { step: "authenticate", status: "skipped" },
    ]);
  });

  it("lleva la ayuda del conector, y no da por buena una que no lo es", () => {
    const help = { text: { es: "Usa otra cuenta.", en: "Use another account." } };
    const error = { errorClass: "permission" as const, message: "no", help };
    const rejected = {
      ok: false,
      steps: [{ step: "read" as const, status: "failed" as const, error }],
      writeAccess: "unknown" as const,
    };
    expect(isTestReport(rejected)).toBe(true);
    expect(stepViews(rejected)).toEqual([
      { step: "read", status: "failed", errorClass: "permission", help },
    ]);
    const broken = { ...rejected.steps[0], error: { ...error, help: { text: 1 } } };
    expect(isTestReport({ ...rejected, steps: [broken] })).toBe(false);
  });

  it("no da por bueno lo que llega por la red sin mirarlo", () => {
    expect(isTestReport(report)).toBe(true);
    expect(isTestReport({ ok: true })).toBe(false);
    expect(isTestReport({ ok: true, steps: [{ step: 1 }] })).toBe(false);
    expect(isTestReport(null)).toBe(false);
    // The screen chooses texts and styles with these values: an unknown one does not pass.
    const step = { step: "connect", status: "passed" };
    expect(isTestReport({ ok: true, steps: [step], writeAccess: "unknown" })).toBe(true);
    expect(isTestReport({ ok: true, steps: [step] })).toBe(false);
    expect(isTestReport({ ok: true, steps: [step], writeAccess: "maybe" })).toBe(false);
    expect(
      isTestReport({ ok: true, steps: [{ ...step, status: "odd" }], writeAccess: "unknown" }),
    ).toBe(false);
    expect(
      isTestReport({ ok: true, steps: [{ ...step, error: "x" }], writeAccess: "unknown" }),
    ).toBe(false);
    expect(
      isTestReport({ ok: true, steps: [step], writeAccess: "detected", queriesRefused: "yes" }),
    ).toBe(false);
    expect(
      isTestReport({ ok: true, steps: [step], writeAccess: "detected", queriesRefused: true }),
    ).toBe(true);
    expect(
      isTestReport({ ok: true, steps: [step], writeAccess: "unknown", sourceVersion: 5 }),
    ).toBe(false);
  });
});
