/**
 * El conector de planilla en línea: una hoja de una planilla, y su rango, como una tabla. Declara
 * su manifiesto, prueba la conexión por pasos y abre sesiones que leen una hoja. Lo propio de cada
 * proveedor está en su adaptador (`providers/`); aquí queda el contrato.
 *
 * Es solo lectura: nunca manda una petición que escriba. La carga, la vista previa y el refresco
 * piden al proveedor solo el permiso de lectura de planillas. La prueba de conexión, y solo ella,
 * pide además un segundo permiso, también de solo lectura, para averiguar si la cuenta puede
 * editar alguna planilla (`write_check`, ADR 0095, punto 8): si puede, `detected`; si se vieron
 * todas las que la cuenta ve y ninguna, `not_detected`; si el permiso no se concede, el proveedor
 * no responde o hay más planillas que el tope, `unknown` con su motivo y la conexión sigue
 * sirviendo.
 *
 * Abrir una sesión se identifica ante el proveedor, igual que la prueba de conexión: así una
 * credencial mala o un servidor al que no se llega se ven al abrir y no en la primera lectura.
 */
import {
  type ConnectorContext,
  defineConnector,
  failedStep,
  type ResultCursor,
  SourceError,
  type SourceErrorClass,
  type TestReport,
  type TestStepResult,
  testReport,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { untilAborted } from "./http";
import {
  ONLINE_SPREADSHEET_MANIFEST,
  WRITE_CHECK_MAX_FILES,
  WRITE_CHECK_MAX_SECONDS,
} from "./manifest";
import type { ProviderSession, SheetsProvider } from "./provider";
import { providerOf } from "./providers";
import { readGrid } from "./reader";
import { resourceSettingsOf } from "./settings";

/** Un entero positivo de la conexión, o el valor por defecto si falta o no sirve. */
function limitOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

/** Las clases de un error que quiere decir "no se llegó": el paso `connect`. */
const NOT_REACHED: readonly SourceErrorClass[] = ["unavailable", "timeout"];

function sessionOf(
  provider: SheetsProvider,
  config: Parameters<SheetsProvider["open"]>[0],
  context: ConnectorContext,
): ProviderSession {
  return provider.open(config, context.network, context.log);
}

export function createOnlineSpreadsheetConnector() {
  return defineConnector({
    manifest: ONLINE_SPREADSHEET_MANIFEST,
    // Versión 2: la conexión suma la dirección de la API de archivos (`driveUrl`), opcional y sin
    // valor en lo guardado antes, que usa entonces la dirección pública. Los datos de la versión 1
    // valen tal cual.
    upgrades: { 1: {} },

    async test(config, context): Promise<TestReport> {
      const steps: TestStepResult[] = [];
      const { signal } = context;
      let provider: SheetsProvider;
      let session: ProviderSession;
      try {
        provider = providerOf(config);
        session = sessionOf(provider, config, context);
      } catch (error) {
        return testReport([failedStep("resolve", error)]);
      }
      const failed = (step: "resolve" | "connect" | "authenticate" | "read", error: unknown) => {
        // Una prueba cancelada no es un paso que falló: sale con el motivo de quien la canceló.
        if (signal.aborted) throw error;
        steps.push(failedStep(step, error));
        return testReport(steps);
      };

      try {
        for (const target of session.targets) {
          await untilAborted(context.network.endpoint(target), signal);
        }
        steps.push({ step: "resolve", status: "passed" });
      } catch (error) {
        return failed("resolve", error);
      }

      try {
        await session.authenticate(signal);
      } catch (error) {
        // Un servidor que no contesta no es una credencial mala.
        const unreached = error instanceof SourceError && NOT_REACHED.includes(error.errorClass);
        return failed(unreached ? "connect" : "authenticate", error);
      }
      steps.push({ step: "connect", status: "passed" }, { step: "authenticate", status: "passed" });

      const { testSpreadsheet } = config;
      const tested =
        typeof testSpreadsheet === "string" && testSpreadsheet.trim() !== ""
          ? testSpreadsheet
          : null;
      if (tested !== null) {
        try {
          await session.checkRead(provider.spreadsheetOf(tested), signal);
          steps.push({ step: "read", status: "passed" });
        } catch (error) {
          return failed("read", error);
        }
      } else {
        steps.push({ step: "read", status: "skipped" });
      }
      // Lo que sigue no puede tumbar la prueba: la conexión ya se probó y se puede usar. Si no se
      // averigua, el paso se salta con su motivo y `writeAccess` queda en `unknown`.
      const maxFiles = limitOf(config.writeCheckMaxFiles, WRITE_CHECK_MAX_FILES);
      const budget = AbortSignal.timeout(
        limitOf(config.writeCheckMaxSeconds, WRITE_CHECK_MAX_SECONDS) * 1000,
      );
      const within = AbortSignal.any([signal, budget]);
      try {
        const writeAccess = await session.checkWrite({
          spreadsheet: tested === null ? null : provider.spreadsheetOf(tested),
          maxFiles,
          signal: within,
        });
        // Mirar y no tener nada que decir (la cuenta no ve ninguna planilla) no es un fallo: el
        // paso se salta, sin motivo, y no se dice `not_detected`.
        steps.push({
          step: "write_check",
          status: writeAccess === "unknown" ? "skipped" : "passed",
        });
        return testReport(steps, { writeAccess });
      } catch (error) {
        // Quien pidió la prueba la cortó: sale con su motivo, no como `unknown`.
        if (signal.aborted) throw error;
        // Se acabó el plazo de la revisión, no el de quien pidió la prueba.
        const reason = budget.aborted
          ? new SourceError("timeout", "The check of the permissions ran out of time")
          : error;
        const { error: why } = failedStep("write_check", reason);
        steps.push({ step: "write_check", status: "skipped", ...(why ? { error: why } : {}) });
        return testReport(steps, { writeAccess: "unknown" });
      }
    },

    async open(config, context) {
      const provider = providerOf(config);
      const session = sessionOf(provider, config, context);
      for (const target of session.targets) {
        await untilAborted(context.network.endpoint(target), context.signal);
      }
      await session.authenticate(context.signal);

      const cursors = new Set<ResultCursor>();
      // Cerrar la sesión corta también la lectura que todavía espera al proveedor.
      const closing = new AbortController();
      let open = true;
      return {
        async read(request, call) {
          if (!open) throw new AppError("internal", "The session is closed");
          call.signal.throwIfAborted();
          if (request.upload !== undefined) {
            throw new SourceError("configuration", "This connector does not read uploaded content");
          }
          if (request.resource !== undefined && request.resource.length > 0) {
            throw new SourceError(
              "configuration",
              "This connector has no catalog: say what to read with the resource options",
            );
          }
          const settings = resourceSettingsOf(request.options);
          // Se revisa antes de pedir nada: una hoja o un rango mal escritos no llegan al proveedor.
          const target = provider.targetOf(settings);
          const signal = AbortSignal.any([call.signal, closing.signal]);
          const grid = await session.readGrid(target, {
            maxBytes: request.limits.maxBytesRead,
            signal,
          });
          if (!open) throw new AppError("internal", "The session is closed");
          let opened: ResultCursor | undefined;
          opened = readGrid({
            grid,
            header: settings.header,
            typeOverrides: request.typeOverrides ?? {},
            limits: request.limits,
            signal,
            // Un resultado cerrado ya no hay que soltarlo al cerrar la sesión.
            onClose: () => {
              if (opened) cursors.delete(opened);
            },
          });
          cursors.add(opened);
          return opened;
        },

        async close() {
          if (!open) return;
          open = false;
          closing.abort(new AppError("internal", "The session is closed"));
          // Cerrar la sesión suelta los resultados que hayan quedado abiertos.
          const left = [...cursors];
          cursors.clear();
          await Promise.all(left.map((cursor) => cursor.close().catch(() => undefined)));
        },
      };
    },
  });
}
