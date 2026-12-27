/**
 * El conector de archivos: la referencia de la familia que lee un contenido que sube una persona.
 * No sale a ninguna red ni guarda nada: recibe el contenido en cada lectura y entrega sus filas
 * por lotes. Un archivo de texto, un libro de Excel y un JSON se leen con la misma lectura
 * (`@mixto/source-kit/file-reader`), que es también la de un archivo remoto. Dónde se guarda el archivo y en qué tabla quedan las filas lo decide la app.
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
    // Versión 2: las opciones de un recurso suman la hoja de un libro (`sheet`), opcional y sin
    // valor en lo guardado antes, que lee entonces la primera hoja visible. Lo de la versión 1 vale
    // tal cual. La 3 suma las opciones de un JSON, con valor por defecto: lo de la 2 también vale.
    // La 4 lee la marca decimal y las fechas solas: lo anterior se sigue leyendo como antes. La 5
    // suma las opciones que dicen eso mismo, y lo de la 4 vale tal cual.
    upgrades: { 1: {}, 2: {}, 3: { resource: readAsBefore }, 4: {} },

    // No hay nada a lo que conectarse: la prueba solo deja ver que el conector está listo. Un
    // archivo no se puede escribir por aquí, así que no hay credencial que advertir.
    async test(_config, _context: ConnectorContext): Promise<TestReport> {
      return testReport([{ step: "read", status: "passed" }], { writeAccess: "not_detected" });
    },

    async open() {
      const cursors = new Set<ResultCursor>();
      // Cerrar la sesión corta también la lectura que todavía espera su primer trozo.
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
            // La app solo acepta las extensiones del manifiesto: cada una dice cómo se lee.
            kind: fileKindOf(request.upload.name) ?? "text",
            options: fileOptionsOf(request.options),
            typeOverrides: request.typeOverrides ?? {},
            limits: request.limits,
            signal: AbortSignal.any([call.signal, closing.signal]),
            // Un resultado cerrado ya no hay que soltarlo al cerrar la sesión.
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
          // Cerrar la sesión suelta los resultados que hayan quedado abiertos.
          const left = [...cursors];
          cursors.clear();
          await Promise.all(left.map((cursor) => cursor.close().catch(() => undefined)));
        },
      };
    },
  });
}
