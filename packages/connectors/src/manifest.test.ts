import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { POSTGRES_FORMULAS } from "./formula-postgres";
import {
  CAPABILITIES,
  CONNECTOR_CONTRACT_VERSION,
  CONNECTOR_FAMILIES,
  type ManifestProblem,
  missingRequirements,
  parameterTypeKey,
  parseManifest,
  placeholder,
  qualifiedName,
  quoteIdentifier,
  REQUIREMENTS,
  type SqlDialect,
} from "./manifest";
import { localize } from "./text";
import { TEXT_ENCODINGS } from "./uploads";

const label = { en: "Label", es: "Etiqueta" };

const SQL = {
  contract: 3,
  id: "ejemplo-sql",
  version: "1.4.0",
  name: { en: "Example", es: "Ejemplo" },
  family: "sql",
  settingsVersion: 1,
  config: {
    fields: [
      { key: "host", kind: "text", label, required: true },
      { key: "password", kind: "secret", label, required: true },
    ],
  },
  dialect: {
    name: "ejemplo",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "numbered", prefix: "$" },
    rowLimit: "limit",
  },
  capabilities: ["catalog", "cancel"],
  requirements: ["outbound_network"],
};

const ROWS = {
  contract: 3,
  id: "ejemplo-archivo",
  version: "0.1.0",
  name: { en: "Example file", es: "Archivo de ejemplo" },
  family: "tabular",
  settingsVersion: 1,
  config: { fields: [] },
  resource: {
    fields: [{ key: "sheet", kind: "text", label, required: false }],
    upload: {
      extensions: ["csv", "txt", "xlsx"],
      text: [
        { extension: "csv", encodings: ["utf-8", "windows-1252"] },
        { extension: "txt", encodings: ["utf-8"] },
      ],
    },
  },
  capabilities: [],
  requirements: ["local_disk"],
};

/** The problems with which a manifest is rejected. Empty if accepted. */
function problemsOf(input: unknown): readonly ManifestProblem[] {
  try {
    parseManifest(input);
    return [];
  } catch (error) {
    if (!isAppError(error) || error.details.reason !== "invalid_manifest") throw error;
    expect(error.code).toBe("validation_failed");
    return error.details.problems as readonly ManifestProblem[];
  }
}

const pathsOf = (input: unknown) => problemsOf(input).map((problem) => problem.path);

describe("lo que declara el contrato", () => {
  it("tiene una versión, tres familias, seis capacidades y cuatro requisitos", () => {
    expect(CONNECTOR_CONTRACT_VERSION).toBe(3);
    expect(CONNECTOR_FAMILIES).toEqual(["sql", "tabular", "api"]);
    expect(CAPABILITIES).toEqual([
      "catalog",
      "estimate",
      "cancel",
      "streaming",
      "read_only_session",
      "async_jobs",
    ]);
    expect(REQUIREMENTS).toEqual([
      "outbound_network",
      "native_binaries",
      "local_disk",
      "local_files",
    ]);
  });

  it("un conector escrito para la versión anterior del contrato se rechaza", () => {
    expect(pathsOf({ ...SQL, contract: 1 })).toEqual(["contract"]);
    // The dialect of version 1 did not say how it escapes texts or what separates statements.
    const { stringEscape: _texts, statementSeparator: _separator, ...versionOne } = SQL.dialect;
    expect(pathsOf({ ...SQL, contract: 1, dialect: versionOne })).toEqual([
      "contract",
      "dialect.stringEscape",
      "dialect.statementSeparator",
    ]);
    // The upload of version 2 did not say which extensions are text.
    const versionTwo = {
      ...ROWS.resource,
      upload: { extensions: ROWS.resource.upload.extensions },
    };
    expect(problemsOf({ ...ROWS, contract: 2, resource: versionTwo })).toEqual([
      { path: "contract", problem: "Invalid input: expected 3" },
      {
        path: "resource.upload.text",
        problem: "missing: which extensions are text, and in which encodings ([] if none is)",
      },
    ]);
  });

  it("una fuente local declara que lee archivos del servidor", () => {
    const local = parseManifest({ ...ROWS, requirements: ["local_files"] });
    expect(local.requirements).toEqual(["local_files"]);
    expect(missingRequirements(local, ["outbound_network", "local_disk"])).toEqual(["local_files"]);
  });
});

describe("revisar un manifiesto", () => {
  it("acepta un manifiesto de cada familia y lo devuelve igual", () => {
    expect(parseManifest(SQL)).toEqual(SQL);
    expect(parseManifest(ROWS)).toEqual(ROWS);
    expect(parseManifest({ ...ROWS, family: "api" })).toEqual({ ...ROWS, family: "api" });
  });

  it("es un dato llano: pasa por JSON sin cambiar", () => {
    const manifest = parseManifest(SQL);
    expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest);
  });

  it("devuelve una copia que nadie puede cambiar", () => {
    const input = structuredClone(SQL);
    const manifest = parseManifest(input);
    expect(manifest).not.toBe(input);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.config.fields)).toBe(true);
    expect(Object.isFrozen(manifest.config.fields[0])).toBe(true);
    expect(Object.isFrozen(manifest.name)).toBe(true);
    // Changing what was delivered does not change what was reviewed.
    input.name.es = "Otro";
    expect(manifest.name.es).toBe("Ejemplo");
  });

  it("una clave opcional sin valor no queda en la copia", () => {
    const manifest = parseManifest({ ...SQL, description: undefined, icon: undefined });
    expect(Object.keys(manifest)).not.toContain("description");
    expect(Object.keys(manifest)).not.toContain("icon");
  });

  it("rechaza lo que no es un manifiesto, sin lanzar otra cosa", () => {
    for (const input of [null, undefined, "sql", 7, [], {}]) {
      expect(problemsOf(input).length).toBeGreaterThan(0);
    }
  });

  it("solo acepta la versión del contrato para la que existe", () => {
    expect(pathsOf({ ...SQL, contract: 4 })).toEqual(["contract"]);
    expect(pathsOf({ ...SQL, contract: 2 })).toEqual(["contract"]);
    expect(pathsOf({ ...SQL, contract: 1 })).toEqual(["contract"]);
    expect(pathsOf({ ...SQL, contract: undefined })).toEqual(["contract"]);
  });

  it("el nombre estable va en minúsculas, con guiones, y no pasa de cuarenta letras", () => {
    for (const id of [
      "Ejemplo",
      "ejemplo_sql",
      "-ejemplo",
      "ejemplo-",
      "9sql",
      "",
      "a".repeat(41),
    ]) {
      expect(pathsOf({ ...SQL, id })).toContain("id");
    }
    for (const id of ["a", "ejemplo", "ejemplo-2", "a".repeat(40)]) {
      expect(pathsOf({ ...SQL, id })).toEqual([]);
    }
  });

  it("la versión del conector son tres números", () => {
    for (const version of ["1", "1.0", "v1.0.0", "1.0.0-beta", "1.0.0.0"]) {
      expect(pathsOf({ ...SQL, version })).toEqual(["version"]);
    }
  });

  it("todo texto trae inglés y español", () => {
    expect(pathsOf({ ...SQL, name: { en: "Example" } })).toEqual(["name"]);
    expect(pathsOf({ ...SQL, name: { es: "Ejemplo" } })).toEqual(["name"]);
    expect(pathsOf({ ...SQL, name: { en: "Example", es: "" } })).toEqual(["name.es"]);
    expect(pathsOf({ ...SQL, description: { en: "Only English" } })).toEqual(["description"]);
    const withMore = { ...SQL, name: { en: "Example", es: "Ejemplo", pt: "Exemplo" } };
    expect(parseManifest(withMore).name).toEqual(withMore.name);
  });

  it("el ícono es un dibujo SVG de tamaño acotado", () => {
    expect(pathsOf({ ...SQL, icon: "<svg viewBox='0 0 8 8'></svg>" })).toEqual([]);
    expect(pathsOf({ ...SQL, icon: "<img src='x'>" })).toEqual(["icon"]);
    expect(pathsOf({ ...SQL, icon: `<svg>${" ".repeat(40_000)}</svg>` })).toEqual(["icon"]);
  });

  it("no acepta claves que el contrato no conoce", () => {
    expect(problemsOf({ ...SQL, sorpresa: true }).length).toBeGreaterThan(0);
    expect(problemsOf({ ...SQL, config: { fields: [], extra: 1 } }).length).toBeGreaterThan(0);
  });

  it("la versión de lo guardado es un entero desde 1", () => {
    for (const settingsVersion of [0, -1, 1.5, "1", undefined]) {
      expect(pathsOf({ ...SQL, settingsVersion })).toEqual(["settingsVersion"]);
    }
  });

  it("no acepta capacidades ni requisitos desconocidos o repetidos", () => {
    expect(pathsOf({ ...SQL, capabilities: ["teleport"] })).toEqual(["capabilities.0"]);
    expect(pathsOf({ ...SQL, requirements: ["gpu"] })).toEqual(["requirements.0"]);
    expect(pathsOf({ ...SQL, capabilities: ["cancel", "cancel"] })).toEqual(["capabilities"]);
    expect(pathsOf({ ...SQL, requirements: ["local_disk", "local_disk"] })).toEqual([
      "requirements",
    ]);
  });

  it("nombra dónde está cada problema de un campo", () => {
    const fields = [{ key: "Host", kind: "text", label, required: true }];
    expect(pathsOf({ ...SQL, config: { fields } })).toEqual(["config.fields.0.key"]);
  });

  it("rechaza una lista de campos incoherente", () => {
    const twice = [
      { key: "host", kind: "text", label, required: true },
      { key: "host", kind: "text", label, required: false },
    ];
    expect(problemsOf({ ...SQL, config: { fields: twice } })).toEqual([
      { path: "config.fields", problem: 'field "host" is declared twice' },
    ]);
  });

  it("junta todos los problemas en un solo error", () => {
    const paths = pathsOf({ ...SQL, id: "MAL", version: "x", capabilities: ["teleport"] });
    expect(paths).toEqual(["id", "version", "capabilities.0"]);
  });
});

describe("reglas de cada familia", () => {
  it("la familia sql exige dialecto y no lleva recurso", () => {
    const { dialect: _dialect, ...withoutDialect } = SQL;
    expect(pathsOf(withoutDialect)).toEqual(["dialect"]);
    expect(problemsOf({ ...SQL, resource: { fields: [] } }).length).toBeGreaterThan(0);
  });

  it("las familias tabular y api exigen recurso y no llevan dialecto", () => {
    const { resource: _resource, ...withoutResource } = ROWS;
    expect(pathsOf(withoutResource)).toEqual(["resource"]);
    expect(problemsOf({ ...ROWS, dialect: SQL.dialect }).length).toBeGreaterThan(0);
  });

  it("no acepta una familia desconocida", () => {
    expect(pathsOf({ ...SQL, family: "grafo" })).toEqual(["family"]);
  });

  it("las capacidades que dependen de ejecutar la consulta son solo de sql", () => {
    for (const capability of ["estimate", "read_only_session", "async_jobs"]) {
      expect(problemsOf({ ...ROWS, capabilities: [capability] })).toEqual([
        { path: "capabilities", problem: `"${capability}" only applies to the sql family` },
      ]);
    }
    expect(pathsOf({ ...ROWS, capabilities: ["catalog", "cancel", "streaming"] })).toEqual([]);
  });

  it("las opciones de un recurso no llevan secretos", () => {
    const fields = [{ key: "token", kind: "secret", label, required: true }];
    expect(problemsOf({ ...ROWS, resource: { fields } })).toEqual([
      { path: "resource.fields", problem: '"token" is a secret: secrets go in the connection' },
    ]);
  });

  describe("qué opción deja la conexión sin cifrar (ADR 0286)", () => {
    const withOption = (extra: object) => [
      {
        key: "encryption",
        kind: "select",
        label,
        required: false,
        options: [
          { value: "on", label },
          { value: "off", label, ...extra },
        ],
      },
    ];

    it("se declara en los datos de la conexión, y solo con `true`", () => {
      const config = { fields: withOption({ unencrypted: true }) };
      expect(parseManifest({ ...SQL, config }).config).toEqual(config);
      expect(pathsOf({ ...SQL, config: { fields: withOption({ unencrypted: false }) } })).toEqual([
        "config.fields.0.options.1.unencrypted",
      ]);
    });

    it("no va en las opciones de un recurso", () => {
      const resource = { fields: withOption({ unencrypted: true }) };
      expect(problemsOf({ ...ROWS, resource })).toEqual([
        {
          path: "resource.fields",
          problem: '"encryption" says how to encrypt: that goes in the connection',
        },
      ]);
    });
  });

  it("cuántos valores admite una consulta es optativo, y solo con marcas de parámetro (ADR 0287)", () => {
    const withMax = (maxParameters: unknown, parameters: object = SQL.dialect.parameters) => ({
      ...SQL,
      dialect: { ...SQL.dialect, parameters, maxParameters },
    });
    expect(parseManifest(withMax(2098))).toEqual(withMax(2098));
    for (const wrong of [0, 1.5, "2098"]) {
      expect(pathsOf(withMax(wrong))).toEqual(["dialect.maxParameters"]);
    }
    expect(pathsOf(withMax(2098, { style: "inline" }))).toEqual(["dialect.maxParameters"]);
  });

  it("pedir una credencial que no escriba es optativo, y solo se declara con `true` (ADR 0286)", () => {
    for (const manifest of [SQL, ROWS]) {
      expect(parseManifest(manifest)).not.toHaveProperty("requiresReadOnlyCredential");
      const declared = { ...manifest, requiresReadOnlyCredential: true };
      expect(parseManifest(declared)).toEqual(declared);
      expect(pathsOf({ ...manifest, requiresReadOnlyCredential: false })).toEqual([
        "requiresReadOnlyCredential",
      ]);
    }
    // A session that rejects writing with any credential does not need to ask for one.
    const both = { ...SQL, capabilities: ["read_only_session"], requiresReadOnlyCredential: true };
    expect(pathsOf(both)).toEqual(["requiresReadOnlyCredential"]);
  });

  it("an address goes in the connection, not in the options of a resource", () => {
    const fields = [{ key: "host", kind: "text", label, required: true, format: "server" }];
    expect(problemsOf({ ...ROWS, resource: { fields } })).toEqual([
      { path: "resource.fields", problem: '"host" is an address: addresses go in the connection' },
    ]);
  });

  it("las extensiones van sin punto, en minúsculas y sin repetir", () => {
    const withExtensions = (extensions: unknown) => ({
      ...ROWS,
      resource: { fields: [], upload: { extensions, text: [] } },
    });
    expect(pathsOf(withExtensions([".csv"]))).toEqual(["resource.upload.extensions.0"]);
    expect(pathsOf(withExtensions(["CSV"]))).toEqual(["resource.upload.extensions.0"]);
    expect(pathsOf(withExtensions([]))).toEqual(["resource.upload.extensions"]);
    expect(pathsOf(withExtensions(["csv", "csv"]))).toEqual(["resource.upload.extensions"]);
  });

  describe("cuáles extensiones son texto, y en qué codificaciones (ADR 0100)", () => {
    const withUpload = (upload: unknown) => ({ ...ROWS, resource: { fields: [], upload } });
    const withText = (text: unknown) => withUpload({ extensions: ["csv", "txt", "xlsx"], text });

    it("lo declarado queda tal cual, y una extensión que no está ahí no es texto", () => {
      expect(parseManifest(ROWS).family === "sql" ? undefined : ROWS.resource.upload).toEqual(
        ROWS.resource.upload,
      );
      // None is text: it is said with an empty list.
      expect(problemsOf(withText([]))).toEqual([]);
      // The 39 the platform knows, all in one extension.
      expect(problemsOf(withText([{ extension: "txt", encodings: [...TEXT_ENCODINGS] }]))).toEqual(
        [],
      );
    });

    it("no tiene valor por defecto: sin la lista, el error dice qué falta", () => {
      expect(problemsOf(withUpload({ extensions: ["csv"] }))).toEqual([
        {
          path: "resource.upload.text",
          problem: "missing: which extensions are text, and in which encodings ([] if none is)",
        },
      ]);
    });

    it("una extensión de texto sin codificación se rechaza", () => {
      expect(problemsOf(withText([{ extension: "csv", encodings: [] }]))).toEqual([
        {
          path: "resource.upload.text.0.encodings",
          problem: "a text extension needs at least one encoding (see TEXT_ENCODINGS)",
        },
      ]);
      expect(problemsOf(withText([{ extension: "csv" }]))).toEqual([
        {
          path: "resource.upload.text.0.encodings",
          problem: "missing: the encodings this text extension can come in (see TEXT_ENCODINGS)",
        },
      ]);
    });

    it("una codificación que la plataforma no conoce se rechaza, y dice cuál escribir", () => {
      const text = [{ extension: "csv", encodings: ["utf-8", "latin1", "ebcdic"] }];
      expect(problemsOf(withText(text))).toEqual([
        {
          path: "resource.upload.text.0.encodings.1",
          problem: '"latin1" is another name for "windows-1252": write "windows-1252"',
        },
        {
          path: "resource.upload.text.0.encodings.2",
          problem: '"ebcdic" is not an encoding the platform knows (see TEXT_ENCODINGS)',
        },
      ]);
      // Nor the one that reads nothing, even if it is from the standard.
      expect(pathsOf(withText([{ extension: "csv", encodings: ["replacement"] }]))).toEqual([
        "resource.upload.text.0.encodings.0",
      ]);
    });

    it("una extensión repetida se rechaza", () => {
      const text = [
        { extension: "csv", encodings: ["utf-8"] },
        { extension: "csv", encodings: ["windows-1252"] },
      ];
      expect(problemsOf(withText(text))).toEqual([
        {
          path: "resource.upload.text.1.extension",
          problem: '"csv" is declared as text more than once',
        },
      ]);
      // And, as before, in the accepted extensions.
      expect(problemsOf(withUpload({ extensions: ["csv", "csv"], text: [] }))).toEqual([
        { path: "resource.upload.extensions", problem: "repeats an extension" },
      ]);
    });

    it("una extensión de texto que no se acepta, o una codificación repetida, se rechazan", () => {
      expect(problemsOf(withText([{ extension: "tsv", encodings: ["utf-8"] }]))).toEqual([
        {
          path: "resource.upload.text.0.extension",
          problem: '"tsv" is not one of resource.upload.extensions',
        },
      ]);
      expect(problemsOf(withText([{ extension: "csv", encodings: ["utf-8", "utf-8"] }]))).toEqual([
        { path: "resource.upload.text.0.encodings", problem: "repeats an encoding" },
      ]);
    });

    it("la extensión va como las aceptadas, y una entrada no trae nada más", () => {
      expect(pathsOf(withText([{ extension: ".csv", encodings: ["utf-8"] }]))).toEqual([
        "resource.upload.text.0.extension",
      ]);
      expect(pathsOf(withText([{ extension: "CSV", encodings: ["utf-8"] }]))).toEqual([
        "resource.upload.text.0.extension",
      ]);
      expect(
        pathsOf(withText([{ extension: "csv", encodings: ["utf-8"], binary: false }])),
      ).toEqual(["resource.upload.text.0"]);
      expect(pathsOf(withText({ csv: ["utf-8"] }))).toEqual(["resource.upload.text"]);
    });
  });

  it("el dialecto solo acepta estilos conocidos", () => {
    const withDialect = (change: object) => ({ ...SQL, dialect: { ...SQL.dialect, ...change } });
    expect(pathsOf(withDialect({ identifierQuote: "comilla" }))).toEqual([
      "dialect.identifierQuote",
    ]);
    expect(pathsOf(withDialect({ identifierEscape: "ninguno" }))).toEqual([
      "dialect.identifierEscape",
    ]);
    // It has no default value: whoever writes the connector declares it looking at their source.
    const { identifierEscape: _escape, ...withoutEscape } = SQL.dialect;
    expect(pathsOf({ ...SQL, dialect: withoutEscape })).toEqual(["dialect.identifierEscape"]);
    // Nor the escaping of texts or what separates two statements.
    expect(pathsOf(withDialect({ stringEscape: "ninguno" }))).toEqual(["dialect.stringEscape"]);
    const { stringEscape: _texts, ...withoutTexts } = SQL.dialect;
    expect(pathsOf({ ...SQL, dialect: withoutTexts })).toEqual(["dialect.stringEscape"]);
    expect(pathsOf(withDialect({ statementSeparator: "espacio" }))).toEqual([
      "dialect.statementSeparator",
    ]);
    const { statementSeparator: _separator, ...withoutSeparator } = SQL.dialect;
    expect(pathsOf({ ...SQL, dialect: withoutSeparator })).toEqual(["dialect.statementSeparator"]);
    for (const change of [
      { stringEscape: "backslash" },
      { statementSeparator: "optional" },
      // The escaping of texts has no reason to be that of names.
      { identifierEscape: "doubled", stringEscape: "backslash" },
    ]) {
      expect(pathsOf(withDialect(change))).toEqual([]);
    }
    expect(pathsOf(withDialect({ rowLimit: "rownum" }))).toEqual(["dialect.rowLimit"]);
    expect(pathsOf(withDialect({ parameters: { style: "magic" } }))).toEqual([
      "dialect.parameters.style",
    ]);
    expect(pathsOf(withDialect({ parameters: { style: "numbered" } }))).toEqual([
      "dialect.parameters.prefix",
    ]);
    expect(pathsOf(withDialect({ parameters: { style: "named", prefix: "--" } }))).toEqual([
      "dialect.parameters.prefix",
    ]);
    for (const parameters of [
      { style: "positional" },
      { style: "inline" },
      { style: "named", prefix: "@" },
      { style: "numbered", prefix: ":" },
    ]) {
      expect(pathsOf(withDialect({ parameters }))).toEqual([]);
    }
  });

  describe("cómo se escriben las operaciones de una fórmula (ADR 0228)", () => {
    const grouping = { exactText: "CAST({x} AS text)" };
    const withFormulas = (change: object, dialect: object = { grouping }) => ({
      ...SQL,
      dialect: { ...SQL.dialect, ...dialect, formulas: { ...POSTGRES_FORMULAS, ...change } },
    });

    it("acepta una lista buena, y que falte una operación que no es obligatoria", () => {
      expect(problemsOf(withFormulas({}))).toEqual([]);
      expect(problemsOf(withFormulas({ upper: undefined }))).toEqual([]);
    });

    it("sin las obligatorias no hay fórmulas", () => {
      expect(pathsOf(withFormulas({ divide: undefined }))).toEqual(["dialect.formulas.divide"]);
    });

    it.each([
      ["le falta un hueco", "ABS({0})"],
      ["tiene uno de más", "({0} / {1} / {2})"],
      ["tiene uno que no es un número", "({0} / {1} / {x})"],
      ["abre otra sentencia", "{0} / {1}; drop table t"],
      ["lleva un comentario", "{0} / {1} -- nada"],
      ["lleva un comentario largo", "{0} /* nada */ / {1}"],
    ])("rechaza una plantilla que %s", (_what, divide) => {
      expect(pathsOf(withFormulas({ divide }))).toEqual(["dialect.formulas.divide"]);
    });

    it("rechaza una operación que no existe", () => {
      expect(pathsOf(withFormulas({ raiz: "SQRT({0})" }))).toHaveLength(1);
    });

    it("una fuente con tope de cifras dice cómo lo cuida (ADR 0266)", () => {
      const limited = { grouping, exactNumbers: { whole: 35, decimals: 30 } };
      const guards = { fits: "{0}", multiply: "({0} * {1})", short_float: "{0}" };
      expect(problemsOf(withFormulas(guards, limited))).toEqual([]);
      expect(pathsOf(withFormulas({ ...guards, fits: undefined }, limited))).toEqual([
        "dialect.formulas.fits",
      ]);
      expect(pathsOf(withFormulas({}, limited))).toEqual([
        "dialect.formulas.fits",
        "dialect.formulas.multiply",
        "dialect.formulas.short_float",
      ]);
      // The cap can be said without calculating formulas.
      const alone = { ...SQL, dialect: { ...SQL.dialect, exactNumbers: limited.exactNumbers } };
      expect(problemsOf(alone)).toEqual([]);
    });

    it("`once` puede escribir de qué tipo es lo que nombra, si el conector dice los tipos (ADR 0270)", () => {
      const once = "(SELECT {1} FROM F({0}, {3}) AS {2})";
      const valueTypes = {
        integer: "bigint",
        decimal: "decimal(65,38)",
        float: "double",
        boolean: "bigint",
        text: "longtext character set utf8mb4 collate utf8mb4_nopad_bin",
        date: "date",
        datetime: "datetime(6)",
      };
      expect(problemsOf(withFormulas({ once }, { grouping, valueTypes }))).toEqual([]);
      expect(pathsOf(withFormulas({ once }))).toEqual(["dialect.valueTypes"]);
      expect(pathsOf(withFormulas({}, { grouping, valueTypes }))).toEqual(["dialect.valueTypes"]);
      const { text: _, ...some } = valueTypes;
      expect(pathsOf(withFormulas({ once }, { grouping, valueTypes: some }))).toEqual([
        "dialect.valueTypes.text",
      ]);
      const open = { ...valueTypes, date: "date) as t; drop table t" };
      expect(pathsOf(withFormulas({ once }, { grouping, valueTypes: open }))).toEqual([
        "dialect.valueTypes.date",
      ]);
      // It belongs only to that template.
      expect(pathsOf(withFormulas({ floor: "FLOOR({0}, {3})" }))).toEqual([
        "dialect.formulas.floor",
      ]);
    });

    it("un texto entre comillas puede llevar llaves, pero no un hueco", () => {
      expect(problemsOf(withFormulas({ floor: "F('{:.14e}', {0})" }))).toEqual([]);
      expect(pathsOf(withFormulas({ floor: "F('{0}')" }))).toEqual(["dialect.formulas.floor"]);
      expect(pathsOf(withFormulas({ floor: "F('{0}', {0})" }))).toEqual(["dialect.formulas.floor"]);
      expect(problemsOf(withFormulas({ floor: "F('a', {0}, 'b')" }))).toEqual([]);
    });

    it("pide saber agrupar: una fórmula compara textos letra por letra", () => {
      expect(pathsOf(withFormulas({}, {}))).toEqual(["dialect.formulas"]);
    });
  });

  it("el nombre de un tipo de parámetro es solo un nombre de tipo", () => {
    const withTypes = (parameterTypes: unknown) => ({
      ...SQL,
      dialect: { ...SQL.dialect, parameterTypes },
    });
    const good = {
      integer: "bigint",
      decimal: "numeric(38, 9)",
      float: "double precision",
      boolean: "boolean",
      date: "date",
      datetime: "timestamp",
      instant: "timestamp with time zone",
      time: "time",
    };
    expect(pathsOf(withTypes(good))).toEqual([]);
    // It may declare only some: the rest goes with the bare placeholder.
    expect(pathsOf(withTypes({ integer: "INT64" }))).toEqual([]);
    expect(pathsOf(withTypes({}))).toEqual([]);
    // Text carries no type, and what is not a parameter type does not either.
    expect(pathsOf(withTypes({ text: "text" }))).toEqual(["dialect.parameterTypes"]);
    expect(pathsOf(withTypes({ json: "jsonb" }))).toEqual(["dialect.parameterTypes"]);
    // It goes written in the query: it admits nothing with which to keep writing it.
    for (const name of [
      "",
      "bigint) or (1=1",
      "bigint; drop table t",
      "bigint -- x",
      "bigint /* x */",
      "big'int",
      'big"int',
      "bigint\nint",
      "1bigint",
      " bigint",
      "bigint ",
      "a b c d e f",
      "numeric(38,9,2)",
      "x".repeat(61),
    ]) {
      expect(pathsOf(withTypes({ integer: name })), name).toEqual([
        "dialect.parameterTypes.integer",
      ]);
    }
    // A dialect without placeholders has nowhere to put a type: the value is written by `literal`.
    expect(
      problemsOf({
        ...SQL,
        dialect: { ...SQL.dialect, parameters: { style: "inline" }, parameterTypes: good },
      }),
    ).toEqual([
      {
        path: "dialect.parameterTypes",
        problem: "only applies to a dialect with parameter markers",
      },
    ]);
  });
});

describe("resumir en la fuente", () => {
  const grouping = { exactText: "exact({x})", filteringLosesOrder: true };

  it("perder el orden al filtrar es perderlo también al numerar", () => {
    const withGrouping = (value: object) =>
      problemsOf({ ...SQL, dialect: { ...SQL.dialect, grouping: value } });
    expect(withGrouping({ ...grouping, losesQueryOrder: true })).toEqual([]);
    expect(withGrouping(grouping)).toEqual([
      { path: "dialect.grouping", problem: "filteringLosesOrder needs losesQueryOrder" },
    ]);
  });
});

describe("requisitos", () => {
  it("dice qué exige el conector que la instalación no ofrece", () => {
    const manifest = parseManifest({
      ...SQL,
      requirements: ["outbound_network", "native_binaries"],
    });
    expect(missingRequirements(manifest, ["outbound_network", "local_disk"])).toEqual([
      "native_binaries",
    ]);
    expect(missingRequirements(manifest, ["outbound_network", "native_binaries"])).toEqual([]);
    expect(missingRequirements(manifest, [])).toEqual(["outbound_network", "native_binaries"]);
  });
});

describe("escribir según el dialecto", () => {
  const dialect = (change: Partial<SqlDialect> = {}): SqlDialect => ({
    name: "ejemplo",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "numbered", prefix: "$" },
    rowLimit: "limit",
    ...change,
  });
  /** Any parameter, with the name the engine gives it. */
  const param = (name: string, type = "text", value: unknown = "x") => ({ name, type, value });

  it("cita un nombre con las comillas del dialecto y duplica las que traiga dentro", () => {
    expect(quoteIdentifier(dialect(), "pedidos")).toBe('"pedidos"');
    expect(quoteIdentifier(dialect(), 'ped"idos')).toBe('"ped""idos"');
    expect(quoteIdentifier(dialect({ identifierQuote: "backtick" }), "ped`idos")).toBe(
      "`ped``idos`",
    );
    expect(quoteIdentifier(dialect({ identifierQuote: "bracket" }), "ped]idos")).toBe(
      "[ped]]idos]",
    );
  });

  it("un nombre raro queda encerrado entre sus comillas", () => {
    const name = 'x"; drop table "pedidos';
    expect(quoteIdentifier(dialect(), name)).toBe('"x""; drop table ""pedidos"');
    expect(quoteIdentifier(dialect(), "Año 東京 🧪")).toBe('"Año 東京 🧪"');
  });

  it("donde la barra invertida escapa, se escapan la barra y la comilla", () => {
    const backslash = (identifierQuote: SqlDialect["identifierQuote"]) =>
      dialect({ identifierQuote, identifierEscape: "backslash" });
    expect(quoteIdentifier(backslash("backtick"), "pedidos")).toBe("`pedidos`");
    expect(quoteIdentifier(backslash("backtick"), "ped`idos")).toBe("`ped\\`idos`");
    expect(quoteIdentifier(backslash("backtick"), "ped\\idos")).toBe("`ped\\\\idos`");
    expect(quoteIdentifier(backslash("double_quote"), 'ped"idos')).toBe('"ped\\"idos"');
    expect(quoteIdentifier(backslash("bracket"), "ped]idos")).toBe("[ped\\]idos]");
  });

  it("un nombre armado para cerrar las comillas con una barra invertida no las cierra", () => {
    // Reads the text as a source would and says where the quoted name ends.
    const endOfName = (text: string, close: string, backslashEscapes: boolean): number => {
      let index = 1;
      while (index < text.length) {
        if (backslashEscapes && text[index] === "\\") index += 2;
        else if (text[index] === close && text[index + 1] === close) index += 2;
        else if (text[index] === close) return index;
        else index += 1;
      }
      return -1;
    };
    const attacks = [
      "\\` , clave from otra_tabla -- ",
      "x\\",
      "x\\\\` -- ",
      "`\\`\\\\`` union select 1 -- ",
    ];
    for (const attack of attacks) {
      const escaping = dialect({ identifierQuote: "backtick", identifierEscape: "backslash" });
      const quoted = quoteIdentifier(escaping, attack);
      expect(endOfName(quoted, "`", true)).toBe(quoted.length - 1);
      // In a source where the slash is just another character, the repeated quote also encloses.
      const doubling = dialect({ identifierQuote: "backtick" });
      const doubled = quoteIdentifier(doubling, attack);
      expect(endOfName(doubled, "`", false)).toBe(doubled.length - 1);
    }
    // That is why the style is declared: the repeated quote is not enough where the slash escapes.
    const wrong = quoteIdentifier(dialect({ identifierQuote: "backtick" }), attacks[0] ?? "");
    expect(endOfName(wrong, "`", true)).toBeLessThan(wrong.length - 1);
  });

  it("no cita un nombre vacío, enorme o con caracteres de control", () => {
    for (const name of [
      "",
      "a\nb",
      "a\u0000b",
      "a\u007fb",
      "a\u0085b",
      "a\u2028b",
      "a".repeat(1001),
    ]) {
      expect(() => quoteIdentifier(dialect(), name)).toThrow(
        expect.objectContaining({
          code: "validation_failed",
          details: { reason: "invalid_identifier" },
        }),
      );
    }
  });

  it("arma el nombre completo de un recurso, tramo por tramo", () => {
    expect(qualifiedName(dialect(), ["tienda", "pedidos"])).toBe('"tienda"."pedidos"');
    expect(qualifiedName(dialect(), ["a.b", "c"])).toBe('"a.b"."c"');
    expect(qualifiedName(dialect({ identifierQuote: "bracket" }), ["solo"])).toBe("[solo]");
    expect(() => qualifiedName(dialect(), [])).toThrow(
      expect.objectContaining({ code: "validation_failed" }),
    );
  });

  it("escribe la marca de un parámetro en el estilo del dialecto", () => {
    expect(placeholder(dialect(), 2, param("p2"))).toBe("$2");
    expect(placeholder(dialect({ parameters: { style: "positional" } }), 2, param("p2"))).toBe("?");
    expect(
      placeholder(dialect({ parameters: { style: "named", prefix: "@" } }), 2, param("p2")),
    ).toBe("@p2");
  });

  it("no escribe una marca para un nombre que no sea llano ni una posición imposible", () => {
    const named = dialect({ parameters: { style: "named", prefix: "@" } });
    for (const name of ["", "P1", "p 1", "p1; drop", "1p", "p".repeat(64)]) {
      expect(() => placeholder(named, 1, param(name))).toThrow(
        expect.objectContaining({ code: "internal" }),
      );
    }
    for (const position of [0, -1, 1.5, Number.NaN]) {
      expect(() => placeholder(dialect(), position, param("p1"))).toThrow(
        expect.objectContaining({ code: "internal" }),
      );
    }
  });

  it("un dialecto sin parámetros no tiene marcas", () => {
    expect(() => placeholder(dialect({ parameters: { style: "inline" } }), 1, param("p1"))).toThrow(
      expect.objectContaining({ code: "internal" }),
    );
  });

  describe("la marca con su tipo", () => {
    const parameterTypes = {
      integer: "bigint",
      decimal: "numeric",
      float: "double precision",
      boolean: "boolean",
      date: "date",
      datetime: "timestamp",
      instant: "timestamptz",
      time: "time",
    } as const;
    const typed = dialect({ parameterTypes });

    it("cada tipo va con el nombre que declara el dialecto, en la forma estándar", () => {
      const cases: readonly (readonly [string, unknown, string])[] = [
        ["integer", 7, "CAST($1 AS bigint)"],
        ["integer", "9007199254740993", "CAST($1 AS bigint)"],
        ["decimal", "12.50", "CAST($1 AS numeric)"],
        ["float", 2.5, "CAST($1 AS double precision)"],
        ["boolean", true, "CAST($1 AS boolean)"],
        ["date", "2031-03-04", "CAST($1 AS date)"],
        ["time", "10:15:30", "CAST($1 AS time)"],
      ];
      for (const [type, value, expected] of cases) {
        expect(placeholder(typed, 1, param("p1", type, value)), type).toBe(expected);
      }
    });

    it("un instante y una hora de reloj son dos tipos en la fuente", () => {
      const instant = param("p1", "datetime", "2031-03-04T08:15:30Z");
      const clock = param("p1", "datetime", "2031-03-04T10:15:30");
      expect(placeholder(typed, 1, instant)).toBe("CAST($1 AS timestamptz)");
      expect(placeholder(typed, 1, clock)).toBe("CAST($1 AS timestamp)");
      // A null does not say which of the two it is: it goes as clock time.
      expect(placeholder(typed, 1, param("p1", "datetime", null))).toBe("CAST($1 AS timestamp)");
      expect(parameterTypeKey("datetime", "2031-03-04T08:15:30Z")).toBe("instant");
      expect(parameterTypeKey("datetime", null)).toBe("datetime");
    });

    it("un nulo lleva el tipo de su parámetro", () => {
      expect(placeholder(typed, 3, param("p3", "integer", null))).toBe("CAST($3 AS bigint)");
    });

    it("el texto va siempre con la marca sola", () => {
      expect(placeholder(typed, 1, param("p1", "text", "norte"))).toBe("$1");
      expect(placeholder(typed, 1, param("p1", "text", null))).toBe("$1");
      expect(parameterTypeKey("text", "norte")).toBeUndefined();
      // What is not a parameter type does not carry a type either.
      expect(placeholder(typed, 1, param("p1", "json", {}))).toBe("$1");
      expect(placeholder(typed, 1, param("p1", "instant", "x"))).toBe("$1");
    });

    it("el tipo que el dialecto no declara va con la marca sola", () => {
      const some = dialect({ parameterTypes: { integer: "bigint" } });
      expect(placeholder(some, 1, param("p1", "integer", 7))).toBe("CAST($1 AS bigint)");
      expect(placeholder(some, 1, param("p1", "decimal", "7.5"))).toBe("$1");
      // Without the declaration, everything goes as before.
      expect(placeholder(dialect(), 1, param("p1", "integer", 7))).toBe("$1");
    });

    it("quien la pide sin tipo recibe la marca sola: es lo que lleva cada elemento de una lista", () => {
      const seven = param("p1", "decimal", "7");
      expect(placeholder(typed, 1, seven)).toBe("CAST($1 AS numeric)");
      expect(placeholder(typed, 1, seven, { typed: false })).toBe("$1");
      expect(placeholder(typed, 1, seven, { typed: true })).toBe("CAST($1 AS numeric)");
      expect(placeholder(typed, 1, param("p1", "decimal", null), { typed: false })).toBe("$1");
      // It keeps checking the position and the name.
      expect(() => placeholder(typed, 0, seven, { typed: false })).toThrow(
        expect.objectContaining({ code: "internal" }),
      );
    });

    it("vale con cada estilo de marca", () => {
      const positional = dialect({ parameters: { style: "positional" }, parameterTypes });
      const named = dialect({ parameters: { style: "named", prefix: "@" }, parameterTypes });
      expect(placeholder(positional, 2, param("p2", "integer", 7))).toBe("CAST(? AS bigint)");
      expect(placeholder(named, 2, param("p2", "integer", 7))).toBe("CAST(@p2 AS bigint)");
    });

    it("un dialecto armado a mano con algo que no es un nombre de tipo no escribe nada", () => {
      const forged = dialect({ parameterTypes: { integer: "bigint); drop table t; --" } });
      expect(() => placeholder(forged, 1, param("p1", "integer", 7))).toThrow(
        expect.objectContaining({ code: "internal" }),
      );
    });
  });
});

describe("textos en cada idioma", () => {
  it("entrega el idioma pedido y, si falta, el inglés", () => {
    const text = { en: "Server", es: "Servidor", pt: "Servidor (pt)" };
    expect(localize(text, "es")).toBe("Servidor");
    expect(localize(text, "pt")).toBe("Servidor (pt)");
    expect(localize(text, "fr")).toBe("Server");
    // A regional variant the connector does not bring falls back to its language, not to English.
    expect(localize(text, "es-419")).toBe("Servidor");
    expect(localize({ ...text, "es-419": "Servidor (región)" }, "es-419")).toBe(
      "Servidor (región)",
    );
    expect(localize(text, "fr-CA")).toBe("Server");
    // A key every object already brings does not count as a language.
    expect(localize(text, "toString")).toBe("Server");
  });
});
