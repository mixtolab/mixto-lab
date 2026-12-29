/**
 * The online spreadsheet connector: a sheet of a spreadsheet, and its range, as a table. It
 * declares its manifest, tests the connection step by step and opens sessions that read a sheet.
 * What is particular to each provider is in its adapter (`providers/`); here the contract is left.
 *
 * It is read-only: it never sends a request that writes. The load, the preview and the refresh ask
 * the provider only for the permission to read spreadsheets. The connection test, and only it, also
 * asks for a second permission, also read-only, to find out whether the account can edit some
 * spreadsheet (`write_check`, ADR 0095, point 8): if it can, `detected`; if all the ones the
 * account sees were seen and none, `not_detected`; if the permission is not granted, the provider
 * does not answer or there are more spreadsheets than the cap, `unknown` with its reason and the
 * connection is still useful.
 *
 * Opening a session identifies itself to the provider, the same as the connection test: that way a
 * bad credential or a server that cannot be reached show on opening and not on the first read.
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

/** A positive integer of the connection, or the default value if it is missing or no good. */
function limitOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

/** The classes of an error that means "it was not reached": the `connect` step. */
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
    // Version 2: the connection adds the files API address (`driveUrl`), optional and without a
    // value in what was stored before, which then uses the public address. The version 1 data holds
    // as is.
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
        // A cancelled test is not a step that failed: it comes out with the reason of whoever
        // cancelled it.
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
        // A server that does not answer is not a bad credential.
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
      // What follows cannot bring down the test: the connection was already tested and can be used.
      // If it cannot be found out, the step is skipped with its reason and `writeAccess` stays at
      // `unknown`.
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
        // Looking and having nothing to say (the account sees no spreadsheet) is not a failure: the
        // step is skipped, without a reason, and `not_detected` is not said.
        steps.push({
          step: "write_check",
          status: writeAccess === "unknown" ? "skipped" : "passed",
        });
        return testReport(steps, { writeAccess });
      } catch (error) {
        // Whoever asked for the test cut it: it comes out with their reason, not as `unknown`.
        if (signal.aborted) throw error;
        // The check's deadline ran out, not that of whoever asked for the test.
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
      // Closing the session also cuts the read still waiting for the provider.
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
          // It is checked before asking anything: a badly written sheet or range do not reach the
          // provider.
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
            // A closed result no longer has to be released when closing the session.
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
          // Closing the session releases the results that were left open.
          const left = [...cursors];
          cursors.clear();
          await Promise.all(left.map((cursor) => cursor.close().catch(() => undefined)));
        },
      };
    },
  });
}
