/**
 * How the API connector is tested with the conformance suite: against a fake web service
 * (`simulated-service.ts`) raised on a free port, through the real network gateway, with the
 * credential in a header, paginated lists and a request limit.
 *
 *   pnpm conformance packages/connector-api/src/testing/harness.ts#apiHarness
 *
 * The suite loads its tables into the service and reads them back through the connector. Each table
 * is paginated in a different way, so the suite goes through all four. The types JSON does not
 * distinguish (decimals, huge integers, times, documents, binaries) are corrected with
 * `typeOverrides`, which is what a person would do on building the dataset.
 */
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureRead,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createApiConnector } from "../connector";
import {
  SERVICE_PREFIX,
  type SimulatedService,
  SLOW_ROUTE,
  startSimulatedService,
  TABLE_ROUTES,
} from "./simulated-service";

/** A key the service rejects, long and recognizable. */
const WRONG_TOKEN = "otra-clave-equivocada-91";
/** A port where nobody answers. */
const NOBODY_PORT = 1;
/** Every how many requests to `/largo` the service asks to go slower. */
const THROTTLE_EVERY = 4;

/** What JSON does not say of the type table: whoever builds the dataset corrects it. */
const TYPE_OVERRIDES = {
  entero: "integer",
  decimal_alto: "decimal",
  hora: "time",
  documento: "json",
  binario: "binary",
} as const;

/**
 * How each table of the suite is read from the simulated service: the path, the pagination and the
 * types.
 */
export function apiTableRead(key: FixtureTableKey): FixtureRead {
  const path = TABLE_ROUTES[key];
  switch (key) {
    case "types":
      return { options: { path, recordsPath: "datos" }, typeOverrides: TYPE_OVERRIDES };
    case "long":
      return {
        options: {
          path,
          recordsPath: "datos",
          pagination: "cursor",
          pageSize: 100,
          pageSizeParam: "limite",
          cursorParam: "cursor",
          nextPath: "siguiente",
        },
      };
    case "hostile":
      return {
        options: {
          path,
          recordsPath: "datos",
          pagination: "page",
          pageSize: 50,
          pageSizeParam: "tamano",
          pageParam: "pagina",
        },
      };
    case "hostile_column":
      return {
        options: {
          path,
          recordsPath: "datos",
          pagination: "offset",
          pageSize: 50,
          pageSizeParam: "tamano",
          offsetParam: "desde",
        },
      };
    case "hostile_table":
      return {
        options: {
          path,
          recordsPath: "items",
          pagination: "next_url",
          nextPath: "enlaces.siguiente",
        },
      };
  }
}

async function startSource(
  fixture: ConformanceFixture,
  observe: ((service: SimulatedService) => void) | undefined,
): Promise<ConformanceSource> {
  const service = await startSimulatedService({
    tables: fixture.tables,
    throttleEvery: THROTTLE_EVERY,
    pageDelayMs: 150,
  });
  observe?.(service);
  const config = {
    baseUrl: service.baseUrl,
    authType: "bearer",
    token: service.tokens.reader,
    // The fake service speaks http on this machine.
    allowPlainHttp: true,
  } as const;
  return {
    // The real gateway, with the default rule: this machine is reached, the metadata is not.
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: { ...config, token: WRONG_TOKEN },
    unreachable: { ...config, baseUrl: `http://127.0.0.1:${NOBODY_PORT}${SERVICE_PREFIX}` },
    noReadPermission: { ...config, token: service.tokens.nobody },
    writer: { ...config, token: service.tokens.writer },
    // Without a catalog, the resource is defined by the options: here the path counts as its name.
    path: (key) => [TABLE_ROUTES[key].slice(1)],
    read: apiTableRead,
    // A path the service does not have: it answers 404, and the connector reports it as
    // `configuration`. The suite's mark goes in the path, to look for it in the fixed message.
    missingRead: (marker) => ({ options: { path: `/${marker}`, recordsPath: "datos" } }),
    // A page every 150 ms: it takes a second and a half to deliver everything.
    slow: {
      read: {
        options: {
          path: SLOW_ROUTE,
          recordsPath: "datos",
          pagination: "cursor",
          pageSize: 10,
          pageSizeParam: "limite",
          cursorParam: "cursor",
          nextPath: "siguiente",
        },
      },
    },
    activeWork: async () => service.stats.inFlight,
    stop: () => service.close(),
  };
}

/**
 * The harness of the API connector. `observe` receives the service when it is raised, so a test
 * looks at its counts (pages delivered, requests rejected by the limit).
 */
export function apiHarness(observe?: (service: SimulatedService) => void): ConformanceHarness {
  return {
    connector: createApiConnector(),
    start: (fixture) => startSource(fixture, observe),
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}
