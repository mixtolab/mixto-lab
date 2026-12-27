/**
 * El conector de la plantilla: cumple el contrato (ADR 0022) sobre un `SourceDriver`. Casi todo
 * lo que hay aquí es contrato y no cambia de una fuente a otra; lo que cambia está en `driver.ts`.
 *
 * Lo que cumple, y la suite de conformidad comprueba:
 * - `test` no lanza por un problema de la fuente: lo informa en el paso que falló. Informa solo
 *   los pasos que le aplican a la fuente: sin red no hay `resolve`, y sin credencial no hay
 *   `authenticate`.
 * - `open` entrega una sesión con justo los métodos que declara el manifiesto, y un `close` que se
 *   puede llamar dos veces.
 * - Los lotes traen filas (nunca vacíos), no pasan de `maxBatchRows` ni de `maxRows`, y al final
 *   viene `null`. Cerrar un resultado a la mitad deja la sesión libre.
 * - Un llamado cancelado termina pronto y suelta lo que tenía tomado.
 */

import {
  type CallOptions,
  cursorFromBatches,
  defineConnector,
  type ExecutionLimits,
  failedStep,
  type Row,
  SourceError,
  type TestStepResult,
  testReport,
  type WriteAccess,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { plantillaDriver } from "./driver";
import { PLANTILLA_MANIFEST } from "./manifest";
import { isLocalDriver, type SourceDriver, type SourceLink } from "./source";

export interface PlantillaOptions {
  /** La fuente a la que se conecta. La suite de conformidad pone la de mentira. */
  readonly driver?: SourceDriver;
}

/** Junta filas en lotes de a `maxBatchRows` y corta en `maxRows`, sin cortar antes. */
async function* inBatches(
  rows: AsyncIterable<Row>,
  limits: ExecutionLimits,
  call: CallOptions,
): AsyncGenerator<readonly Row[]> {
  const batchSize = Math.max(1, limits.maxBatchRows);
  let batch: Row[] = [];
  let count = 0;
  for await (const row of rows) {
    call.signal.throwIfAborted();
    batch.push(row);
    count += 1;
    if (batch.length >= batchSize) {
      yield batch;
      batch = [];
    }
    if (count >= limits.maxRows) break;
  }
  if (batch.length > 0) yield batch;
}

export function createPlantillaConnector(options: PlantillaOptions = {}) {
  const driver = options.driver ?? plantillaDriver;

  return defineConnector({
    manifest: PLANTILLA_MANIFEST,

    // Si algún día cambias los campos de la conexión, sube `settingsVersion` en el manifiesto y
    // escribe aquí la conversión de la versión vieja a la nueva:
    //   upgrades: { 1: { config: (values) => ({ ...values, host: values.server }) } },
    upgrades: {},

    /** La prueba de conexión, paso por paso. Un paso que falla corta los siguientes. */
    async test(config, context) {
      const steps: TestStepResult[] = [];
      const attempt = async <T>(step: TestStepResult["step"], run: () => Promise<T> | T) => {
        try {
          const value = await run();
          steps.push({ step, status: "passed" });
          return { value };
        } catch (error) {
          // `failedStep` solo acepta errores de la fuente: otra cosa es una falla del conector.
          steps.push(failedStep(step, error));
          return null;
        }
      };
      let connected: { value: SourceLink } | null;
      if (isLocalDriver(driver)) {
        // Una fuente local no tiene servidor que encontrar: el paso `resolve` no se informa.
        connected = await attempt("connect", () => driver.open(config, context));
      } else {
        const resolved = await attempt("resolve", () => driver.resolve(config, context));
        if (!resolved) return testReport(steps);
        const endpoint = resolved.value;
        connected = await attempt("connect", () => driver.connect(endpoint, config, context));
      }
      if (!connected) return testReport(steps);
      const link = connected.value;
      try {
        // Una fuente sin credencial no tiene qué presentar: el paso tampoco se informa.
        const { authenticate } = link;
        if (authenticate && !(await attempt("authenticate", () => authenticate.call(link)))) {
          return testReport(steps);
        }
        if (!(await attempt("read", () => link.checkRead()))) return testReport(steps);
        // El producto solo lee, y la credencial es la única garantía: si puede escribir, se avisa.
        // No poder averiguarlo no es un fallo de la prueba (la interfaz muestra que no se sabe);
        // una falla del propio conector, o una prueba cancelada, sí se lanza.
        let writeAccess: WriteAccess = "unknown";
        try {
          writeAccess = await link.detectWrite();
          steps.push({ step: "write_check", status: "passed" });
        } catch (error) {
          if (context.signal.aborted || !(error instanceof SourceError)) throw error;
          steps.push({ step: "write_check", status: "skipped" });
        }
        const sourceVersion = link.version();
        return testReport(steps, {
          writeAccess,
          ...(sourceVersion === undefined ? {} : { sourceVersion }),
        });
      } finally {
        await link.close();
      }
    },

    async open(config, context) {
      const link = isLocalDriver(driver)
        ? await driver.open(config, context)
        : await driver.connect(await driver.resolve(config, context), config, context);
      try {
        await link.authenticate?.();
      } catch (error) {
        await link.close();
        throw error;
      }
      let isOpen = true;
      const assertOpen = () => {
        if (!isOpen) throw new AppError("internal", "The session is closed");
      };

      return {
        async introspect(request) {
          assertOpen();
          await link.checkRead();
          return link.catalog(request.maxResources);
        },

        async read(request, call) {
          assertOpen();
          await link.checkRead();
          if (!request.resource) {
            throw new SourceError("configuration", "Choose a resource to read");
          }
          // Las opciones del recurso llegan validadas contra los campos del manifiesto y con
          // sus valores por defecto: lo hace el contrato antes de llamar a `read` (ADR 0066). Con
          // `firstRows` en 0 o en 1,5, este método ni siquiera se llama. Aquí es un entero de 1 o
          // más, o no viene.
          const { firstRows } = request.options;
          const limits: ExecutionLimits =
            firstRows === undefined
              ? request.limits
              : { ...request.limits, maxRows: Math.min(request.limits.maxRows, firstRows) };
          const scan = await link.scan(request.resource, call);
          return cursorFromBatches(scan.columns, inBatches(scan.rows, limits, call));
        },

        async close() {
          if (!isOpen) return;
          isOpen = false;
          await link.close();
        },
      };
    },
  });
}
