/**
 * The template connector: it meets the contract (ADR 0022) over a `SourceDriver`. Almost everything
 * here is contract and does not change from one source to another; what changes is in `driver.ts`.
 *
 * What it meets, and the conformance suite checks:
 * - `test` does not throw for a problem of the source: it reports it in the step that failed. It
 *   reports only the steps that apply to the source: without a network there is no `resolve`, and
 *   without a credential there is no `authenticate`.
 * - `open` delivers a session with exactly the methods the manifest declares, and a `close` that
 *   can be called twice.
 * - Batches bring rows (never empty), do not go over `maxBatchRows` or `maxRows`, and at the end
 *   comes `null`. Closing a result halfway leaves the session free.
 * - A cancelled call ends soon and releases what it had taken.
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
  /** The source connected to. The conformance suite puts the fake one. */
  readonly driver?: SourceDriver;
}

/** Gathers rows in batches of `maxBatchRows` and cuts at `maxRows`, without cutting before. */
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

    // If some day you change the connection fields, raise `settingsVersion` in the manifest and
    // write here the conversion from the old version to the new one:
    //   upgrades: { 1: { config: (values) => ({ ...values, host: values.server }) } },
    upgrades: {},

    /** The connection test, step by step. A step that fails cuts the following ones. */
    async test(config, context) {
      const steps: TestStepResult[] = [];
      const attempt = async <T>(step: TestStepResult["step"], run: () => Promise<T> | T) => {
        try {
          const value = await run();
          steps.push({ step, status: "passed" });
          return { value };
        } catch (error) {
          // `failedStep` only accepts source errors: anything else is a connector failure.
          steps.push(failedStep(step, error));
          return null;
        }
      };
      let connected: { value: SourceLink } | null;
      if (isLocalDriver(driver)) {
        // A local source has no server to find: the `resolve` step is not reported.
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
        // A source without a credential has nothing to present: the step is not reported either.
        const { authenticate } = link;
        if (authenticate && !(await attempt("authenticate", () => authenticate.call(link)))) {
          return testReport(steps);
        }
        if (!(await attempt("read", () => link.checkRead()))) return testReport(steps);
        // The product only reads, and the credential is the only guarantee: if it can write, it is
        // warned. Not being able to find out is not a failure of the test (the interface shows that
        // it is not known); a failure of the connector itself, or a cancelled test, is thrown.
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
          // The resource options arrive validated against the manifest fields and with their
          // default values: the contract does it before calling `read` (ADR 0066). With `firstRows`
          // at 0 or 1.5, this method is not even called. Here it is an integer of 1 or more, or it
          // does not come.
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
