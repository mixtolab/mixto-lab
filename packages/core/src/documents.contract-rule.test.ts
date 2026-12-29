/**
 * Test of the automatic rule itself, with made-up documents in a temporary folder: that it lets the
 * correct pass and that it rejects each way of breaking the contract.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineDocument, type Upgrade } from "./documents";
import {
  type ContractOptions,
  checkDocumentContract,
  checkRegistryContract,
  plainSchemaProblems,
} from "./documents.contract";

// A made-up note: version 2 splits "text" into "title" and "body".
const v1 = z.strictObject({ text: z.string() });
const v2 = z.strictObject({ title: z.string(), body: z.string() });
const split: Upgrade = (prev) => {
  const [title = "", ...rest] = v1.parse(prev).text.split("\n");
  return { title, body: rest.join("\n") };
};
const noteV1 = defineDocument({ kind: "note", versions: { 1: v1 }, current: v1, upgrades: {} });
const noteV2 = (upgrade: Upgrade = split) =>
  defineDocument({
    kind: "note",
    versions: { 1: v1, 2: v2 },
    current: v2,
    upgrades: { 1: upgrade },
  });

let dir: string;
let options: ContractOptions;
const update = (): ContractOptions => ({ ...options, update: true });
const fixture = (name: string) => join(options.fixturesDir, "note", name);
const read = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "document-contract-"));
  options = { schemasDir: join(dir, "schemas"), fixturesDir: join(dir, "fixtures") };
  mkdirSync(join(options.fixturesDir, "note"), { recursive: true });
  write(fixture("v1-simple.json"), { schemaVersion: 1, text: "Hola\nmundo" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("regla de versiones: lo correcto pasa", () => {
  it("una versión nueva sin congelar falla hasta que se congela, y no se vuelve a escribir", () => {
    expect(checkDocumentContract(noteV1, options)).toEqual([
      expect.stringMatching(/note v1: has no frozen copy/),
    ]);
    expect(checkDocumentContract(noteV1, update())).toEqual([]);
    expect(checkDocumentContract(noteV1, options)).toEqual([]);
  });

  it("al agregar una versión escribe el resultado de la conversión como par del ejemplo", () => {
    checkDocumentContract(noteV1, update());
    expect(checkDocumentContract(noteV2(), update())).toEqual([]);
    expect(read(fixture("v2-simple.json"))).toEqual({
      schemaVersion: 2,
      title: "Hola",
      body: "mundo",
    });
    expect(checkDocumentContract(noteV2(), options)).toEqual([]);
  });

  it("distingue la versión 1 de la 10", () => {
    const step = z.strictObject({ n: z.number() });
    const versions: Record<number, z.ZodType> = {};
    const upgrades: Record<number, Upgrade> = {};
    for (let n = 1; n <= 10; n += 1) {
      versions[n] = n === 10 ? step : z.strictObject({ n: z.number() });
      if (n < 10) upgrades[n] = (prev) => ({ n: step.parse(prev).n + 1 });
    }
    const counter = defineDocument({ kind: "counter", versions, current: step, upgrades });
    mkdirSync(join(options.fixturesDir, "counter"));
    write(join(options.fixturesDir, "counter", "v1-uno.json"), { schemaVersion: 1, n: 1 });
    expect(checkDocumentContract(counter, update())).toEqual([]);
    expect(checkDocumentContract(counter, options)).toEqual([]);
    expect(read(join(options.fixturesDir, "counter", "v10-uno.json"))).toEqual({
      schemaVersion: 10,
      n: 10,
    });
  });
});

describe("regla de versiones: lo que rompe el contrato falla", () => {
  it("cambiar el esquema de una versión publicada, y no deja congelarlo de nuevo", () => {
    checkDocumentContract(noteV1, update());
    const frozen = readFileSync(join(options.schemasDir, "note.v1.json"), "utf8");
    const shorter = z.strictObject({ text: z.string().max(100) });
    const changed = defineDocument({
      kind: "note",
      versions: { 1: shorter },
      current: shorter,
      upgrades: {},
    });
    for (const mode of [options, update()]) {
      expect(checkDocumentContract(changed, mode)).toEqual([
        expect.stringMatching(/note v1: schema changed after it was published.*add version 2/),
      ]);
    }
    expect(readFileSync(join(options.schemasDir, "note.v1.json"), "utf8")).toBe(frozen);
  });

  it("agregar una versión sin congelarla, sin ejemplo o sin el par de cada ejemplo anterior", () => {
    checkDocumentContract(noteV1, update());
    expect(checkDocumentContract(noteV2(), options)).toEqual([
      expect.stringMatching(/note v2: has no frozen copy/),
      expect.stringMatching(/v1-simple\.json: has no pair fixtures\/note\/v2-simple\.json/),
      expect.stringMatching(/note v2: has no fixture/),
    ]);
  });

  it("cambiar una conversión publicada: ya no entrega el par escrito", () => {
    checkDocumentContract(noteV1, update());
    checkDocumentContract(noteV2(), update());
    const shout: Upgrade = (prev) => ({ title: v1.parse(prev).text.toUpperCase(), body: "" });
    expect(checkDocumentContract(noteV2(shout), options)).toEqual([
      expect.stringMatching(/v1-simple\.json: the upgrade to version 2 no longer gives/),
    ]);
    // With the write option it does not overwrite the pair either.
    expect(checkDocumentContract(noteV2(shout), update())).toHaveLength(1);
    expect(read(fixture("v2-simple.json"))).toMatchObject({ title: "Hola" });
  });

  it("una conversión que falla o entrega algo que no calza con la versión siguiente", () => {
    checkDocumentContract(noteV1, update());
    checkDocumentContract(noteV2(), update());
    expect(
      checkDocumentContract(
        noteV2(() => ({ title: "sin cuerpo" })),
        options,
      ),
    ).toEqual([expect.stringMatching(/v1-simple\.json: upgrade to version 2 failed/)]);
  });

  it("un ejemplo que no declara su versión o no calza con ella", () => {
    checkDocumentContract(noteV1, update());
    write(fixture("v1-sin-version.json"), { text: "a" });
    write(fixture("v1-otra-forma.json"), { schemaVersion: 1, title: "a", body: "b" });
    expect(checkDocumentContract(noteV1, options)).toEqual([
      expect.stringMatching(/v1-otra-forma\.json: does not match version 1/),
      expect.stringMatching(/v1-sin-version\.json: must declare schemaVersion 1/),
    ]);
  });

  it("borrar una versión: sobran su copia congelada y sus ejemplos", () => {
    checkDocumentContract(noteV1, update());
    checkDocumentContract(noteV2(), update());
    expect(checkDocumentContract(noteV1, options)).toEqual([
      expect.stringMatching(/note\.v2\.json is the frozen copy of a version that no longer exists/),
      expect.stringMatching(/v2-simple\.json is not v<N>-<name>\.json of a known version/),
    ]);
  });

  it("archivos que no son de ningún documento registrado, y tipos repetidos", () => {
    checkDocumentContract(noteV1, update());
    write(join(options.schemasDir, "ghost.v1.json"), {});
    mkdirSync(join(options.fixturesDir, "ghost"));
    write(fixture("notas.txt"), {});
    expect(checkRegistryContract([noteV1, noteV1], options)).toEqual([
      "note: registered more than once",
      expect.stringMatching(/fixtures\/note\/notas\.txt is not v<N>-<name>\.json/),
      expect.stringMatching(/fixtures\/note\/notas\.txt is not v<N>-<name>\.json/),
      "schemas/ghost.v1.json: does not belong to a registered document",
      "fixtures/ghost: does not belong to a registered document",
    ]);
  });
});

describe("regla de versiones: esquemas llanos", () => {
  const text = z.string();
  const cases: [string, z.ZodType, RegExp][] = [
    [
      "validación con función",
      z.strictObject({ a: text }).refine((v) => v.a !== "x"),
      /custom check/,
    ],
    [
      "validación con función en un campo",
      z.strictObject({ a: text.refine(() => true) }),
      /custom/,
    ],
    ["reescribir el valor", z.strictObject({ a: text.trim() }), /rewrites the value/],
    [
      "expresión con banderas",
      z.strictObject({ a: text.regex(/^[a-f]+$/i) }),
      /with flags \(\/i\)/,
    ],
    ["objeto que descarta claves", z.object({ a: text }), /different shapes/],
    [
      "objeto anidado que descarta claves",
      z.strictObject({ a: z.object({ b: text }) }),
      /different/,
    ],
    ["valor por defecto", z.strictObject({ a: text.default("x") }), /"default"/],
    ["forzar el tipo", z.strictObject({ a: z.coerce.number() }), /coerces/],
    ["transformar", z.strictObject({ a: text.transform((s) => s.length) }), /"pipe"/],
    ["tapar un valor inválido", z.strictObject({ a: z.number().catch(0) }), /"catch"/],
    ["tipo que no existe en JSON", z.strictObject({ a: z.date() }), /cannot be frozen/],
    ["dentro de una lista", z.strictObject({ a: z.array(text.trim()) }), /rewrites the value/],
    ["la clave reservada", z.strictObject({ schemaVersion: z.number() }), /reserved key/],
  ];

  it.each(cases)("rechaza %s", (_name, schema, problem) => {
    expect(plainSchemaProblems(schema)).toEqual(
      expect.arrayContaining([expect.stringMatching(problem)]),
    );
  });

  it("acepta lo que la copia congelada describe entera", () => {
    const plain = z.strictObject({
      name: z.string().min(1).max(80),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      size: z.number().int().min(0),
      kind: z.enum(["a", "b"]),
      note: z.string().optional(),
      items: z.array(z.strictObject({ id: z.uuid(), on: z.boolean().nullable() })),
      extra: z.record(z.string(), z.union([z.string(), z.number()])),
    });
    expect(plainSchemaProblems(plain)).toEqual([]);
  });

  it("un documento con un esquema que no es llano no pasa la regla", () => {
    const loose = z.strictObject({ text: z.string().trim() });
    const doc = defineDocument({
      kind: "note",
      versions: { 1: loose },
      current: loose,
      upgrades: {},
    });
    expect(checkDocumentContract(doc, update())).toEqual([
      "note v1: schema rewrites the value (trim, toLowerCase, ...)",
    ]);
  });
});
