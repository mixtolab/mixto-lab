/**
 * The remote file connector: a file with rows and columns that lives in a place the person chose (a link, a
 * cloud folder, an object store), read with the same reading as an uploaded file. It declares its manifest,
 * tests the connection step by step and opens sessions that read a file. What is particular to each provider
 * is in its adapter (`providers/`); here the contract is left.
 *
 * It is read-only: it never sends a request that writes, and only reads within the chosen place (each
 * adapter checks the name a resource asks for before touching the network).
 *
 * The file is not copied: it is downloaded while being read and the reading of `@mixto/source-kit` walks it
 * as it walks an uploaded file. A text file or a JSON first goes through the same check that it is text that
 * an uploaded one goes through (`textChecked`), and if the reading downloads it twice (to infer the types),
 * the two downloads have to give the same bytes (`content.ts`). A JSON is always downloaded twice. An Excel
 * workbook is downloaded once and read in memory, with its cap, like an uploaded one
 * (`@mixto/source-kit/workbook`).
 *
 * Opening a session identifies itself to the provider, the same as the connection test: that way a bad
 * credential or a server that cannot be reached show on opening and not on the first read. With a link to a
 * folder that is requesting the test file (`providers/link.ts`).
 */
import {
  type ConnectorContext,
  defineConnector,
  type FieldValues,
  failedStep,
  type ResultCursor,
  SourceError,
  type SourceErrorClass,
  type TestReport,
  type TestStep,
  type TestStepResult,
  testReport,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { readAsBefore } from "@mixto/source-kit/file-options";
import { readFile, textChecked } from "@mixto/source-kit/file-reader";
import { untilAborted } from "@mixto/source-kit/http";
import { remoteContent } from "./content";
import { REMOTE_FILE_MANIFEST } from "./manifest";
import type { FileProvider, ProviderSession } from "./provider";
import { PROVIDERS, providerOf } from "./providers";
import { readFormatOf, resourceSettingsOf } from "./settings";

/** The classes of an error that means "it was not reached": the `connect` step. */
const NOT_REACHED: readonly SourceErrorClass[] = ["unavailable", "timeout"];

export interface RemoteFileOptions {
  /** The adapters that are known. Tests put their own (with the signature clock fixed). */
  readonly providers?: readonly FileProvider[];
}

/** Checks with the network gateway each server the session is going to call. */
async function resolveTargets(session: ProviderSession, context: ConnectorContext): Promise<void> {
  for (const target of session.targets) {
    await untilAborted(context.network.endpoint(target), context.signal);
  }
}

export function createRemoteFileConnector(options: RemoteFileOptions = {}) {
  const providers = options.providers ?? PROVIDERS;
  const sessionOf = (config: FieldValues, context: ConnectorContext): ProviderSession =>
    providerOf(config, providers).open(config, context.network);

  return defineConnector({
    manifest: REMOTE_FILE_MANIFEST,
    // Version 2: adds JSON to the formats and its reading options, with a default value. What was
    // stored with 1 holds as is. Version 3 reads the decimal mark and dates on its own: earlier
    // ones keep being read as before. Version 4 adds the options that say that same thing.
    upgrades: { 1: {}, 2: { resource: readAsBefore }, 3: {} },

    async test(config, context): Promise<TestReport> {
      const steps: TestStepResult[] = [];
      const { signal } = context;
      const failed = (step: TestStep, error: unknown) => {
        // A cancelled test is not a step that failed: it comes out with the reason of whoever
        // cancelled it.
        if (signal.aborted) throw error;
        steps.push(failedStep(step, error));
        return testReport(steps);
      };

      let session: ProviderSession;
      try {
        session = sessionOf(config, context);
        await resolveTargets(session, context);
        steps.push({ step: "resolve", status: "passed" });
      } catch (error) {
        return failed("resolve", error);
      }

      let identified: boolean;
      try {
        identified = await session.authenticate(signal);
      } catch (error) {
        // A server that does not answer is not a bad credential.
        const unreached = error instanceof SourceError && NOT_REACHED.includes(error.errorClass);
        return failed(unreached ? "connect" : "authenticate", error);
      }
      steps.push(
        { step: "connect", status: "passed" },
        { step: "authenticate", status: identified ? "passed" : "skipped" },
      );

      try {
        const read = await session.checkRead(signal);
        steps.push({ step: "read", status: read ? "passed" : "skipped" });
      } catch (error) {
        return failed("read", error);
      }

      // What follows cannot bring down the test: the connection was already tested and can be used.
      try {
        const writeAccess = await session.checkWrite(signal);
        steps.push({
          step: "write_check",
          status: writeAccess === "unknown" ? "skipped" : "passed",
        });
        return testReport(steps, { writeAccess });
      } catch (error) {
        if (signal.aborted) throw error;
        const { error: why } = failedStep("write_check", error);
        steps.push({ step: "write_check", status: "skipped", ...(why ? { error: why } : {}) });
        return testReport(steps, { writeAccess: "unknown" });
      }
    },

    async open(config, context) {
      const session = sessionOf(config, context);
      await resolveTargets(session, context);
      await session.authenticate(context.signal);

      const cursors = new Set<ResultCursor>();
      // Closing the session also cuts the download still in progress.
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
          // It is checked before asking anything: a name that leaves the chosen place does not
          // reach the network.
          const target = session.targetOf(settings.file);
          const format = readFormatOf(settings.format, target.name);
          const signal = AbortSignal.any([call.signal, closing.signal]);
          const content = remoteContent(target.name, () =>
            session.download(target, { maxBytes: request.limits.maxBytesRead, signal }),
          );
          let opened: ResultCursor | undefined;
          opened = await readFile({
            // A text goes through the same check as an upload; a workbook is checked by its reader.
            ...(format === "excel"
              ? { upload: content, kind: "workbook" as const }
              : { upload: textChecked(content), kind: format }),
            options: settings.fileOptions,
            typeOverrides: request.typeOverrides ?? {},
            limits: request.limits,
            signal,
            // A closed result no longer has to be released when closing the session.
            onClose: () => {
              if (opened) cursors.delete(opened);
            },
          });
          if (!open) {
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
