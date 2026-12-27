/**
 * Archivos en un almacenamiento con protocolo S3. Habla el protocolo directamente con `fetch`,
 * sin el cliente de ningún proveedor: la instalación dice la dirección del servicio, la región
 * y el contenedor, y el producto no supone ninguno.
 */
import { AppError } from "@mixto/core";
import {
  authorizationHeader,
  canonicalQuery,
  encodeRfc3986,
  type RequestToSign,
  sha256Hex,
  toAmzDate,
} from "./signature";
import { assertFileKey, assertFolder, type FileInfo, type FileStore, isFileKey } from "./types";

export interface S3FileStoreOptions {
  /** Dirección del servicio, sin ruta: `https://files.example.test`. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `path` (por defecto) pone el contenedor en la ruta; `virtual`, en el nombre del servidor. */
  urlStyle?: "path" | "virtual";
  /** Tope de espera de cada petición, en milisegundos. Por defecto 30 segundos. */
  timeoutMs?: number;
  /** Reloj para la firma. Las pruebas pasan uno propio. */
  now?: () => Date;
  /** Cliente HTTP. Las pruebas pasan uno propio para mirar las peticiones. */
  fetch?: typeof fetch;
}

interface S3Response {
  status: number;
  body: Uint8Array;
}

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

function decodeXml(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos);/g, (e) => XML_ENTITIES[e] ?? e);
}

function tag(xml: string, name: string): string | undefined {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return match?.[1] === undefined ? undefined : decodeXml(match[1]);
}

/** Lee una página de la lista del protocolo (ListObjectsV2). */
export function parseListPage(xml: string): {
  items: FileInfo[];
  nextToken: string | undefined;
} {
  const items: FileInfo[] = [];
  for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const block = match[1] ?? "";
    const key = tag(block, "Key");
    const size = Number(tag(block, "Size"));
    // Un objeto que otra herramienta dejó con un nombre fuera de las reglas no es de la app.
    if (key !== undefined && isFileKey(key) && Number.isFinite(size)) items.push({ key, size });
  }
  const truncated = tag(xml, "IsTruncated") === "true";
  return { items, nextToken: truncated ? tag(xml, "NextContinuationToken") : undefined };
}

/**
 * El servidor al que conecta el almacén, con su puerto si la dirección lo trae (`host` de una
 * URL): el de la dirección en estilo `path`, y `<contenedor>.<servidor>` en estilo `virtual`. Lo
 * usa también la regla de los conectores, que no los deja llegar al almacén de la instalación
 * (ADR 0121): así los dos miran el mismo servidor.
 */
export function s3RequestHost(
  options: Pick<S3FileStoreOptions, "endpoint" | "bucket" | "urlStyle">,
): string {
  const endpoint = new URL(options.endpoint);
  return (options.urlStyle ?? "path") === "virtual"
    ? `${options.bucket}.${endpoint.host}`
    : endpoint.host;
}

export function createS3FileStore(options: S3FileStoreOptions): FileStore {
  const endpoint = new URL(options.endpoint);
  const style = options.urlStyle ?? "path";
  const timeoutMs = options.timeoutMs ?? 30_000;
  const now = options.now ?? (() => new Date());
  const doFetch = options.fetch ?? fetch;
  const credentials = {
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    region: options.region,
    service: "s3",
  };
  const bucketPath = `/${encodeRfc3986(options.bucket)}`;
  const host = s3RequestHost(options);

  const objectPath = (key: string) => {
    const path = key.split("/").map(encodeRfc3986).join("/");
    return style === "virtual" ? `/${path}` : `${bucketPath}/${path}`;
  };
  const listPath = style === "virtual" ? "/" : bucketPath;

  async function send(
    method: string,
    path: string,
    query: Record<string, string> = {},
    body?: Uint8Array,
  ): Promise<S3Response> {
    const payloadHash = sha256Hex(body ?? new Uint8Array());
    const amzDate = toAmzDate(now());
    const signed: RequestToSign = {
      method,
      path,
      query,
      headers: { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate },
      payloadHash,
      amzDate,
    };
    // La consulta viaja codificada igual que se firmó.
    const search = canonicalQuery(query);
    const url = `${endpoint.protocol}//${host}${path}${search ? `?${search}` : ""}`;
    const init: RequestInit = {
      method,
      headers: {
        authorization: authorizationHeader(signed, credentials),
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
      },
      signal: AbortSignal.timeout(timeoutMs),
      // Sin seguir redirecciones: una a `http://` llevaría el contenido sin cifrar. La
      // respuesta 3xx llega tal cual y es una falla del almacén.
      redirect: "manual",
    };
    if (body !== undefined) {
      // `fetch` pide bytes sobre un ArrayBuffer común; solo se copian si vienen de otro tipo.
      init.body =
        body.buffer instanceof ArrayBuffer
          ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
          : new Uint8Array(body);
    }
    const response = await doFetch(url, init);
    return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
  }

  const storageCode = (response: S3Response) =>
    tag(new TextDecoder().decode(response.body), "Code") ?? "unknown";

  function fail(action: string, response: S3Response): AppError {
    const code = storageCode(response);
    return new AppError("internal", `File storage ${action} failed: ${response.status} ${code}`, {
      details: { status: response.status, storageCode: code },
    });
  }

  /**
   * Un 404 dice que el archivo no existe, salvo que lo que falte sea el contenedor: eso es
   * una instalación mal configurada y tiene que verse como error, no como "no hay archivo".
   */
  const isMissingFile = (response: S3Response) =>
    response.status === 404 && storageCode(response) !== "NoSuchBucket";

  return {
    async put(key, body) {
      assertFileKey(key);
      const response = await send("PUT", objectPath(key), {}, body);
      if (response.status !== 200) throw fail("put", response);
    },

    async get(key) {
      assertFileKey(key);
      const response = await send("GET", objectPath(key));
      if (isMissingFile(response)) return undefined;
      if (response.status !== 200) throw fail("get", response);
      return response.body;
    },

    async delete(key) {
      assertFileKey(key);
      const response = await send("DELETE", objectPath(key));
      if (response.status !== 204 && response.status !== 200 && !isMissingFile(response)) {
        throw fail("delete", response);
      }
    },

    async list(folder) {
      const prefix = assertFolder(folder);
      const out: FileInfo[] = [];
      let token: string | undefined;
      do {
        const query: Record<string, string> = { "list-type": "2", prefix };
        if (token !== undefined) query["continuation-token"] = token;
        const response = await send("GET", listPath, query);
        if (response.status !== 200) throw fail("list", response);
        const page = parseListPage(new TextDecoder().decode(response.body));
        out.push(...page.items);
        token = page.nextToken;
      } while (token !== undefined);
      return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },
  };
}
