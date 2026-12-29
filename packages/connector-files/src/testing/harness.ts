/**
 * How the file connector is tested with the conformance suite. The test source is the same suite
 * data written as CSV files, which are delivered as uploaded content:
 *
 *   pnpm conformance packages/connector-files/src/testing/harness.ts#filesHarness
 *
 * The connector has no credential and does not go out to the network, so there is no wrong
 * credential nor a server one cannot reach: the suite skips those two checks and says so in the
 * report. The types a file does not distinguish (decimals that are `float`, JSON and binaries) are
 * corrected with `typeOverrides`, which is what a person would do in the preview; the connector
 * infers the rest.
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

/** What the file does not say of itself, in the type table. */
const TYPE_OVERRIDES: Readonly<Record<string, CommonType>> = {
  flotante: "float",
  documento: "json",
  binario: "binary",
};

/** How long each chunk of the slow file lasts. */
const SLOW_CHUNK_MS = 50;
const SLOW_ROWS = 100;

/** How each table of the suite is written: as CSV or as JSON. */
type Format = "csv" | "json";

function fileOf(table: FixtureTable, format: Format): UploadedContent {
  const header = table.columns.map((column) => column.name);
  if (format === "csv") return uploadedText(`${table.key}.csv`, csvText(header, table.rows));
  const rows = table.rows.map((row) => {
    const fields = table.columns.map(({ name, type }, index) => {
      const value = row[index] ?? null;
      // A number goes as a number, with its digits, also the one the suite delivers as text because
      // it does not fit in a JavaScript number.
      const numeric = type === "integer" || type === "decimal" || type === "float";
      const text = numeric && value !== null ? String(value) : JSON.stringify(value);
      return `${JSON.stringify(name)}:${text}`;
    });
    return `{${fields.join(",")}}`;
  });
  return uploadedText(`${table.key}.json`, `[${rows.join(",\n")}]`);
}

export interface FilesHarnessState {
  /** How many reads of the file are still in progress. */
  open: number;
}

/** A file that delivers a row every 50 ms: it takes five seconds to deliver everything. */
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
      // In a JSON, the `documento` column is an object: with 0 levels it stays whole, as JSON.
      options: format === "json" ? { flattenDepth: 0 } : {},
      upload: fileOf(table, format),
      ...(key === "types" ? { typeOverrides: TYPE_OVERRIDES } : {}),
    };
  };
  return {
    network: createTestContext().network,
    config: {},
    // Without a catalog, the resource is defined by what is uploaded: here the table name is its
    // path.
    path: (key) => {
      const table = tables.get(key);
      return table === undefined ? undefined : [table.name];
    },
    read,
    // What does not exist for this connector: asking it for a resource by its name, without
    // uploading anything. It has no catalog, so it rejects it as `configuration`. The name carries
    // the suite's mark, to look for it in the fixed message.
    missingRead: (marker) => ({ options: {}, resource: [`${marker}.csv`] }),
    slow: { read: { options: {}, upload: slowFile(state), typeOverrides: { id: "integer" } } },
    activeWork: async () => state.open,
    async stop() {},
  };
}

/**
 * What version 1 saved: a connection without data and the options of a resource without a sheet.
 * Version 2 reads them as they are.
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

/** What version 2 saved: the sheet, and nothing of JSON. Version 3 reads it as it is. */
const STORED_V2 = {
  config: {},
  resource: { ...STORED_V1.resource, sheet: "Ventas" },
};

/** What version 3 saved: the JSON part, with the decimal mark chosen and no date order. */
const STORED_V3 = {
  config: {},
  resource: { ...STORED_V2.resource, recordsPath: "datos", flattenDepth: 3 },
};

/** What version 4 saved: the mark and the order on automatic. Valid as it is. */
const STORED_V4 = {
  config: {},
  resource: { ...STORED_V3.resource, decimalSeparator: "auto", dateOrder: "auto" },
};

/** The harness of the file connector, with the tables written as CSV or as JSON. */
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
