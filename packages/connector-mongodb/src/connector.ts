/**
 * El conector de MongoDB: declara su manifiesto, prueba la conexión por pasos y abre sesiones que leen
 * una colección como tabla. Todo lo demás (el formulario, qué se guarda cifrado, la carga al almacén)
 * sale del manifiesto o de la app.
 *
 * Solo sabe leer: al servidor le pide `find` con una condición, y nada de lo que escribe una persona
 * llega como orden (ADR 0278).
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
import type { MongoClient } from "mongodb";
import { dispose, type Link, openLink, ReachError, untilAborted } from "./connection";
import { serverCodeOf, toSourceError } from "./errors";
import { MONGODB_MANIFEST } from "./manifest";
import { canRead, type Privilege, privilegesOf, writeAccessOf } from "./privileges";
import { readCollection } from "./reader";
import { collectionSettingsOf, type MongodbSettings, settingsOf } from "./settings";

const REACH_STEPS = ["resolve", "connect", "authenticate"] as const;

/** Los permisos de la credencial, o `null` si el servidor no los dice. */
async function privileges(client: MongoClient, signal: AbortSignal): Promise<Privilege[] | null> {
  try {
    const status = client.db("admin").command({ connectionStatus: 1, showPrivileges: true });
    return privilegesOf(await untilAborted(status, signal));
  } catch (error) {
    if (signal.aborted) throw error;
    // Un servicio compatible puede no tener la orden: no saberlo no impide leer.
    if (serverCodeOf(error) !== undefined) return null;
    throw toSourceError(error);
  }
}

/** Comprueba que la credencial puede leer algo de la base. */
async function checkRead(
  client: MongoClient,
  settings: MongodbSettings,
  granted: readonly Privilege[] | null,
  signal: AbortSignal,
): Promise<void> {
  if (settings.credential !== null && granted !== null && !canRead(granted, settings.database)) {
    throw new SourceError("permission", "The credential cannot read any collection", {
      sourceMessage: `no collection of "${settings.database}" can be read with this credential`,
    });
  }
  let found: unknown;
  try {
    const answer = await untilAborted(
      client
        .db(settings.database)
        .command({ listCollections: 1, nameOnly: true, authorizedCollections: true }),
      signal,
    );
    found = answer.cursor?.firstBatch;
  } catch (error) {
    if (signal.aborted) throw error;
    // Sin credencial, un servidor que pide una contesta que no está permitido.
    if (settings.credential === null && serverCodeOf(error) === 13) {
      throw new SourceError("authentication", "The server asks for a credential", {
        sourceMessage: error instanceof Error ? error.message : "the server asks for a credential",
      });
    }
    throw toSourceError(error);
  }
  if (!Array.isArray(found) || found.length === 0) {
    // MongoDB no distingue una base vacía de una mal escrita.
    throw new SourceError("configuration", "The database does not exist or has no collections", {
      sourceMessage: `no collections in "${settings.database}": check that the name is written as in the server, capital letters included`,
    });
  }
}

/**
 * Si la credencial puede escribir. Un servidor puede tener el control de acceso apagado, y entonces
 * cualquiera escribe digan lo que digan los permisos: se nota porque contesta algo que la credencial no
 * tiene permitido preguntar.
 */
async function writeAccess(
  client: MongoClient,
  granted: readonly Privilege[] | null,
  signal: AbortSignal,
): Promise<WriteAccess> {
  if (granted === null) return "unknown";
  const access = writeAccessOf(granted);
  if (access === "detected") return access;
  const allowed = new Set(granted.flatMap((privilege) => [...privilege.actions]));
  if (allowed.has("getCmdLineOpts")) return access;
  try {
    await untilAborted(client.db("admin").command({ getCmdLineOpts: 1 }), signal);
    return "detected";
  } catch (error) {
    if (signal.aborted) throw error;
    return serverCodeOf(error) === 13 ? access : "unknown";
  }
}

async function versionOf(client: MongoClient, signal: AbortSignal): Promise<string | undefined> {
  try {
    const info = await untilAborted(client.db("admin").command({ buildInfo: 1 }), signal);
    return typeof info.version === "string" ? `MongoDB ${info.version}` : undefined;
  } catch (error) {
    if (signal.aborted) throw error;
    return undefined;
  }
}

async function testMongodb(
  settings: MongodbSettings,
  context: ConnectorContext,
): Promise<TestReport> {
  const steps: TestStepResult[] = [];
  const { signal } = context;
  let link: Link;
  try {
    link = await openLink(settings, context);
  } catch (error) {
    if (!(error instanceof ReachError)) throw error;
    for (const step of REACH_STEPS) {
      if (step === error.step) break;
      steps.push({ step, status: "passed" });
    }
    steps.push(failedStep(error.step, error.error));
    return testReport(steps);
  }
  steps.push({ step: "resolve", status: "passed" }, { step: "connect", status: "passed" });
  if (settings.credential !== null) steps.push({ step: "authenticate", status: "passed" });

  const { client } = link;
  try {
    const sourceVersion = await versionOf(client, signal);
    const extra = sourceVersion === undefined ? {} : { sourceVersion };
    let granted: Privilege[] | null;
    try {
      granted = await privileges(client, signal);
      await checkRead(client, settings, granted, signal);
      steps.push({ step: "read", status: "passed" });
    } catch (error) {
      if (signal.aborted) throw error;
      const failure = toSourceError(error);
      steps.push(
        failedStep(failure.errorClass === "authentication" ? "authenticate" : "read", failure),
      );
      return testReport(steps, extra);
    }
    const access = await writeAccess(client, granted, signal);
    steps.push({ step: "write_check", status: "passed" });
    return testReport(steps, { writeAccess: access, ...extra });
  } finally {
    void dispose(client);
  }
}

export function createMongodbConnector() {
  return defineConnector({
    manifest: MONGODB_MANIFEST,
    // Primera versión de lo guardado: todavía no hay nada que convertir.
    upgrades: {},

    async test(config, context): Promise<TestReport> {
      let settings: MongodbSettings;
      try {
        settings = settingsOf(config);
      } catch (error) {
        return testReport([failedStep("resolve", error)]);
      }
      return testMongodb(settings, context);
    },

    async open(config, context) {
      const settings = settingsOf(config);
      const { client } = await openLink(settings, context).catch((error: unknown) => {
        throw error instanceof ReachError ? error.error : error;
      });
      const closing = new AbortController();
      const cursors = new Set<ResultCursor>();
      const kills = new Set<Promise<void>>();
      const closed = () => new AppError("internal", "The session is closed");
      try {
        const granted = await privileges(client, context.signal);
        await checkRead(client, settings, granted, context.signal);
      } catch (error) {
        void dispose(client);
        throw error;
      }

      return {
        async read(request, call) {
          if (closing.signal.aborted) throw closed();
          call.signal.throwIfAborted();
          if (request.upload !== undefined) {
            throw new SourceError("configuration", "This connector does not read uploaded content");
          }
          if (request.resource !== undefined && request.resource.length > 0) {
            throw new SourceError(
              "configuration",
              "This connector has no catalog: say which collection to read with the options",
            );
          }
          let opened: ResultCursor | undefined;
          opened = await readCollection({
            client,
            database: settings.database,
            readFrom: settings.readFrom,
            settings: collectionSettingsOf(request.options),
            typeOverrides: request.typeOverrides,
            limits: request.limits,
            signal: AbortSignal.any([call.signal, closing.signal]),
            onClose: () => {
              if (opened) cursors.delete(opened);
            },
            onKill: (kill) => {
              kills.add(kill);
              void kill.then(() => kills.delete(kill));
            },
          });
          cursors.add(opened);
          return opened;
        },

        async close() {
          if (closing.signal.aborted) return;
          // Corta también la lectura que todavía elige sus columnas, y suelta lo que quedó abierto.
          closing.abort(closed());
          await Promise.all([...cursors].map((cursor) => cursor.close().catch(() => undefined)));
          await Promise.all(kills);
          await dispose(client);
        },
      };
    },
  });
}
