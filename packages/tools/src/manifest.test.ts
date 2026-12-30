import { PERMISSION_KEYS } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  checkToolDefinition,
  openValue,
  scopeAllows,
  TOOL_EFFECTS,
  TOOL_PERMISSIONS,
  TOOL_SCOPES,
} from "./manifest";
import { draftNote, listNotebooks, readNotebook } from "./testing";

const reasons = (definition: unknown) =>
  checkToolDefinition(definition).map((p) => `${p.path} ${p.reason}`);

const withManifest = (tool: { manifest: object }, change: object) => ({
  ...tool,
  manifest: { ...tool.manifest, ...change },
});

describe("lo que un agente nunca puede pedir", () => {
  it("no hay una cuarta clase de efecto", () => {
    expect(TOOL_EFFECTS).toEqual(["read_structure", "read_data", "write_draft"]);
    expect(reasons(withManifest(draftNote, { effect: "publish" }))).toEqual([
      "/manifest/effect not_allowed",
    ]);
  });

  it("ningún permiso de administración vale en una herramienta", () => {
    const outside = PERMISSION_KEYS.filter((p) => !TOOL_PERMISSIONS.some((own) => own === p));
    expect(outside).toEqual([
      "connection.manage",
      "agent.configure",
      "member.manage",
      "audit.view",
      "workspace.configure",
      "workspace.own",
      "data_access.manage",
      "sensitive_data.view",
      "content.verify",
    ]);
    for (const permission of outside) {
      expect(reasons(withManifest(listNotebooks, { permissions: [permission] }))).toEqual([
        "/manifest/permissions/0 not_allowed",
      ]);
    }
  });

  it("un ámbito alcanza para su clase y las de abajo", () => {
    const table = TOOL_SCOPES.map((scope) => TOOL_EFFECTS.map((e) => scopeAllows(scope, e)));
    expect(table).toEqual([
      [true, false, false],
      [true, true, false],
      [true, true, true],
    ]);
    // A saved scope this version does not know gives nothing.
    expect(scopeAllows(JSON.parse('"toString"'), "read_structure")).toBe(false);
  });
});

/** It converts without saying into what. */
const codec = { decode: (value: string): unknown => value, encode: String };

describe("la revisión de una definición", () => {
  it("acepta las de ejemplo", () => {
    for (const tool of [listNotebooks, readNotebook, draftNote]) expect(reasons(tool)).toEqual([]);
  });

  it("rechaza lo que no es una definición", () => {
    expect(reasons(null)).toEqual([" not_an_object"]);
    expect(reasons({ ...draftNote, run: "run" })).toEqual(["/run not_a_function"]);
    expect(reasons({ ...draftNote, input: {}, output: undefined })).toEqual([
      "/input not_a_schema",
      "/output not_a_schema",
    ]);
  });

  it("revisa el nombre, los textos y los topes", () => {
    const bad = withManifest(draftNote, {
      name: "Draft.Note",
      title: { es: "Escribir" },
      description: "Corta",
      limits: { ...draftNote.manifest.limits, timeoutMs: 0, perMinute: 1.5 },
    });
    expect(reasons(bad)).toEqual([
      "/manifest/name bad_format",
      "/manifest/title/en required",
      "/manifest/description too_short",
      "/manifest/limits/timeoutMs too_small",
      "/manifest/limits/perMinute wrong_type",
    ]);
  });

  it("escribir un borrador pide un permiso de edición, y ninguno se repite", () => {
    expect(reasons(withManifest(draftNote, { permissions: ["page.view", "page.view"] }))).toEqual([
      "/manifest/permissions/1 duplicate_permission",
      "/manifest/permissions write_without_edit_permission",
    ]);
  });

  it("un objeto abierto o un valor sin describir no pasan, a ninguna profundidad", () => {
    const input = z.strictObject({
      loose: z.looseObject({ a: z.string().describe("A.") }).describe("Suelto."),
      silent: z.array(z.object({ a: z.string().describe("A.") })).describe("Quita claves."),
      any: z.any().describe("Cualquiera."),
      map: z.record(z.string(), z.unknown()).describe("Mapa abierto."),
      either: z.union([z.string(), z.array(z.unknown())]).describe("Una u otra."),
      fine: z.record(z.string(), z.number()).describe("Mapa cerrado."),
      marked: openValue("Un documento con su propia revisión."),
      markedMaybe: openValue("Otro.").optional(),
    });
    expect(reasons({ ...draftNote, input })).toEqual([
      "/input/loose open_object",
      "/input/silent/* open_object",
      "/input/any open_value",
      "/input/map open_object",
      "/input/either/* open_value",
    ]);
  });

  it("un valor abierto lo es de cualquier forma que se escriba", () => {
    const open: Record<string, z.ZodType> = {
      unknown: z.unknown(),
      readonly: z.unknown().readonly(),
      examples: z.unknown().meta({ examples: [1] }),
      deprecated: z.any().meta({ deprecated: true }),
      "con nombre": z.unknown().meta({ id: "tool_test_open_value" }),
      // What the annotation says is not what Zod checks.
      "dice que es un texto": z.unknown().meta({ type: "string" }),
      "con valor por defecto": z.unknown().default(1),
      "que admite nulo": z.unknown().readonly().nullable(),
      "en un arreglo": z.array(z.unknown().readonly()),
      "en una tupla": z.tuple([z.string()], z.unknown().readonly()),
      "en una unión": z.union([z.string(), z.unknown().readonly()]),
      "en un objeto": z.strictObject({ inside: z.any().readonly() }),
      "como resto": z.strictObject({}).catchall(z.unknown().readonly()),
      "en un diccionario": z.record(z.string(), z.unknown().meta({ examples: [1] })),
      "un arreglo que dice que no": z.array(z.unknown()).meta({ items: { type: "string" } }),
      "un objeto que dice que no": z.looseObject({}).meta({ additionalProperties: false }),
      json: z.json(),
      "json en una lista": z.array(z.json()),
      // It goes in described and comes out as anything, or the other way round.
      "convertido al salir": z.codec(z.string(), z.unknown(), codec),
      "encadenado al salir": z.string().pipe(z.any()),
      "convertido en una lista": z.array(z.codec(z.string(), z.unknown(), codec)),
      "convertido en un objeto abierto": z.codec(z.string(), z.looseObject({}), {
        decode: () => ({}),
        encode: () => "",
      }),
      "abierto al entrar": z.codec(z.unknown(), z.string(), { decode: String, encode: String }),
      "marcado al entrar": openValue("Un documento.").pipe(z.unknown()),
    };
    for (const [name, value] of Object.entries(open)) {
      const output = z.strictObject({ value });
      // A default value also brings its own warning.
      const isOpen = (line: string) => / open_(value|object)$/.test(line);
      const found = reasons({ ...draftNote, output }).filter(isOpen);
      expect(found, name).toHaveLength(1);
      expect(found[0], name).toMatch(/^\/output\//);
      const drawn = reasons({ ...draftNote, screen: { kind: "text", schema: output } });
      expect(drawn.filter(isOpen), name).toEqual(
        found.map((line) => line.replace(/^\/output\//, "/screen/schema/")),
      );
    }
  });

  it("de la entrada cuenta lo que manda el agente; de la salida, lo que se entrega", () => {
    const text = z.codec(z.string(), z.unknown(), codec).describe("Un texto.");
    // What `run` receives does not travel anywhere.
    expect(reasons({ ...draftNote, input: z.strictObject({ text }) })).toEqual([]);

    // A value converted and described on both sides passes.
    const length = z.codec(z.string(), z.number(), {
      decode: (value) => value.length,
      encode: String,
    });
    expect(reasons({ ...draftNote, output: z.strictObject({ length }) })).toEqual([]);

    // An object goes in and a text comes out: the response would not carry an object.
    const output = z.codec(z.strictObject({ draft: z.string() }), z.string(), {
      decode: ({ draft }) => draft,
      encode: (draft) => ({ draft }),
    });
    expect(reasons({ ...draftNote, output })).toEqual(["/output not_an_object_schema"]);
    // And the other way round: the agent reads that a text is delivered, so neither.
    const parsed = z.codec(z.string(), z.strictObject({ draft: z.string() }), {
      decode: (draft) => ({ draft }),
      encode: ({ draft }) => draft,
    });
    expect(reasons({ ...draftNote, output: parsed })).toEqual(["/output not_an_object_schema"]);
  });

  it("lo que se entrega sale de `run`: el esquema no pone un valor suyo", () => {
    // `JSON.parse` gives `any`: TypeScript lets it be put where a text was declared.
    const wrong = () => JSON.parse('{"fila":1}');
    const text = z.string();
    const filled = {
      "por defecto": text.default(""),
      "por defecto, de otro tipo": text.default(wrong()),
      "por defecto, revisado": text.prefault(""),
      "si falla": text.catch(""),
      "si falla, de otro tipo": text.catch(wrong),
      "y opcional": text.default("").optional(),
      "y admite nulo": text.catch("").nullable(),
      "y de solo lectura": text.catch("").readonly(),
      "y obligatorio": text.default("").nonoptional(),
      "con otra comprobación": text.default("").refine(() => true),
      "en una lista": z.array(text.catch("")),
      "en un objeto": z.strictObject({ text: text.default("") }),
      "en una unión": z.union([z.number(), text.catch("")]),
      "en un diccionario": z.record(z.string(), text.catch("")),
      "llamado después": z.lazy(() => text.catch("")),
      "encadenado al salir": text.pipe(text.catch("")),
    };
    for (const [name, value] of Object.entries(filled)) {
      const output = z.strictObject({ value });
      const found = reasons({ ...draftNote, output });
      expect(found, name).toHaveLength(1);
      expect(found[0], name).toMatch(/^\/output\/value.* filled_value$/);
      expect(reasons({ ...draftNote, screen: { kind: "text", schema: output } })[0], name).toMatch(
        /^\/screen\/schema\/value.* filled_value$/,
      );
    }
    // In the input yes: it is how the agent is told what happens if it does not send it.
    const input = z.strictObject({ text: text.default("").describe("Un texto.") });
    expect(reasons({ ...draftNote, input })).toEqual([]);

    const promised = z.strictObject({ text: z.promise(text) });
    expect(reasons({ ...draftNote, output: promised })).toEqual(["/output cannot_publish"]);
  });

  it("lo que está descrito pasa, también si se llama a sí mismo por un campo con nombre", () => {
    type Group = { name: string; groups: Record<string, Group> };
    const group: z.ZodType<Group> = z.lazy(() =>
      z.strictObject({ name: z.string(), groups: z.record(z.string(), group) }),
    );
    const closed: Record<string, z.ZodType> = {
      group,
      tuple: z.tuple([z.string(), z.number()]),
      never: z.never().optional(),
      literal: z.literal(["a", 1]),
      dictionary: z.record(z.string(), z.array(z.union([z.string(), z.null()]))),
      marked: openValue("Un documento."),
      "marcado y anotado": openValue("Un documento.").describe("Otro texto.").readonly().nullable(),
      "un diccionario de marcados": z.record(z.string(), openValue("Un documento.")),
    };
    for (const [name, value] of Object.entries(closed)) {
      expect(reasons({ ...draftNote, output: z.strictObject({ value }) }), name).toEqual([]);
    }
  });

  it("también en la salida, en la pantalla y en un esquema que se llama a sí mismo", () => {
    type Tree = { name: string; children: Tree[] };
    const tree: z.ZodType<Tree> = z.lazy(() =>
      z.object({ name: z.string(), children: z.array(tree) }),
    );
    const bad = {
      ...draftNote,
      output: z.strictObject({ draft: z.string(), tree }),
      screen: { kind: "drawing", schema: z.any() },
    };
    expect(reasons(bad)).toEqual([
      "/output/$defs/__schema0 open_object",
      "/screen/kind not_allowed",
      "/screen/schema open_value",
    ]);
  });

  it("cada campo de la entrada lleva su descripción, también adentro y si admite nulo", () => {
    const input = z.strictObject({
      a: z.string(),
      b: z.strictObject({ c: z.string() }).describe("Un grupo."),
      d: z.string().describe("Con nulo.").nullable(),
      e: z.string().describe("Con valor.").default("x"),
    });
    expect(reasons({ ...draftNote, input })).toEqual([
      "/input/a missing_description",
      "/input/b/c missing_description",
    ]);
  });

  it("lo que un agente no podría leer no se publica", () => {
    const input = z.strictObject({ when: z.date().describe("Cuándo.") });
    expect(reasons({ ...draftNote, input })).toEqual(["/input cannot_publish"]);
    expect(reasons({ ...draftNote, input: z.string() })).toEqual(["/input not_an_object_schema"]);
    // A transformation in the output: the published schema would not say what comes out.
    const output = z.strictObject({ draft: z.string().transform((text) => text.length) });
    expect(reasons({ ...draftNote, output })).toEqual(["/output cannot_publish"]);
  });

  it("la lista que se acorta existe, es obligatoria, admite quedar corta y tiene tope", () => {
    const { limits, list } = readNotebook.manifest;
    const named = withManifest(readNotebook, { list: { ...list, field: "toString" } });
    expect(reasons(named)).toEqual(["/manifest/list/field unknown_list"]);
    const rows = z.array(z.strictObject({ label: z.string() }));
    expect(reasons({ ...readNotebook, output: z.strictObject({ rows: rows.optional() }) })).toEqual(
      ["/manifest/list/field unknown_list"],
    );
    expect(reasons({ ...readNotebook, output: z.strictObject({ rows: rows.min(1) }) })).toEqual([
      "/output/rows list_has_minimum",
    ]);
    // It counts the delivered list, which is the one cut.
    const joined = z.codec(rows, z.string(), {
      decode: (all) => all.map((row) => row.label).join(),
      encode: () => [],
    });
    expect(reasons({ ...readNotebook, output: z.strictObject({ rows: joined }) })).toEqual([
      "/manifest/list/field unknown_list",
    ]);
    const later = { decode: () => [], encode: () => "" };
    for (const list of [rows.min(1).pipe(rows), z.codec(z.string(), rows, later)]) {
      expect(reasons({ ...readNotebook, output: z.strictObject({ rows: list }) })).toEqual([]);
    }
    // A tool that forgets its list fails: it does not deliver an empty one.
    for (const list of [rows.default([]), rows.prefault([])]) {
      expect(reasons({ ...readNotebook, output: z.strictObject({ rows: list }) })).toContain(
        "/output/rows filled_value",
      );
    }
    const without = withManifest(readNotebook, { limits: { ...limits, maxItems: null } });
    expect(reasons(without)).toEqual(["/manifest/limits/maxItems list_limit_mismatch"]);
    const extra = withManifest(draftNote, { limits: { ...limits, maxItems: 5 } });
    expect(reasons(extra)).toEqual(["/manifest/limits/maxItems list_limit_mismatch"]);
  });

  it("las filas salen solo de una herramienta que lee datos, y hasta 200", () => {
    const { limits } = readNotebook.manifest;
    const many = withManifest(readNotebook, { limits: { ...limits, maxItems: 201 } });
    expect(reasons(many)).toEqual(["/manifest/limits/maxItems too_many_rows"]);
    const disguised = withManifest(readNotebook, { effect: "read_structure" });
    expect(reasons(disguised)).toEqual(["/manifest/list/holds rows_without_read_data"]);
  });
});
