/**
 * The MongoDB connector: it declares its manifest, tests the connection step by step and opens
 * sessions that read a collection as a table. Everything else (the form, what is stored encrypted, the
 * load into the store) comes from the manifest or the app.
 *
 * It only knows how to read: it asks the server for `find` with a condition, and nothing a person
 * writes arrives as a command (ADR 0278).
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

/** The permissions of the credential, or `null` if the server does not say them. */
async function privileges(client: MongoClient, signal: AbortSignal): Promise<Privilege[] | null> {
  try {
    const status = client.db("admin").command({ connectionStatus: 1, showPrivileges: true });
    return privilegesOf(await untilAborted(status, signal));
  } catch (error) {
    if (signal.aborted) throw error;
    // A compatible service may not have the command: not knowing it does not prevent reading.
    if (serverCodeOf(error) !== undefined) return null;
    throw toSourceError(error);
  }
}

/** Checks that the credential can read something of the database. */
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
    // Without a credential, a server that asks for one answers that it is not permitted.
    if (settings.credential === null && serverCodeOf(error) === 13) {
      throw new SourceError("authentication", "The server asks for a credential", {
        sourceMessage: error instanceof Error ? error.message : "the server asks for a credential",
      });
    }
    throw toSourceError(error);
  }
  if (!Array.isArray(found) || found.length === 0) {
    // MongoDB does not tell an empty database from a misspelled one.
    throw new SourceError("configuration", "The database does not exist or has no collections", {
      sourceMessage: `no collections in "${settings.database}": check that the name is written as in the server, capital letters included`,
    });
  }
}

/**
 * Whether the credential can write. A server may have access control turned off, and then anyone writes
 * whatever the permissions say: it shows because it answers something the credential is not allowed to
 * ask.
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
    // First version of what is stored: there is nothing to convert yet.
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
          // It also cuts the read still choosing its columns, and releases what was left open.
          closing.abort(closed());
          await Promise.all([...cursors].map((cursor) => cursor.close().catch(() => undefined)));
          await Promise.all(kills);
          await dispose(client);
        },
      };
    },
  });
}
