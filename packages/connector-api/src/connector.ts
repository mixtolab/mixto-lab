/**
 * The API connector: the reference of the family that reads from an HTTP service with JSON. It
 * declares its manifest, tests the connection step by step and opens sessions that read a resource,
 * page by page. Everything else (the form, what is stored encrypted, the limits) comes from the
 * manifest or the engine.
 *
 * Opening a session requests the test path once, the same as the connection test: that way a bad
 * credential or a down service shows on opening and not on the first read.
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
  /** The error of the first step that failed, as `open` would throw it. */
  readonly error: SourceError | null;
  readonly writeAccess: WriteAccess;
}

function serviceOf(config: ApiConfig, context: ConnectorContext): Service {
  return { settings: settingsOf(config), network: context.network, log: context.log };
}

/**
 * Whether the credential can write, according to what the service says of itself: `OPTIONS` on the
 * test path and the actions it announces in `Allow`. A request that writes is never sent. That it
 * does not announce writing does not prove it cannot: that is why it never says `not_detected`.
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
    // Cancelling does cut the test; any other failure only leaves it undetermined.
    if (signal.aborted) throw error;
    return { step: { step: "write_check", status: "skipped" }, access: "unknown" };
  }
}

/**
 * The steps of the test: the address (`resolve`), an answer from the service (`connect`), that it
 * does not reject the credential (`authenticate`), that it lets the test path be read (`read`) and,
 * if asked, whether the credential can write (`write_check`).
 */
async function probe(
  service: Service,
  signal: AbortSignal,
  options: { readonly checkWrite: boolean },
): Promise<Probe> {
  const steps: TestStepResult[] = [];
  const failed = (step: "resolve" | "connect" | "authenticate" | "read", error: unknown): Probe => {
    // A cancelled test is not a step that failed: it comes out with the reason of whoever cancelled
    // it.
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
      // Closing the session also cuts the read still waiting for its first page.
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
            // A closed result no longer has to be released when closing the session.
            onClose: () => {
              if (opened) cursors.delete(opened);
            },
          });
          if (!open) {
            // The session closed just as the first page was arriving.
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
          // Closing the session releases the results that were left open.
          const left = [...cursors];
          cursors.clear();
          await Promise.all(left.map((cursor) => cursor.close().catch(() => undefined)));
        },
      };
    },
  });
}
