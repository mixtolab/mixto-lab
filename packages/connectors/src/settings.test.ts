import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type AnyConnector, checkConnector, testReport } from "./connector";
import {
  readStoredConfig,
  readStoredResourceOptions,
  settingsErrorReason,
  splitSecrets,
} from "./settings";
import {
  createMemoryRowsConnector,
  createMemorySqlConnector,
  MEMORY_ROWS_MANIFEST,
  MEMORY_SQL_MANIFEST,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "./testing";

const sql: AnyConnector = createMemorySqlConnector([]);
const rows: AnyConnector = createMemoryRowsConnector([]);

const CURRENT = { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD };

/** El error con que se rechaza lo guardado. */
function rejection(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error("Se esperaba un rechazo");
}

describe("leer los datos guardados de una conexión", () => {
  it("lo guardado con la versión actual se valida y se devuelve", () => {
    expect(readStoredConfig(sql, { settingsVersion: 2, values: CURRENT })).toEqual(CURRENT);
  });

  it("pone los valores por defecto de los campos que faltan", () => {
    const { port: _port, ...withoutPort } = CURRENT;
    expect(readStoredConfig(sql, { settingsVersion: 2, values: withoutPort })).toEqual(CURRENT);
  });

  it("lo guardado con una versión anterior se convierte antes de validar", () => {
    const old = { server: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD };
    expect(readStoredConfig(sql, { settingsVersion: 1, values: old })).toEqual(CURRENT);
  });

  it("la forma vieja ya no vale con la versión nueva", () => {
    const old = { server: SAMPLE_HOST, user: "lectora", password: SAMPLE_PASSWORD };
    const error = rejection(() => readStoredConfig(sql, { settingsVersion: 2, values: old }));
    expect(error.code).toBe("validation_failed");
    expect(settingsErrorReason(error)).toBe("invalid_fields");
    expect(error.details).toEqual({
      connector: "memory-sql",
      part: "config",
      reason: "invalid_fields",
      settingsVersion: 2,
      problems: [
        { field: "server", problem: "unknown_field" },
        { field: "host", problem: "required" },
      ],
    });
  });

  it("rechaza lo guardado por una versión más nueva del conector", () => {
    const error = rejection(() => readStoredConfig(sql, { settingsVersion: 3, values: CURRENT }));
    expect(error.code).toBe("validation_failed");
    expect(settingsErrorReason(error)).toBe("newer_version");
    expect(error.details).toEqual({
      connector: "memory-sql",
      part: "config",
      reason: "newer_version",
      settingsVersion: 3,
      currentVersion: 2,
    });
  });

  it("rechaza lo guardado sin una versión válida", () => {
    for (const settingsVersion of [0, -1, 1.5, Number.NaN, "2", null, undefined]) {
      const stored = { settingsVersion: settingsVersion as number, values: CURRENT };
      const error = rejection(() => readStoredConfig(sql, stored));
      expect(settingsErrorReason(error)).toBe("missing_version");
    }
  });

  it("ningún rechazo trae un valor guardado", () => {
    const stored = [
      { settingsVersion: 2, values: { ...CURRENT, port: SAMPLE_PASSWORD } },
      { settingsVersion: 2, values: { ...CURRENT, [SAMPLE_PASSWORD]: SAMPLE_PASSWORD } },
      { settingsVersion: 3, values: CURRENT },
      { settingsVersion: 1, values: SAMPLE_PASSWORD },
    ];
    for (const item of stored) {
      const error = rejection(() => readStoredConfig(sql, item));
      // El nombre de un campo desconocido sí se dice; su valor, no.
      const said = JSON.stringify([error.message, error.details]).replaceAll(
        `"field":"${SAMPLE_PASSWORD}"`,
        "",
      );
      expect(said).not.toContain(SAMPLE_PASSWORD);
    }
  });
});

describe("conversiones entre versiones", () => {
  const label = { en: "Label", es: "Etiqueta" };
  const manifest = {
    ...MEMORY_ROWS_MANIFEST,
    id: "ejemplo-versiones",
    settingsVersion: 4,
    config: { fields: [{ key: "address", kind: "text", label, required: true }] },
    resource: { fields: [{ key: "sheetName", kind: "text", label, required: false }] },
  };
  const calls: string[] = [];
  const connector = checkConnector({
    manifest,
    test: async () => testReport([]),
    open: async () => ({ close: async () => {} }),
    upgrades: {
      1: {
        config: ({ url, ...rest }: Readonly<Record<string, unknown>>) => {
          calls.push("1.config");
          return { ...rest, location: url };
        },
      },
      // La versión 3 no cambió nada.
      2: {},
      3: {
        config: ({ location, ...rest }: Readonly<Record<string, unknown>>) => {
          calls.push("3.config");
          return { ...rest, address: location };
        },
        resource: ({ sheet, ...rest }: Readonly<Record<string, unknown>>) => {
          calls.push("3.resource");
          return { ...rest, sheetName: sheet };
        },
      },
    },
  });

  it("aplica cada paso en orden, desde la versión guardada hasta la actual", () => {
    calls.length = 0;
    const stored = { settingsVersion: 1, values: { url: "datos.ejemplo.test" } };
    expect(readStoredConfig(connector, stored)).toEqual({ address: "datos.ejemplo.test" });
    expect(calls).toEqual(["1.config", "3.config"]);
  });

  it("parte del paso que corresponde a la versión guardada", () => {
    calls.length = 0;
    const stored = { settingsVersion: 3, values: { location: "datos.ejemplo.test" } };
    expect(readStoredConfig(connector, stored)).toEqual({ address: "datos.ejemplo.test" });
    expect(calls).toEqual(["3.config"]);
  });

  it("las opciones de un recurso tienen su propia conversión", () => {
    calls.length = 0;
    const stored = { settingsVersion: 1, values: { sheet: "Ventas" } };
    expect(readStoredResourceOptions(connector, stored)).toEqual({ sheetName: "Ventas" });
    expect(calls).toEqual(["3.resource"]);
  });

  it("la conversión no cambia lo que estaba guardado", () => {
    const values = Object.freeze({ url: "datos.ejemplo.test" });
    readStoredConfig(connector, { settingsVersion: 1, values });
    expect(values).toEqual({ url: "datos.ejemplo.test" });
  });

  it("una conversión que falla es un error del conector, no de lo guardado", () => {
    const cause = new Error(`no pude leer ${SAMPLE_PASSWORD}`);
    const broken = checkConnector({
      manifest: { ...manifest, settingsVersion: 2 },
      test: async () => testReport([]),
      open: async () => ({ close: async () => {} }),
      upgrades: {
        1: {
          config: () => {
            throw cause;
          },
        },
      },
    });
    const error = rejection(() => readStoredConfig(broken, { settingsVersion: 1, values: {} }));
    expect(error.code).toBe("internal");
    expect(settingsErrorReason(error)).toBe("upgrade_failed");
    expect(error.cause).toBe(cause);
    expect(error.details).toEqual({
      connector: "ejemplo-versiones",
      part: "config",
      reason: "upgrade_failed",
      settingsVersion: 1,
    });
    expect(error.message).not.toContain(SAMPLE_PASSWORD);
  });

  it("lo guardado que no es un objeto no llega a la conversión", () => {
    for (const values of [null, "texto", 7, ["lista"]]) {
      const error = rejection(() => readStoredConfig(connector, { settingsVersion: 1, values }));
      expect(settingsErrorReason(error)).toBe("upgrade_failed");
    }
  });
});

describe("leer las opciones guardadas de un recurso", () => {
  it("se validan contra los campos del recurso", () => {
    const stored = { settingsVersion: 1, values: { firstRows: 10 } };
    expect(readStoredResourceOptions(rows, stored)).toEqual({ firstRows: 10, separator: "comma" });
  });

  it("rechaza una opción que el conector no conoce o no acepta", () => {
    const unknown = rejection(() =>
      readStoredResourceOptions(rows, { settingsVersion: 1, values: { hoja: "Ventas" } }),
    );
    expect(unknown.details).toMatchObject({
      part: "resource",
      reason: "invalid_fields",
      problems: [{ field: "hoja", problem: "unknown_field" }],
    });
    const invalid = rejection(() =>
      readStoredResourceOptions(rows, { settingsVersion: 1, values: { separator: "tab" } }),
    );
    expect(invalid.details).toMatchObject({
      problems: [{ field: "separator", problem: "not_an_option" }],
    });
  });

  it("un conector sql no tiene opciones de recurso", () => {
    expect(readStoredResourceOptions(sql, { settingsVersion: 2, values: {} })).toEqual({});
    const error = rejection(() =>
      readStoredResourceOptions(sql, { settingsVersion: 2, values: { firstRows: 1 } }),
    );
    expect(settingsErrorReason(error)).toBe("invalid_fields");
  });
});

describe("otros errores", () => {
  it("un error que no es de lo guardado no tiene motivo", () => {
    expect(settingsErrorReason(new Error("otro"))).toBeNull();
    expect(settingsErrorReason(null)).toBeNull();
  });
});

describe("separar lo secreto de lo legible", () => {
  it("lo que el manifiesto marca como secreto va aparte", () => {
    expect(splitSecrets(MEMORY_SQL_MANIFEST, CURRENT)).toEqual({
      plain: { host: SAMPLE_HOST, port: 7000, user: "lectora" },
      secrets: { password: SAMPLE_PASSWORD },
    });
  });

  it("lo legible nunca trae un secreto", () => {
    const { plain } = splitSecrets(MEMORY_SQL_MANIFEST, CURRENT);
    expect(JSON.stringify(plain)).not.toContain(SAMPLE_PASSWORD);
    expect(Object.isFrozen(plain)).toBe(true);
  });

  it("un conector sin secretos no separa nada", () => {
    const label = { en: "Label", es: "Etiqueta" };
    const manifest = {
      ...MEMORY_ROWS_MANIFEST,
      config: { fields: [{ key: "folder", kind: "text", label, required: true }] },
    } as const;
    expect(splitSecrets(manifest, { folder: "datos" })).toEqual({
      plain: { folder: "datos" },
      secrets: {},
    });
  });
});
