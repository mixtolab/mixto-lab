/**
 * Cómo se prueba el conector de API con la suite de conformidad: contra un servicio web de
 * mentira (`simulated-service.ts`) que se levanta en un puerto libre, por la puerta a la red
 * de verdad, con la credencial en una cabecera, listas paginadas y un límite de peticiones.
 *
 *   pnpm conformance packages/connector-api/src/testing/harness.ts#apiHarness
 *
 * La suite carga sus tablas en el servicio y las lee de vuelta por el conector. Cada tabla se
 * pagina de una manera distinta, para que la suite pase por las cuatro. Los tipos que el JSON no
 * distingue (decimales, enteros enormes, horas, documentos, binarios) se corrigen con
 * `typeOverrides`, que es lo que haría una persona al armar el dataset.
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

/** Una clave que el servicio rechaza, larga y reconocible. */
const WRONG_TOKEN = "otra-clave-equivocada-91";
/** Un puerto donde no atiende nadie. */
const NOBODY_PORT = 1;
/** Cada cuántas peticiones a `/largo` el servicio pide ir más despacio. */
const THROTTLE_EVERY = 4;

/** Lo que el JSON no dice de la tabla de tipos: lo corrige quien arma el dataset. */
const TYPE_OVERRIDES = {
  entero: "integer",
  decimal_alto: "decimal",
  hora: "time",
  documento: "json",
  binario: "binary",
} as const;

/** Cómo se lee cada tabla de la suite del servicio simulado: la ruta, la paginación y los tipos. */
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
    // El servicio de mentira habla http en esta máquina.
    allowPlainHttp: true,
  } as const;
  return {
    // La puerta de verdad, con la regla por defecto: esta máquina se alcanza, los metadatos no.
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: { ...config, token: WRONG_TOKEN },
    unreachable: { ...config, baseUrl: `http://127.0.0.1:${NOBODY_PORT}${SERVICE_PREFIX}` },
    noReadPermission: { ...config, token: service.tokens.nobody },
    writer: { ...config, token: service.tokens.writer },
    // Sin catálogo, el recurso lo definen las opciones: aquí la ruta cuenta como su nombre.
    path: (key) => [TABLE_ROUTES[key].slice(1)],
    read: apiTableRead,
    // Una ruta que el servicio no tiene: responde 404, y el conector lo informa como
    // `configuration`. La marca de la suite va en la ruta, para buscarla en el mensaje fijo.
    missingRead: (marker) => ({ options: { path: `/${marker}`, recordsPath: "datos" } }),
    // Una página cada 150 ms: tarda un segundo y medio en entregarlo todo.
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
 * El arnés del conector de API. `observe` recibe el servicio cuando se levanta, para que una
 * prueba mire sus cuentas (páginas entregadas, peticiones rechazadas por el límite).
 */
export function apiHarness(observe?: (service: SimulatedService) => void): ConformanceHarness {
  return {
    connector: createApiConnector(),
    start: (fixture) => startSource(fixture, observe),
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}
