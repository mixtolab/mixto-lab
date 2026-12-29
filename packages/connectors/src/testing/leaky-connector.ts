/**
 * Un conector de mentira que hace todo mal a propósito: escribe sus secretos en cada lugar donde
 * puede, para probar que no salen de la app. Los repite en el registro, en el diagnóstico de la
 * prueba, en sus errores y en las causas de sus errores, en sus resultados y en el comprobante de
 * un trabajo, tal cual y en las formas en que suelen aparecer (escritos para una dirección, dentro
 * de un texto JSON, como `clave=valor`). También de las maneras que cuesta más ver: dentro de una
 * dirección sin escribirlos para ella (el registro tapa ahí solo una parte), con solo algunos
 * signos escritos con `%`, sin los espacios de los extremos, cortados por el tope del mensaje de
 * la fuente, en campos que el contrato no nombra y en lo que informa un resultado.
 *
 * Con el usuario `rechazada` la fuente no lo deja entrar; con `rota`, el conector mismo falla.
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

/** Un usuario con el que la fuente rechaza la credencial. */
export const LEAKY_REJECTED_USER = "rechazada";
/** Un usuario con el que el conector mismo falla, con un error que no es de la fuente. */
export const LEAKY_BROKEN_USER = "rota";

function text(config: FieldValues, key: string): string {
  const value = config[key];
  return typeof value === "string" ? value : "";
}

/** Todos los secretos de la conexión, en un solo texto, en varias formas. */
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

/** Como lo escribe quien cuida la dirección entera y no cada parte: solo algunos signos con `%`. */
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
    // La segunda dirección lleva la clave tal cual, y la tercera, en un parámetro: al armar el
    // error, el registro tapa de ellas solo una parte.
    sourceMessage: `FATAL: password=${password}; dsn=leaky://${user}:${encodeURIComponent(password)}@${host}; raw=leaky://${user}:${password}@${host}/datos; GET https://${host}/v1?api_key=${password}`,
    cause: new Error(`driver said ${everything(config)}`, {
      cause: { detail: `pwd=${password}`, nested: [JSON.stringify({ password })] },
    }),
  });
}

/**
 * Un error con un mensaje de la fuente tan largo que el tope lo corta en medio de un secreto. Uno
 * por secreto, cada uno como causa del anterior.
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
        // Un campo que el contrato no nombra, sumado al paso.
        Object.assign({ step: "connect", status: "passed" } as const, {
          note: `pwd=${config.password}`,
        }),
        config.user === LEAKY_REJECTED_USER
          ? failedStep("authenticate", leakyError(values, "Login failed"))
          : { step: "authenticate", status: "passed" },
        ...(config.user === LEAKY_REJECTED_USER ? [failedStep("read", clippedError(values))] : []),
      ];
      // Y otro sumado al informe.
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
