/**
 * The files connector: the reference of the family that reads content a person uploads. It does not go out to
 * any network or store anything: it receives the content on each read and delivers its rows in batches. A
 * text file, an Excel workbook and a JSON are read with the same reading (`@mixto/source-kit/file-reader`),
 * which is also that of a remote file. Where the file is kept and in which table the rows end up is decided
 * by the app.
 */
import {
  type ConnectorContext,
  defineConnector,
  type ResultCursor,
  SourceError,
  type TestReport,
  testReport,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { fileKindOf, fileOptionsOf, readAsBefore } from "@mixto/source-kit/file-options";
import { readFile } from "@mixto/source-kit/file-reader";
import { FILES_MANIFEST } from "./manifest";

export function createFilesConnector() {
  return defineConnector({
    manifest: FILES_MANIFEST,
    // Version 2: a resource's options add the sheet of a workbook (`sheet`), optional and without a
    // value in what was stored before, which then reads the first visible sheet. What is from
    // version 1 holds as is. Version 3 adds the options of a JSON, with a default value: what is
    // from 2 also holds. Version 4 reads the decimal mark and dates on its own: earlier ones keep
    // being read as before. Version 5 adds the options that say that same thing, and what is from 4
    // holds as is.
    upgrades: { 1: {}, 2: {}, 3: { resource: readAsBefore }, 4: {} },

    // There is nothing to connect to: the test only shows that the connector is ready. A file
    // cannot be written from here, so there is no credential to warn about.
    async test(_config, _context: ConnectorContext): Promise<TestReport> {
      return testReport([{ step: "read", status: "passed" }], { writeAccess: "not_detected" });
    },

    async open() {
      const cursors = new Set<ResultCursor>();
      // Closing the session also cuts the read still waiting for its first chunk.
      const closing = new AbortController();
      let open = true;
      return {
        async read(request, call) {
          if (!open) throw new AppError("internal", "The session is closed");
          call.signal.throwIfAborted();
          if (request.upload === undefined || (request.resource?.length ?? 0) > 0) {
            throw new SourceError("configuration", "Upload a file to read it", {
              sourceMessage: "this connector reads an uploaded file, not a resource of a catalog",
            });
          }
          let opened: ResultCursor | undefined;
          opened = await readFile({
            upload: request.upload,
            // The app only accepts the extensions of the manifest: each one says how it is read.
            kind: fileKindOf(request.upload.name) ?? "text",
            options: fileOptionsOf(request.options),
            typeOverrides: request.typeOverrides ?? {},
            limits: request.limits,
            signal: AbortSignal.any([call.signal, closing.signal]),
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
