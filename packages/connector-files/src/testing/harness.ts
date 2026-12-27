/**
 * Cómo se prueba el conector de archivos con la suite de conformidad. La fuente de prueba son los
 * mismos datos de la suite escritos como archivos CSV, que se entregan como contenido subido:
 *
 *   pnpm conformance packages/connector-files/src/testing/harness.ts#filesHarness
 *
 * El conector no tiene credencial ni sale a la red, así que no hay una credencial equivocada ni
 * un servidor al que no se llegue: la suite salta esas dos comprobaciones y lo dice en el
 * informe. Los tipos que un archivo no distingue (decimales que son `float`, JSON y binarios) se
 * corrigen con `typeOverrides`, que es lo que haría una persona en la vista previa; los demás
 * los infiere el conector.
 */

import type { CommonType, UploadedContent } from "@mixto/connectors";
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureRead,
  FixtureTable,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { csvText, uploadedText } from "@mixto/source-kit/testing/csv-text";
import { createFilesConnector } from "../connector";

/** Lo que el archivo no dice de sí mismo, en la tabla de tipos. */
const TYPE_OVERRIDES: Readonly<Record<string, CommonType>> = {
  flotante: "float",
  documento: "json",
  binario: "binary",
};

/** Lo que dura cada trozo del archivo lento. */
const SLOW_CHUNK_MS = 50;
const SLOW_ROWS = 100;

/** Cómo se escribe cada tabla de la suite: como CSV o como JSON. */
type Format = "csv" | "json";

function fileOf(table: FixtureTable, format: Format): UploadedContent {
  const header = table.columns.map((column) => column.name);
  if (format === "csv") return uploadedText(`${table.key}.csv`, csvText(header, table.rows));
  const rows = table.rows.map((row) => {
    const fields = table.columns.map(({ name, type }, index) => {
      const value = row[index] ?? null;
      // Un número va como número, con sus cifras, también el que la suite entrega como texto
      // porque no cabe en un número de JavaScript.
      const numeric = type === "integer" || type === "decimal" || type === "float";
      const text = numeric && value !== null ? String(value) : JSON.stringify(value);
      return `${JSON.stringify(name)}:${text}`;
    });
    return `{${fields.join(",")}}`;
  });
  return uploadedText(`${table.key}.json`, `[${rows.join(",\n")}]`);
}

export interface FilesHarnessState {
  /** Cuántas lecturas del archivo siguen en curso. */
  open: number;
}

/** Un archivo que entrega una fila cada 50 ms: tarda cinco segundos en entregarlo todo. */
function slowFile(state: FilesHarnessState): UploadedContent {
  const encoder = new TextEncoder();
  return {
    name: "lento.csv",
    size: SLOW_ROWS * 4,
    async *stream() {
      state.open += 1;
      try {
        yield encoder.encode("id\n");
        for (let index = 1; index <= SLOW_ROWS; index += 1) {
          await new Promise((resolve) => setTimeout(resolve, SLOW_CHUNK_MS));
          yield encoder.encode(`${index}\n`);
        }
      } finally {
        state.open -= 1;
      }
    },
  };
}

async function startSource(
  fixture: ConformanceFixture,
  state: FilesHarnessState,
  format: Format,
): Promise<ConformanceSource> {
  const tables = new Map(fixture.tables.map((table) => [table.key, table]));
  const read = (key: FixtureTableKey): FixtureRead => {
    const table = tables.get(key);
    if (table === undefined) return { options: {} };
    return {
      // En un JSON, la columna `documento` es un objeto: con 0 niveles queda entera, como JSON.
      options: format === "json" ? { flattenDepth: 0 } : {},
      upload: fileOf(table, format),
      ...(key === "types" ? { typeOverrides: TYPE_OVERRIDES } : {}),
    };
  };
  return {
    network: createTestContext().network,
    config: {},
    // Sin catálogo, el recurso lo define lo que se sube: aquí el nombre de la tabla es su ruta.
    path: (key) => {
      const table = tables.get(key);
      return table === undefined ? undefined : [table.name];
    },
    read,
    // Lo que no existe para este conector: pedirle un recurso por su nombre, sin subir nada. No
    // tiene catálogo, así que lo rechaza como `configuration`. El nombre lleva la marca de la
    // suite, para buscarla en el mensaje fijo.
    missingRead: (marker) => ({ options: {}, resource: [`${marker}.csv`] }),
    slow: { read: { options: {}, upload: slowFile(state), typeOverrides: { id: "integer" } } },
    activeWork: async () => state.open,
    async stop() {},
  };
}

/**
 * Lo que guardaba la versión 1: una conexión sin datos y las opciones de un recurso sin hoja. La
 * versión 2 las lee tal cual.
 */
const STORED_V1 = {
  config: {},
  resource: {
    delimiter: "semicolon",
    header: true,
    encoding: "windows-1252",
    decimalSeparator: "comma",
    nullText: "NA",
  },
};

/** Lo que guardaba la versión 2: la hoja, y nada de JSON. La versión 3 lo lee tal cual. */
const STORED_V2 = {
  config: {},
  resource: { ...STORED_V1.resource, sheet: "Ventas" },
};

/** Lo que guardaba la versión 3: lo de JSON, con la marca decimal elegida y sin orden de fechas. */
const STORED_V3 = {
  config: {},
  resource: { ...STORED_V2.resource, recordsPath: "datos", flattenDepth: 3 },
};

/** Lo que guardaba la versión 4: la marca y el orden en automático. Vale tal cual. */
const STORED_V4 = {
  config: {},
  resource: { ...STORED_V3.resource, decimalSeparator: "auto", dateOrder: "auto" },
};

/** El arnés del conector de archivos, con las tablas escritas como CSV o como JSON. */
export function filesHarness(format: Format = "csv"): ConformanceHarness {
  const state: FilesHarnessState = { open: 0 };
  return {
    connector: createFilesConnector(),
    start: (fixture) => startSource(fixture, state, format),
    storedExamples: { 1: STORED_V1, 2: STORED_V2, 3: STORED_V3, 4: STORED_V4 },
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}
