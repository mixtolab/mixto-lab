/**
 * El adaptador de almacén de objetos: un contenedor (bucket) y una carpeta (prefijo) de un almacén
 * que habla la interfaz S3, que entienden varios almacenes además del que le dio el nombre. No hay
 * dirección por defecto: la persona escribe la de su almacén.
 *
 * Cómo se identifica: con una llave de acceso y su secreto, guardados como secretos de la conexión.
 * Cada petición va firmada (`sigv4.ts`); el secreto no viaja.
 *
 * Solo lee lo que la persona eligió: el contenedor y la carpeta los fija la conexión, y el archivo
 * que nombra un recurso se revisa (`paths.ts`) y se busca siempre dentro de esa carpeta. Nunca pide
 * otra cosa que `GET`: ni lista, ni escribe. El permiso que necesita la llave es solo
 * `s3:GetObject` sobre `contenedor/carpeta/*` (la política va escrita en el ADR 0108). Con permiso
 * de listar esa carpeta, además, un archivo que no existe se informa como tal; sin él, el almacén
 * responde "acceso denegado" también para un archivo que no existe, y el error lo dice.
 *
 * Si la llave puede escribir no se puede saber sin intentar escribir: la interfaz no tiene una
 * pregunta de solo lectura para eso. La prueba de conexión dice `unknown`.
 *
 * Una redirección no se sigue (la firma es de un servidor), y ningún error repite una respuesta del
 * almacén: de ella se mira solo su código de error, contra una lista fija.
 */
import {
  type ConnectorField,
  type ConnectorNetwork,
  type FieldValues,
  SourceError,
  type WriteAccess,
} from "@mixto/connectors";
import {
  assertNotEncoded,
  bodyChunks,
  declaredLength,
  discardBody,
  errorForStatus,
  REDIRECT_STATUSES,
  readBody,
  redirectNotFollowed,
  request,
} from "@mixto/source-kit/http";
import { baseName, encodePart, MAX_NAME_BYTES, nameParts } from "../paths";
import type { Download, FileProvider, FileTarget, ProviderSession } from "../provider";
import { addressOf, plainHttpAllowed, targetOfUrl, textOf } from "./address";
import { EMPTY_PAYLOAD_HASH, type SigningKey, signRequest } from "./sigv4";

export const S3_ID = "s3";

export const ADDRESSING = ["path", "virtual"] as const;
export type Addressing = (typeof ADDRESSING)[number];

const USER_AGENT = "mixto-connector-remote-file/1.0";
/** El servicio con que se firma. */
const SERVICE = "s3";
/** Lo más que se lee de la respuesta de un error, que solo se mira para clasificarlo. */
const ERROR_BODY_BYTES = 64 * 1024;
/**
 * El nombre que se pide para identificarse cuando no hay archivo de prueba. Da lo mismo si existe:
 * se lee a lo más su primer byte, y cualquier respuesta que no sea un rechazo de la llave dice que
 * la llave sirve.
 */
export const PROBE_NAME = ".mixto-connection-check";

const ONLY_HERE = { field: "provider", equals: S3_ID } as const;

export const S3_FIELDS = [
  {
    key: "endpoint",
    kind: "text",
    format: "web_address",
    label: { en: "Address of the store", es: "Dirección del almacén" },
    help: {
      en: "The address of the object store's service, without the bucket.",
      es: "La dirección del servicio del almacén de objetos, sin el contenedor.",
    },
    required: true,
    example: "https://almacen.ejemplo.test",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "region",
    kind: "text",
    label: { en: "Region", es: "Región" },
    help: {
      en: "The region of the bucket, as the store names it. Stores without regions usually accept us-east-1.",
      es: "La región del contenedor, como la nombra el almacén. Los almacenes sin regiones suelen aceptar us-east-1.",
    },
    required: true,
    maxLength: 64,
    example: "us-east-1",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "bucket",
    kind: "text",
    label: { en: "Bucket", es: "Contenedor (bucket)" },
    required: true,
    maxLength: 63,
    example: "datos-ventas",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "prefix",
    kind: "text",
    label: { en: "Folder in the bucket", es: "Carpeta dentro del contenedor" },
    help: {
      en: "Only files inside this folder are read. Leave it empty to read the whole bucket.",
      es: "Solo se leen archivos dentro de esta carpeta. Déjala vacía para leer todo el contenedor.",
    },
    required: false,
    maxLength: 512,
    example: "informes/2031",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "addressing",
    kind: "select",
    label: {
      en: "How the bucket goes in the address",
      es: "Cómo va el contenedor en la dirección",
    },
    help: {
      en: "In the path (address/bucket/file) works with most stores. As a name (bucket.address/file) is what some stores ask for.",
      es: "En la ruta (dirección/contenedor/archivo) sirve con la mayoría de los almacenes. Como nombre (contenedor.dirección/archivo) es lo que piden algunos.",
    },
    required: false,
    default: "path",
    advanced: true,
    options: [
      { value: "path", label: { en: "In the path", es: "En la ruta" } },
      { value: "virtual", label: { en: "As a name", es: "Como nombre" } },
    ],
    visibleWhen: ONLY_HERE,
  },
  {
    key: "accessKeyId",
    kind: "secret",
    label: { en: "Access key", es: "Llave de acceso" },
    help: {
      en: "A key that can only read the files of the folder (s3:GetObject on bucket/folder/*). Never one that can write.",
      es: "Una llave que solo pueda leer los archivos de la carpeta (s3:GetObject sobre contenedor/carpeta/*). Nunca una que pueda escribir.",
    },
    required: true,
    maxLength: 128,
    visibleWhen: ONLY_HERE,
  },
  {
    key: "secretAccessKey",
    kind: "secret",
    label: { en: "Secret of the access key", es: "Secreto de la llave de acceso" },
    required: true,
    maxLength: 256,
    visibleWhen: ONLY_HERE,
  },
] as const satisfies readonly ConnectorField[];

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IP_LIKE = /^\d+\.\d+\.\d+\.\d+$/;
const REGION = /^[A-Za-z0-9_-]{1,64}$/;
// La llave va dentro de la cabecera de la firma, entre `Credential=` y `/`: sin `/`, `,` ni espacios.
const ACCESS_KEY = /^[A-Za-z0-9._@+=-]{3,128}$/;

/** Los códigos de error del almacén que se reconocen. Cualquier otro se clasifica por su estado. */
const AUTHENTICATION_CODES = new Set([
  "InvalidAccessKeyId",
  "SignatureDoesNotMatch",
  "InvalidToken",
  "ExpiredToken",
]);

/**
 * El código de error de una respuesta del almacén, si lo trae. Es lo único que se mira de ella: el
 * resto (el mensaje, la clave pedida) no sale en ningún error.
 */
async function errorCodeOf(response: Response, signal: AbortSignal): Promise<string | null> {
  try {
    const { text } = await readBody(response, ERROR_BODY_BYTES, signal);
    const found = /<Code>([A-Za-z]{1,64})<\/Code>/.exec(text);
    return found?.[1] ?? null;
  } catch {
    if (signal.aborted) throw signal.reason;
    return null;
  }
}

/** El error de una respuesta que no es de éxito, por su código de error y su estado. */
function errorFor(status: number, headers: Headers, code: string | null): SourceError {
  const sourceMessage = `HTTP ${status}${code === null ? "" : ` ${code}`} on a file of the store`;
  if (code !== null && AUTHENTICATION_CODES.has(code)) {
    return new SourceError("authentication", "The store rejected the access key", {
      sourceMessage,
    });
  }
  switch (code) {
    case "NoSuchKey":
      return new SourceError("configuration", "The file does not exist in the folder", {
        sourceMessage,
      });
    case "NoSuchBucket":
      return new SourceError("configuration", "The bucket does not exist", { sourceMessage });
    case "AccessDenied":
      return new SourceError("permission", "The access key is not allowed to read this file", {
        sourceMessage: `${sourceMessage}: without permission to list the folder, a file that does not exist is answered the same way`,
      });
    case "RequestTimeTooSkewed":
      return new SourceError("configuration", "The clocks of this server and the store differ", {
        sourceMessage,
      });
    case "AuthorizationHeaderMalformed":
    case "IllegalLocationConstraintException":
      return new SourceError("configuration", "The region does not match the bucket", {
        sourceMessage,
      });
    default:
      return errorForStatus(status, headers, "a file of the store");
  }
}

/**
 * Lo que es de este adaptador en cada `FileTarget` que armó: la clave del archivo. Va aparte para
 * que el objeto que se devuelve lleve solo el nombre.
 */
const KEYS = new WeakMap<FileTarget, string>();

function keyOf(target: FileTarget): string {
  const key = KEYS.get(target);
  if (key === undefined) throw invalid("The file was not prepared by this connection");
  return key;
}

interface S3Settings {
  readonly endpoint: URL;
  readonly region: string;
  readonly bucket: string;
  /** La carpeta, vacía o terminada en `/`. */
  readonly prefix: string;
  readonly addressing: Addressing;
  readonly key: SigningKey;
  readonly testFile: string | undefined;
}

function settingsOf(config: FieldValues): S3Settings {
  const allowPlainHttp = plainHttpAllowed(config);
  const endpointText = textOf(config, "endpoint");
  if (endpointText === undefined) throw invalid("Write the address of the store");
  const endpoint = addressOf(endpointText, "address of the store", allowPlainHttp);
  if (endpoint.pathname !== "/" || endpoint.search !== "") {
    throw invalid("The address of the store cannot carry a path or parameters");
  }
  const region = textOf(config, "region") ?? "";
  if (!REGION.test(region)) throw invalid("The region is not valid");
  const bucket = textOf(config, "bucket") ?? "";
  if (!BUCKET.test(bucket) || bucket.includes("..") || IP_LIKE.test(bucket)) {
    throw invalid("The bucket name is not valid");
  }
  const rawPrefix = (textOf(config, "prefix") ?? "").replace(/^\/+|\/+$/g, "");
  const prefix = rawPrefix === "" ? "" : `${nameParts(rawPrefix, "folder").join("/")}/`;
  const addressing: Addressing = config.addressing === "virtual" ? "virtual" : "path";
  const accessKeyId = textOf(config, "accessKeyId");
  const secretAccessKey = config.secretAccessKey;
  if (accessKeyId === undefined || !ACCESS_KEY.test(accessKeyId)) {
    throw invalid("The access key is not valid");
  }
  if (typeof secretAccessKey !== "string" || secretAccessKey === "") {
    throw invalid("Write the secret of the access key");
  }
  return {
    endpoint,
    region,
    bucket,
    prefix,
    addressing,
    key: { accessKeyId, secretAccessKey },
    testFile: textOf(config, "testFile"),
  };
}

class S3Session implements ProviderSession {
  readonly targets;
  private readonly base: URL;

  constructor(
    private readonly settings: S3Settings,
    private readonly network: ConnectorNetwork,
    private readonly now: () => Date,
  ) {
    const { endpoint, bucket, addressing } = settings;
    this.base =
      addressing === "virtual"
        ? new URL(`${endpoint.protocol}//${bucket}.${endpoint.host}/`)
        : new URL(`${endpoint.origin}/${encodePart(bucket)}/`);
    this.targets = [targetOfUrl(this.base)];
  }

  targetOf(file: string): FileTarget {
    const parts = nameParts(file, "name of the file");
    const key = `${this.settings.prefix}${parts.join("/")}`;
    if (Buffer.byteLength(key, "utf8") > MAX_NAME_BYTES) {
      throw invalid("The name of the file is longer than allowed");
    }
    const target: FileTarget = Object.freeze({ name: baseName(parts) });
    KEYS.set(target, key);
    return target;
  }

  /** Pide un archivo por su clave, firmado. `range` pide solo una parte. */
  private async get(key: string, range: string | null, signal: AbortSignal): Promise<Response> {
    const path = `${this.base.pathname}${key.split("/").map(encodePart).join("/")}`;
    const url = new URL(path, this.base);
    const headers: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": EMPTY_PAYLOAD_HASH,
      ...(range === null ? {} : { range }),
    };
    const signed = signRequest(
      {
        method: "GET",
        canonicalUri: path,
        query: [],
        headers,
        payloadHash: EMPTY_PAYLOAD_HASH,
        region: this.settings.region,
        service: SERVICE,
        time: this.now(),
      },
      this.settings.key,
    );
    // `host` lo pone la puerta a la red con el mismo valor (`url.host`); no se manda aparte.
    const { host: _host, ...sent } = headers;
    const response = await request(
      this.network,
      url,
      { method: "GET", headers: { ...sent, ...signed.headers }, userAgent: USER_AGENT },
      signal,
    );
    if (REDIRECT_STATUSES.has(response.status)) {
      await discardBody(response);
      throw redirectNotFollowed(response.status);
    }
    return response;
  }

  /** Lee el primer byte de un archivo. `true` si se pudo; lanza el error del almacén si no. */
  private async firstByte(key: string, signal: AbortSignal): Promise<Response> {
    return this.get(key, "bytes=0-0", signal);
  }

  async authenticate(signal: AbortSignal): Promise<boolean> {
    const response = await this.firstByte(`${this.settings.prefix}${PROBE_NAME}`, signal);
    if (response.ok || response.status === 416) {
      await discardBody(response);
      return true;
    }
    const code = await errorCodeOf(response, signal);
    // Que no exista, o que la llave no pueda leerlo, dice que la llave sirve: el almacén la aceptó.
    if (code === "NoSuchKey" || code === "AccessDenied") return true;
    throw errorFor(response.status, response.headers, code);
  }

  async checkRead(signal: AbortSignal): Promise<boolean> {
    const { testFile } = this.settings;
    if (testFile === undefined) return false;
    const response = await this.firstByte(keyOf(this.targetOf(testFile)), signal);
    // 416: un archivo vacío no tiene primer byte, pero se leyó.
    if (response.ok || response.status === 416) {
      await discardBody(response);
      return true;
    }
    throw errorFor(response.status, response.headers, await errorCodeOf(response, signal));
  }

  async checkWrite(): Promise<WriteAccess> {
    return "unknown";
  }

  async download(
    target: FileTarget,
    options: { readonly maxBytes: number | undefined; readonly signal: AbortSignal },
  ): Promise<Download> {
    const response = await this.get(keyOf(target), null, options.signal);
    if (response.status !== 200) {
      throw errorFor(
        response.status,
        response.headers,
        await errorCodeOf(response, options.signal),
      );
    }
    try {
      assertNotEncoded(response);
    } catch (error) {
      await discardBody(response);
      throw error;
    }
    return {
      size: declaredLength(response),
      body: bodyChunks(response, options.maxBytes, options.signal),
    };
  }
}

/** El adaptador. `now` es el reloj de la firma: las pruebas ponen el suyo. */
export function s3Provider(now: () => Date = () => new Date()): FileProvider {
  return {
    id: S3_ID,
    open(config: FieldValues, network: ConnectorNetwork): ProviderSession {
      return new S3Session(settingsOf(config), network, now);
    },
  };
}
