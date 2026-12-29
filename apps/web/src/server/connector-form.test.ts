import {
  type ConnectorManifest,
  DEFAULT_SECRET_MAX_LENGTH,
  parseFieldValues,
  parseManifest,
  splitSecrets,
} from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import {
  type FormValues,
  initialValues,
  legibleConfig,
  toConfig,
  visibleFields,
} from "@/lib/connector-form";
import { readsByOptions, toFormDefinition, toResourceForm, toUploadForm } from "./connector-form";
import { getConnectorRegistry } from "./connectors";

describe("del manifiesto al formulario", () => {
  const manifest: ConnectorManifest = parseManifest({
    contract: 3,
    id: "demo",
    version: "1.0.0",
    family: "sql",
    name: { en: "Demo", es: "Demostración" },
    description: { en: "A demo source", es: "Una fuente de demostración" },
    settingsVersion: 1,
    capabilities: [],
    requirements: [],
    dialect: {
      name: "demo",
      identifierQuote: "double_quote",
      identifierEscape: "doubled",
      stringEscape: "doubled",
      statementSeparator: "semicolon",
      parameters: { style: "numbered", prefix: "$" },
      rowLimit: "limit",
    },
    config: {
      fields: [
        { key: "host", kind: "text", required: true, label: { en: "Host", es: "Servidor" } },
        {
          key: "token",
          kind: "secret",
          required: true,
          label: { en: "Token", es: "Llave" },
          help: { en: "Keep it safe", es: "Guárdala bien" },
        },
        {
          key: "mode",
          kind: "select",
          required: true,
          default: "a",
          advanced: true,
          label: { en: "Mode", es: "Modo" },
          options: [
            { value: "a", label: { en: "Alpha", es: "Alfa" } },
            { value: "b", label: { en: "Beta", es: "Beta" }, unencrypted: true },
          ],
        },
        {
          key: "extra",
          kind: "text",
          required: false,
          label: { en: "Extra", es: "Extra" },
          visibleWhen: { field: "mode", equals: "b" },
        },
      ],
    },
  });

  it("entrega los textos en el idioma pedido", () => {
    const es = toFormDefinition(manifest, "es");
    expect(es.name).toBe("Demostración");
    expect(es.fields.map((f) => f.label)).toEqual(["Servidor", "Llave", "Modo", "Extra"]);
    expect(es.fields[2]?.options.map((o) => o.label)).toEqual(["Alfa", "Beta"]);
    expect(toFormDefinition(manifest, "en").fields[1]?.help).toBe("Keep it safe");
  });

  it("un idioma sin traducción cae al inglés", () => {
    expect(toFormDefinition(manifest, "fr").name).toBe("Demo");
  });

  it("conserva qué es secreto, qué es avanzado y la condición", () => {
    const def = toFormDefinition(manifest, "en");
    expect(def.fields.find((f) => f.key === "token")?.kind).toBe("secret");
    expect(def.fields.find((f) => f.key === "mode")?.advanced).toBe(true);
    const extra = def.fields.find((f) => f.key === "extra");
    expect(extra?.visibleWhen).toEqual({ field: "mode", equals: ["b"] });
    const shown = (values: FormValues) => visibleFields(def.fields, values).map((f) => f.key);
    expect(shown(initialValues(def.fields))).not.toContain("extra");
    expect(shown({ mode: "b" })).toContain("extra");
  });

  it("lleva a la pantalla qué opción deja la conexión sin cifrar, y solo esa", () => {
    const { fields } = toFormDefinition(manifest, "es");
    expect(fields.find((f) => f.key === "mode")?.options).toEqual([
      { value: "a", label: "Alfa" },
      { value: "b", label: "Beta", unencrypted: true },
    ]);
  });

  it("un secreto de varias líneas sin tope declarado lleva el que aplica el servidor", () => {
    const withKey = parseManifest({
      ...manifest,
      config: {
        fields: [
          ...manifest.config.fields,
          {
            key: "pem",
            kind: "secret",
            required: false,
            multiline: true,
            label: { en: "Key", es: "Llave privada" },
          },
        ],
      },
    });
    const fields = toFormDefinition(withKey, "es").fields;
    expect(fields.find((f) => f.key === "pem")?.maxLength).toBe(DEFAULT_SECRET_MAX_LENGTH);
    // Uno de una línea queda como estaba: sin tope en la pantalla, lo revisa el servidor.
    expect(fields.find((f) => f.key === "token")?.maxLength).toBeUndefined();
  });

  it("todo lo que sale es texto plano que se puede enviar al navegador", () => {
    const def = toFormDefinition(manifest, "es");
    expect(JSON.parse(JSON.stringify(def))).toEqual(def);
  });
});

describe("la pantalla decide igual que el servidor", () => {
  // Un conector inventado con condiciones en cadena, valores por defecto y todas las clases de
  // campo. Si la pantalla y el servidor decidieran distinto qué campos aplican, la pantalla
  // pediría un campo que el servidor descarta, o escondería uno que el servidor exige.
  const text = (en: string) => ({ en, es: en });
  const manifest: ConnectorManifest = parseManifest({
    contract: 3,
    id: "cadena",
    version: "1.0.0",
    family: "tabular",
    name: text("Chain"),
    settingsVersion: 1,
    capabilities: [],
    requirements: [],
    resource: { fields: [] },
    config: {
      fields: [
        { key: "host", kind: "text", required: true, label: text("Host") },
        {
          key: "mode",
          kind: "select",
          required: false,
          default: "direct",
          label: text("Mode"),
          options: [
            { value: "direct", label: text("Direct") },
            { value: "tunnel", label: text("Tunnel") },
          ],
        },
        {
          key: "useKey",
          kind: "boolean",
          required: false,
          label: text("Use a key"),
          visibleWhen: { field: "mode", equals: "tunnel" },
        },
        {
          key: "tunnelHost",
          kind: "text",
          required: true,
          label: text("Tunnel host"),
          visibleWhen: { field: "useKey", equals: true },
        },
        {
          key: "key",
          kind: "secret",
          multiline: true,
          required: true,
          label: text("Key"),
          visibleWhen: { field: "useKey", equals: true },
        },
        {
          key: "retries",
          kind: "integer",
          required: false,
          default: 3,
          min: 0,
          max: 9,
          label: text("Retries"),
        },
        {
          key: "backoff",
          kind: "text",
          required: false,
          default: "short",
          label: text("Backoff"),
          visibleWhen: { field: "retries", equals: [1, 2, 3] },
        },
        { key: "token", kind: "secret", required: false, label: text("Token") },
      ],
    },
  });
  const def = toFormDefinition(manifest, "en");

  const options: Record<string, (string | boolean)[]> = {
    host: ["h"],
    mode: ["direct", "tunnel", ""],
    useKey: [true, false],
    tunnelHost: ["t", ""],
    key: ["k", ""],
    retries: ["3", " 2 ", "", "7"],
    backoff: ["", "long"],
    token: ["", "s"],
  };
  const combinations = Object.entries(options).reduce<FormValues[]>(
    (all, [key, choices]) =>
      all.flatMap((values) => choices.map((choice) => ({ ...values, [key]: choice }))),
    [{}],
  );

  it("en cada combinación de valores aplican los mismos campos y quedan los mismos datos", () => {
    expect(combinations.length).toBeGreaterThan(300);
    for (const values of combinations) {
      const shown = visibleFields(def.fields, values);
      const complete = shown.every((f) => !f.required || values[f.key] !== "");
      const parsed = parseFieldValues(manifest.config.fields, toConfig(def.fields, values));
      // Con lo obligatorio que la pantalla muestra ya escrito, el servidor no pide nada más.
      expect(parsed.ok, JSON.stringify(values)).toBe(complete);
      if (!parsed.ok) {
        // Y lo que el servidor echa de menos es justo lo que la pantalla muestra vacío.
        const missing = shown.filter((f) => f.required && values[f.key] === "").map((f) => f.key);
        expect(parsed.problems.map((p) => p.field).sort()).toEqual(missing.sort());
        continue;
      }
      // Lo que el servidor guardaría legible es lo que la pantalla compara para saber si cambió.
      const { plain } = splitSecrets(manifest, parsed.values);
      expect(legibleConfig(def.fields, values), JSON.stringify(values)).toEqual(plain);
    }
  });
});

describe("los conectores instalados en la app", () => {
  it("cada uno arma un formulario sin que la app sepa nada de él", () => {
    for (const installed of getConnectorRegistry().list()) {
      for (const locale of ["es", "en"]) {
        const def = toFormDefinition(installed, locale);
        // Hay conectores sin datos de conexión (los de archivos): no tienen nada que pedir.
        expect(def.fields.length).toBe(installed.config.fields.length);
        for (const f of def.fields) expect(f.label.length).toBeGreaterThan(0);
        // Uno que lee archivos que se suben arma, del mismo modo, su pantalla de carga.
        const upload = toUploadForm(installed, locale);
        expect(upload === null).toBe(installed.family === "sql" || !installed.resource.upload);
        for (const f of upload?.fields ?? []) expect(f.label.length).toBeGreaterThan(0);
      }
    }
  });

  it("todo el que deja elegir no cifrar declara cuál de sus opciones lo hace (ADR 0286)", () => {
    const declaring = getConnectorRegistry()
      .list()
      .filter((installed) =>
        toFormDefinition(installed, "es").fields.some((field) =>
          field.options.some((option) => option.unencrypted),
        ),
      )
      .map((installed) => installed.id);
    const offering = getConnectorRegistry()
      .list()
      .filter((installed) =>
        toFormDefinition(installed, "es").fields.some((field) =>
          field.options.some((option) => /sin cifrar|no cifrar/i.test(option.label)),
        ),
      )
      .map((installed) => installed.id);
    expect(offering.length).toBeGreaterThan(0);
    expect(declaring).toEqual(offering);
  });

  it("la pantalla de recursos sale del manifiesto: la tiene el conector que carga recursos por sus opciones, y nadie más", () => {
    for (const installed of getConnectorRegistry().list()) {
      const resources = toResourceForm(installed, "es");
      // Ni el de SQL (consulta en su fuente) ni el de archivos (su recurso es lo que se sube).
      const loadsResources =
        installed.family !== "sql" &&
        !installed.resource.upload &&
        !installed.capabilities.includes("catalog");
      expect(resources !== null, installed.id).toBe(loadsResources);
      // Y nunca las dos pantallas a la vez.
      expect(resources !== null && toUploadForm(installed, "es") !== null, installed.id).toBe(
        false,
      );
    }
    // Uno que pide elegir un recurso de su catálogo no define sus recursos con opciones: su
    // pantalla es de otra tarea, y esta no se ofrece a medias.
    const withCatalog = {
      ...(getConnectorRegistry().get("http-json")?.manifest as ConnectorManifest),
      capabilities: ["catalog", "cancel"],
    } as ConnectorManifest;
    expect(readsByOptions(withCatalog)).toBe(false);
    expect(toResourceForm(withCatalog, "es")).toBeNull();
    const api = getConnectorRegistry().get("http-json")?.manifest;
    if (!api) throw new Error("the API connector is installed");
    expect(toResourceForm(api, "es")?.fields.map((f) => f.key)).toEqual(
      "path query recordsPath pagination pageSize pageSizeParam pageParam firstPage offsetParam cursorParam nextPath maxPages flattenDepth".split(
        " ",
      ),
    );
    expect(toResourceForm(api, "en")?.fields.find((f) => f.key === "path")?.label).toBe("Path");
  });

  it("el conector de archivos declara cómo se lee un archivo sin que la pantalla sepa nada de él", () => {
    const files = getConnectorRegistry().get("files")?.manifest;
    if (!files) throw new Error("the files connector is installed");
    const upload = toUploadForm(files, "es");
    expect(upload?.extensions).toEqual(["csv", "tsv", "txt", "xlsx", "json", "jsonl", "ndjson"]);
    expect(upload?.fields.map((f) => f.key)).toEqual([
      "delimiter",
      "header",
      "encoding",
      "decimalSeparator",
      "dateOrder",
      "nullText",
      "sheet",
      "recordsPath",
      "flattenDepth",
    ]);
    expect(upload?.fields.find((f) => f.key === "delimiter")?.label).toBe("Separador");
    expect(toUploadForm(files, "en")?.fields.find((f) => f.key === "delimiter")?.label).toBe(
      "Separator",
    );
  });
});
