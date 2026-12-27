/**
 * El conector de archivo remoto: un archivo con filas y columnas que vive en un lugar que eligió la
 * persona (un enlace, una carpeta en la nube, un almacén de objetos), leído con la misma lectura que
 * un archivo subido. Declara su manifiesto, prueba la conexión por pasos y abre sesiones que leen un
 * archivo. Lo propio de cada proveedor está en su adaptador (`providers/`); aquí queda el contrato.
 *
 * Es solo lectura: nunca manda una petición que escriba, y solo lee dentro del lugar elegido (cada
 * adaptador revisa el nombre que pide un recurso antes de tocar la red).
 *
 * El archivo no se copia: se baja mientras se lee y la lectura de `@mixto/source-kit` lo recorre
 * como recorre un archivo subido. Un archivo de texto o un JSON pasa antes la misma revisión de que
 * sea texto que pasa uno subido (`textChecked`), y si la lectura lo baja dos veces (para inferir los tipos),
 * las dos descargas tienen que dar los mismos bytes (`content.ts`). Un JSON se baja siempre dos
 * veces. Un libro de Excel se baja una
 * vez y se lee en memoria, con su tope, como uno subido (`@mixto/source-kit/workbook`).
 *
 * Abrir una sesión se identifica ante el proveedor, igual que la prueba de conexión: así una
 * credencial mala o un servidor al que no se llega se ven al abrir y no en la primera lectura. Con
 * un enlace a una carpeta eso es pedir el archivo de prueba (`providers/link.ts`).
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

/** Las clases de un error que quiere decir "no se llegó": el paso `connect`. */
const NOT_REACHED: readonly SourceErrorClass[] = ["unavailable", "timeout"];

export interface RemoteFileOptions {
  /** Los adaptadores que se conocen. Las pruebas ponen los suyos (con el reloj de la firma fijo). */
  readonly providers?: readonly FileProvider[];
}

/** Revisa con la puerta a la red cada servidor al que va a llamar la sesión. */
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
    // Versión 2: suma JSON a los formatos y sus opciones de lectura, con valor por defecto. Lo
    // guardado con la 1 vale tal cual. La 3 lee la marca decimal y las fechas solas: lo anterior se
    // sigue leyendo como antes. La 4 suma las opciones que dicen eso mismo.
    upgrades: { 1: {}, 2: { resource: readAsBefore }, 3: {} },

    async test(config, context): Promise<TestReport> {
      const steps: TestStepResult[] = [];
      const { signal } = context;
      const failed = (step: TestStep, error: unknown) => {
        // Una prueba cancelada no es un paso que falló: sale con el motivo de quien la canceló.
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
        // Un servidor que no contesta no es una credencial mala.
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

      // Lo que sigue no puede tumbar la prueba: la conexión ya se probó y se puede usar.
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
      // Cerrar la sesión corta también la descarga que todavía está en curso.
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
          // Se revisa antes de pedir nada: un nombre que sale del lugar elegido no llega a la red.
          const target = session.targetOf(settings.file);
          const format = readFormatOf(settings.format, target.name);
          const signal = AbortSignal.any([call.signal, closing.signal]);
          const content = remoteContent(target.name, () =>
            session.download(target, { maxBytes: request.limits.maxBytesRead, signal }),
          );
          let opened: ResultCursor | undefined;
          opened = await readFile({
            // Un texto pasa la misma revisión que una subida; un libro lo revisa su lector.
            ...(format === "excel"
              ? { upload: content, kind: "workbook" as const }
              : { upload: textChecked(content), kind: format }),
            options: settings.fileOptions,
            typeOverrides: request.typeOverrides ?? {},
            limits: request.limits,
            signal,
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
