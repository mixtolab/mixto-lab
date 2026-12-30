/**
 * How the online spreadsheet connector is tested with the conformance suite: against a fake provider
 * (`simulated-service.ts`) raised on a free port, through the real network gateway, with a service account
 * with made-up keys.
 *
 *   pnpm conformance packages/connector-online-spreadsheet/src/testing/harness.ts#onlineSpreadsheetHarness
 *
 * The suite loads its tables as sheets of a spreadsheet and reads them back through the connector. A
 * spreadsheet holds numbers, texts, yes or no and dates; what it does not hold (the type of a float, a
 * document) is corrected by whoever builds the dataset with `typeOverrides`, as in the API connector.
 *
 * What this source cannot give, and the report says so:
 * - `binary` (`unsupportedTypes`): a spreadsheet does not hold bytes, and an empty cell is null, not
 *   an empty string. A binary can be read, as base64 text with the corrected type (it is tested by
 *   `connector.test.ts`); what does not fit is the suite's "empty but not null" value.
 * - `writer` and `partialWriter`: the connection test finds out whether the account can edit any
 *   spreadsheet (ADR 0095, point 8) and the suite checks that it does not say `not_detected` of one that can.
 *   `writer` is an editor account of the test spreadsheet; `partialWriter`, one that only reads the
 *   test spreadsheet (that of the suite, which the list brings first) and edits another. The connector
 *   session never writes (it only asks for the spreadsheet read permission), and since it does not declare
 *   `read_only_session`, the suite does not ask it to prove it with a write.
 */
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureRead,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createOnlineSpreadsheetConnector } from "../connector";
import {
  SIM_SLOW_SHEET,
  type SimAccount,
  type SimulatedSheets,
  startSimulatedSheets,
} from "./simulated-service";

/**
 * A connection as version 1 of the connector saved it: without `driveUrl`. Version 2 reads it as
 * is, and uses the public address of the files API.
 */
const STORED_V1 = {
  config: {
    provider: "google-sheets",
    credentials: "{}",
    apiUrl: "https://api.ejemplo.test",
    tokenUrl: "https://acceso.ejemplo.test/ficha",
    testSpreadsheet: "1PlanillaInventada0123456789",
    allowPlainHttp: false,
  },
  resource: {
    spreadsheet: "1PlanillaInventada0123456789",
    sheet: "Ventas",
    range: "A1:C9",
    header: true,
  },
} as const;

/** A port where nobody answers. */
const NOBODY_PORT = 1;

/** What a sheet does not say of the type table: whoever builds the dataset corrects it. */
const TYPE_OVERRIDES = { flotante: "float", documento: "json" } as const;

/** The data of a connection with the simulated provider, with the account said. */
export function sheetsConfig(service: SimulatedSheets, account: SimAccount) {
  return {
    provider: "google-sheets",
    credentials: account.credentials,
    apiUrl: service.apiUrl,
    tokenUrl: service.tokenUrl,
    driveUrl: service.filesUrl,
    testSpreadsheet: service.suite.id,
    // The fake provider speaks http on this machine.
    allowPlainHttp: true,
  } as const;
}

/** How each table of the suite is read: its sheet, with the headers in the first row. */
export function sheetTableRead(service: SimulatedSheets, key: FixtureTableKey): FixtureRead {
  const options = { spreadsheet: service.suite.id, sheet: SHEET_NAMES[key], header: true };
  return key === "types" ? { options, typeOverrides: TYPE_OVERRIDES } : { options };
}

const SHEET_NAMES: Readonly<Record<FixtureTableKey, string>> = {
  types: "tipos",
  long: "largo",
  hostile: "hostil",
  hostile_column: "columna_rara",
  hostile_table: 'tabla "rara" `con` ]barras\\ \\` \\"',
};

async function startSource(
  fixture: ConformanceFixture,
  observe: ((service: SimulatedSheets) => void) | undefined,
): Promise<ConformanceSource> {
  const service = await startSimulatedSheets({ tables: fixture.tables });
  observe?.(service);
  const config = sheetsConfig(service, service.accounts.reader);
  // An editor account of a spreadsheet, and that also reads the suite one without being able to
  // edit it.
  const { editor } = service.accounts;
  const editable = service.addSpreadsheet([{ name: "Datos", rows: [["id"], [1]] }], [], [editor]);
  service.suite.sharedWith.add(editor.email);
  return {
    // The real gateway, with the default rule: this machine is reached, the metadata is not.
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: sheetsConfig(service, service.accounts.stranger),
    unreachable: {
      ...config,
      apiUrl: `http://127.0.0.1:${NOBODY_PORT}`,
      tokenUrl: `http://127.0.0.1:${NOBODY_PORT}/oauth2/token`,
      driveUrl: `http://127.0.0.1:${NOBODY_PORT}`,
    },
    noReadPermission: sheetsConfig(service, service.accounts.nobody),
    writer: { ...sheetsConfig(service, editor), testSpreadsheet: editable.id },
    partialWriter: sheetsConfig(service, editor),
    // Without a catalog, what is read is said by the options: here the sheet counts as its name.
    path: (key) => [SHEET_NAMES[key]],
    read: (key) => sheetTableRead(service, key),
    // A sheet the spreadsheet does not have: the provider answers 400 (it does not understand the
    // range), and the connector reports it as `configuration`. The suite's mark goes in the sheet
    // name.
    missingRead: (marker) => ({
      options: { spreadsheet: service.suite.id, sheet: marker, header: true },
    }),
    // A sheet that takes a second and a half to answer.
    slow: {
      read: { options: { spreadsheet: service.suite.id, sheet: SIM_SLOW_SHEET, header: true } },
    },
    activeWork: async () => service.stats.inFlight,
    stop: () => service.close(),
  };
}

/**
 * The connector's harness. `observe` receives the simulated provider when it is raised, so a test
 * looks at its counts (tokens delivered, permissions asked, writes rejected).
 */
export function onlineSpreadsheetHarness(
  observe?: (service: SimulatedSheets) => void,
): ConformanceHarness {
  return {
    connector: createOnlineSpreadsheetConnector(),
    start: (fixture) => startSource(fixture, observe),
    // What version 1 saved: without the address of the files API.
    storedExamples: { 1: STORED_V1 },
    unsupportedTypes: ["binary"],
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}
