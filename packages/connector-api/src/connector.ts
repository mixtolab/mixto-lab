/**
 * El conector de API: la referencia de la familia que lee de un servicio HTTP con JSON. Declara su
 * manifiesto, prueba la conexión por pasos y abre sesiones que leen un recurso, página a página.
 * Todo lo demás (el formulario, qué se guarda cifrado, los límites) sale del manifiesto o del
 * motor.
 *
 * Abrir una sesión pide una vez la ruta de prueba, igual que la prueba de conexión: así una
 * credencial mala o un servicio caído se ven al abrir y no en la primera lectura.
 */
import {
  type ConnectorContext,
  defineConnector,
  failedStep,
  type ResultCursor,
  SourceError,
  type TestReport,
  type TestStepResult,
  testReport,
  type WriteAccess,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { API_MANIFEST } from "./manifest";
import { readResource } from "./reader";
import { discardBody, type Service, send, statusError, untilAborted } from "./service";
import { type ApiConfig, resourceSettingsOf, serviceUrl, settingsOf } from "./settings";

const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

interface Probe {
  readonly steps: TestStepResult[];
  /** El error del primer paso que falló, tal como lo lanzaría `open`. */
  readonly error: SourceError | null;
  readonly writeAccess: WriteAccess;
}

function serviceOf(config: ApiConfig, context: ConnectorContext): Service {
  return { settings: settingsOf(config), network: context.network, log: context.log };
}

/**
 * Si la credencial puede escribir, según lo que el servicio dice de sí mismo: `OPTIONS` sobre la
 * ruta de prueba y las acciones que anuncia en `Allow`. Nunca se manda una petición que escriba.
 * Que no anuncie escritura no prueba que no pueda: por eso nunca dice `not_detected`.
 */
async function writeCheck(
  service: Service,
  url: URL,
  signal: AbortSignal,
): Promise<{ step: TestStepResult; access: WriteAccess }> {
  try {
    const response = await send(service, url, "OPTIONS", signal);
    await discardBody(response);
    const allowed = response.headers.get("allow");
    if (response.status < 200 || response.status > 299 || allowed === null) {
      return { step: { step: "write_check", status: "skipped" }, access: "unknown" };
    }
    const methods = allowed.split(",").map((method) => method.trim().toUpperCase());
    const writes = methods.some((method) => WRITE_METHODS.includes(method));
    return {
      step: { step: "write_check", status: "passed" },
      access: writes ? "detected" : "unknown",
    };
  } catch (error) {
    // Cancelar sí corta la prueba; cualquier otra falla solo deja sin averiguar.
    if (signal.aborted) throw error;
    return { step: { step: "write_check", status: "skipped" }, access: "unknown" };
  }
}

/**
 * Los pasos de la prueba: la dirección (`resolve`), una respuesta del servicio (`connect`), que no
 * rechace la credencial (`authenticate`), que deje leer la ruta de prueba (`read`) y, si se pide,
 * si la credencial puede escribir (`write_check`).
 */
async function probe(
  service: Service,
  signal: AbortSignal,
  options: { readonly checkWrite: boolean },
): Promise<Probe> {
  const steps: TestStepResult[] = [];
  const failed = (step: "resolve" | "connect" | "authenticate" | "read", error: unknown): Probe => {
    // Una prueba cancelada no es un paso que falló: sale con el motivo de quien la canceló.
    if (signal.aborted) throw error;
    steps.push(failedStep(step, error));
    return {
      steps,
      error: error instanceof SourceError ? error : null,
      writeAccess: "unknown",
    };
  };
  const { base, testPath, port } = service.settings;
  const url = serviceUrl(base, testPath);

  try {
    await untilAborted(service.network.endpoint({ host: base.hostname, port }), signal);
    steps.push({ step: "resolve", status: "passed" });
  } catch (error) {
    return failed("resolve", error);
  }

  let response: Response;
  try {
    response = await send(service, url, "GET", signal);
  } catch (error) {
    return failed("connect", error);
  }
  steps.push({ step: "connect", status: "passed" });
  await discardBody(response);

  if (response.status === 401) {
    return failed("authenticate", statusError(service, response, "GET", testPath));
  }
  steps.push({ step: "authenticate", status: "passed" });
  if (response.status < 200 || response.status > 299) {
    return failed("read", statusError(service, response, "GET", testPath));
  }
  steps.push({ step: "read", status: "passed" });

  if (!options.checkWrite) return { steps, error: null, writeAccess: "unknown" };
  const { step, access } = await writeCheck(service, url, signal);
  steps.push(step);
  return { steps, error: null, writeAccess: access };
}

export function createApiConnector() {
  return defineConnector({
    manifest: API_MANIFEST,

    async test(config, context): Promise<TestReport> {
      let service: Service;
      try {
        service = serviceOf(config, context);
      } catch (error) {
        return testReport([failedStep("resolve", error)]);
      }
      const result = await probe(service, context.signal, { checkWrite: true });
      return testReport(result.steps, { writeAccess: result.writeAccess });
    },

    async open(config, context) {
      const service = serviceOf(config, context);
      const result = await probe(service, context.signal, { checkWrite: false });
      if (result.error) throw result.error;

      const cursors = new Set<ResultCursor>();
      // Cerrar la sesión corta también la lectura que todavía espera su primera página.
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
          const resource = resourceSettingsOf(request.options);
          let opened: ResultCursor | undefined;
          opened = await readResource({
            service,
            resource,
            typeOverrides: request.typeOverrides,
            limits: request.limits,
            signal: AbortSignal.any([call.signal, closing.signal]),
            // Un resultado cerrado ya no hay que soltarlo al cerrar la sesión.
            onClose: () => {
              if (opened) cursors.delete(opened);
            },
          });
          if (!open) {
            // La sesión se cerró justo cuando llegaba la primera página.
            await opened.close();
            throw new AppError("internal", "The session is closed");
          }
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
