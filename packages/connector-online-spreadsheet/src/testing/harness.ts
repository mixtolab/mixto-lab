/**
 * Cómo se prueba el conector de planilla en línea con la suite de conformidad: contra un
 * proveedor de mentira (`simulated-service.ts`) que se levanta en un puerto libre, por la puerta
 * a la red de verdad, con una cuenta de servicio de llaves inventadas.
 *
 *   pnpm conformance packages/connector-online-spreadsheet/src/testing/harness.ts#onlineSpreadsheetHarness
 *
 * La suite carga sus tablas como hojas de una planilla y las lee de vuelta por el conector. Una
 * planilla guarda números, textos, sí o no y fechas; lo que no guarda (el tipo de un flotante, un
 * documento) lo corrige quien arma el dataset con `typeOverrides`, como en el conector de API.
 *
 * Lo que esta fuente no puede dar, y el informe lo dice:
 * - `binary` (`unsupportedTypes`): una planilla no guarda bytes, y una celda vacía es nula, no
 *   una cadena vacía. Un binario sí se lee, como texto en base64 con el tipo corregido (lo prueba
 *   `connector.test.ts`); lo que no cabe es el valor "vacío pero no nulo" de la suite.
 * - `writer` y `partialWriter`: la prueba de conexión averigua si la cuenta puede editar alguna
 *   planilla (ADR 0095, punto 8) y la suite comprueba que no diga `not_detected` de una que sí.
 *   `writer` es una cuenta editora de la planilla de prueba; `partialWriter`, una que solo lee la
 *   planilla de prueba (la de la suite, que la lista trae primero) y edita otra. La sesión del
 *   conector no escribe nunca (solo pide el permiso de lectura de planillas), y como no declara
 *   `read_only_session`, la suite no le pide que lo demuestre con una escritura.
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
 * Una conexión como la guardaba la versión 1 del conector: sin `driveUrl`. La versión 2 la lee tal
 * cual, y usa la dirección pública de la API de archivos.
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

/** Un puerto donde no atiende nadie. */
const NOBODY_PORT = 1;

/** Lo que una hoja no dice de la tabla de tipos: lo corrige quien arma el dataset. */
const TYPE_OVERRIDES = { flotante: "float", documento: "json" } as const;

/** Los datos de una conexión con el proveedor simulado, con la cuenta que se diga. */
export function sheetsConfig(service: SimulatedSheets, account: SimAccount) {
  return {
    provider: "google-sheets",
    credentials: account.credentials,
    apiUrl: service.apiUrl,
    tokenUrl: service.tokenUrl,
    driveUrl: service.filesUrl,
    testSpreadsheet: service.suite.id,
    // El proveedor de mentira habla http en esta máquina.
    allowPlainHttp: true,
  } as const;
}

/** Cómo se lee cada tabla de la suite: su hoja, con los encabezados en la primera fila. */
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
  // Una cuenta editora de una planilla, y que además lee la de la suite sin poder editarla.
  const { editor } = service.accounts;
  const editable = service.addSpreadsheet([{ name: "Datos", rows: [["id"], [1]] }], [], [editor]);
  service.suite.sharedWith.add(editor.email);
  return {
    // La puerta de verdad, con la regla por defecto: esta máquina se alcanza, los metadatos no.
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
    // Sin catálogo, lo que se lee lo dicen las opciones: aquí la hoja cuenta como su nombre.
    path: (key) => [SHEET_NAMES[key]],
    read: (key) => sheetTableRead(service, key),
    // Una hoja que la planilla no tiene: el proveedor responde 400 (no entiende el rango), y el
    // conector lo informa como `configuration`. La marca de la suite va en el nombre de la hoja.
    missingRead: (marker) => ({
      options: { spreadsheet: service.suite.id, sheet: marker, header: true },
    }),
    // Una hoja que tarda un segundo y medio en responder.
    slow: {
      read: { options: { spreadsheet: service.suite.id, sheet: SIM_SLOW_SHEET, header: true } },
    },
    activeWork: async () => service.stats.inFlight,
    stop: () => service.close(),
  };
}

/**
 * El arnés del conector. `observe` recibe el proveedor simulado cuando se levanta, para que una
 * prueba mire sus cuentas (fichas entregadas, permisos pedidos, escrituras rechazadas).
 */
export function onlineSpreadsheetHarness(
  observe?: (service: SimulatedSheets) => void,
): ConformanceHarness {
  return {
    connector: createOnlineSpreadsheetConnector(),
    start: (fixture) => startSource(fixture, observe),
    // Lo que guardaba la versión 1: sin la dirección de la API de archivos.
    storedExamples: { 1: STORED_V1 },
    unsupportedTypes: ["binary"],
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}
