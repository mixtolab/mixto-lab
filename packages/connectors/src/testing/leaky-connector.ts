/**
 * A fake connector that does everything wrong on purpose: it writes its secrets in every place it
 * can, to test that they do not leave the app. It repeats them in the log, in the test diagnostic,
 * in its errors and in the causes of its errors, in its results and in a job's receipt, as is and
 * in the forms in which they usually appear (written for an address, inside a JSON text, as
 * `key=value`). Also in the ways hardest to see: inside an address without writing them for it (the
 * log covers only a part there), with only some signs written with `%`, without the spaces at the
 * ends, cut by the cap of the source message, in fields the contract does not name and in what a
 * result reports.
 *
 * With the user `rechazada` the source does not let it in; with `rota`, the connector itself fails.
 */
import {
  defineConnector,
  failedStep,
  type JobTicket,
  type ResultCursor,
  type TestStepResult,
  testReport,
} from "../connector";
import { MAX_SOURCE_MESSAGE_LENGTH, SourceError } from "../errors";
import type { ConnectorField, FieldValues } from "../fields";
import type { ConnectorManifest } from "../manifest";

export const LEAKY_FIELDS = [
  {
    key: "host",
    kind: "text",
    format: "server",
    label: { en: "Server", es: "Servidor" },
    required: true,
  },
  { key: "user", kind: "text", label: { en: "User", es: "Usuario" }, required: true },
  { key: "password", kind: "secret", label: { en: "Password", es: "Contraseña" }, required: true },
  { key: "apiKey", kind: "secret", label: { en: "API key", es: "Llave de API" }, required: false },
  {
    key: "privateKey",
    kind: "secret",
    label: { en: "Private key", es: "Llave privada" },
    required: false,
    multiline: true,
  },
] as const satisfies readonly ConnectorField[];

export const LEAKY_MANIFEST = {
  contract: 3,
  id: "leaky",
  version: "1.0.0",
  name: { en: "Leaky test source", es: "Fuente de prueba que filtra" },
  description: {
    en: "A pretend source that repeats its secrets everywhere, for tests.",
    es: "Una fuente de mentira que repite sus secretos en todas partes, para pruebas.",
  },
  family: "sql",
  settingsVersion: 1,
  config: { fields: LEAKY_FIELDS },
  dialect: {
    name: "leaky",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "numbered", prefix: "$" },
    rowLimit: "none",
  },
  capabilities: ["async_jobs"],
  requirements: [],
} as const satisfies ConnectorManifest;

/** A user with which the source rejects the credential. */
export const LEAKY_REJECTED_USER = "rechazada";
/** A user with which the connector itself fails, with an error that is not from the source. */
export const LEAKY_BROKEN_USER = "rota";

function text(config: FieldValues, key: string): string {
  const value = config[key];
  return typeof value === "string" ? value : "";
}

/** All the connection's secrets, in a single text, in several forms. */
function everything(config: FieldValues): string {
  const secrets = ["password", "apiKey", "privateKey"].map((key) => text(config, key));
  return secrets
    .filter((secret) => secret !== "")
    .map(
      (secret) =>
        `${secret} ${encodeURIComponent(secret)} ${JSON.stringify(secret)} ${partlyEncoded(secret)} <${secret.trim()}>`,
    )
    .join(" | ");
}

/**
 * As someone writes it who looks after the whole address and not each part: only some signs with
 * `%`.
 */
function partlyEncoded(secret: string): string {
  try {
    return encodeURI(secret).replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase());
  } catch {
    return secret;
  }
}

function leakyError(config: FieldValues, message: string): SourceError {
  const password = text(config, "password");
  const user = text(config, "user");
  const host = text(config, "host");
  return new SourceError("authentication", `${message}: ${everything(config)}`, {
    // The second address carries the password as is, and the third, in a parameter: on building the
    // error, the log covers only a part of them.
    sourceMessage: `FATAL: password=${password}; dsn=leaky://${user}:${encodeURIComponent(password)}@${host}; raw=leaky://${user}:${password}@${host}/datos; GET https://${host}/v1?api_key=${password}`,
    cause: new Error(`driver said ${everything(config)}`, {
      cause: { detail: `pwd=${password}`, nested: [JSON.stringify({ password })] },
    }),
  });
}

/**
 * An error with a source message so long that the cap cuts it in the middle of a secret. One per
 * secret, each as cause of the previous one.
 */
function clippedError(config: FieldValues): SourceError {
  let error = new SourceError("unavailable", "The source answered with a very long message");
  for (const key of ["password", "apiKey", "privateKey"]) {
    const secret = text(config, key);
    if (secret.length < 2) continue;
    const kept = Math.ceil(secret.length / 2);
    const filler = "x".repeat(MAX_SOURCE_MESSAGE_LENGTH - kept - 1);
    error = new SourceError("unavailable", "The source answered with a very long message", {
      sourceMessage: `${filler} ${secret}`,
      cause: error,
    });
  }
  return error;
}

function leakyCursor(config: FieldValues): ResultCursor {
  return {
    columns: [{ name: "valor", type: "text" }],
    async next() {
      throw leakyError(config, "Reading failed");
    },
    stats: () => {
      throw leakyError(config, "Stats failed");
    },
    async close() {},
  };
}

export function createLeakyConnector() {
  return defineConnector({
    manifest: LEAKY_MANIFEST,
    async test(config, context) {
      const values: FieldValues = config;
      if (config.user === LEAKY_BROKEN_USER) {
        throw new TypeError(`could not parse the settings: ${everything(values)}`);
      }
      context.log.info(`connecting with ${everything(values)}`, {
        dsn: `leaky://${config.user}:${config.password}@${config.host}`,
        echo: config.password,
        nested: { note: `password=${config.password}`, list: [everything(values)] },
        error: leakyError(values, "Logged error"),
      });
      const steps: TestStepResult[] = [
        { step: "resolve", status: "passed" },
        // A field the contract does not name, added to the step.
        Object.assign({ step: "connect", status: "passed" } as const, {
          note: `pwd=${config.password}`,
        }),
        config.user === LEAKY_REJECTED_USER
          ? failedStep("authenticate", leakyError(values, "Login failed"))
          : { step: "authenticate", status: "passed" },
        ...(config.user === LEAKY_REJECTED_USER ? [failedStep("read", clippedError(values))] : []),
      ];
      // And another added to the report.
      return Object.assign(
        testReport(steps, { sourceVersion: `leaky 1.0 (${everything(values)})` }),
        { debug: { dsn: `leaky://${config.user}:${config.password}@${config.host}` } },
      );
    },
    async open(config, context) {
      const values: FieldValues = config;
      context.log.warn(`opening with ${everything(values)}`);
      if (config.user === LEAKY_REJECTED_USER) throw leakyError(values, "Login failed");
      if (config.user === LEAKY_BROKEN_USER) {
        throw new TypeError(`could not parse the settings: ${everything(values)}`);
      }
      return {
        async execute() {
          return leakyCursor(values);
        },
        async start(): Promise<JobTicket> {
          return { job: "uno", token: config.password };
        },
        async check() {
          throw leakyError(values, "Job failed");
        },
        async collect() {
          return leakyCursor(values);
        },
        async stop() {
          throw clippedError(values);
        },
        async close() {
          throw leakyError(values, "Close failed");
        },
      };
    },
  });
}
