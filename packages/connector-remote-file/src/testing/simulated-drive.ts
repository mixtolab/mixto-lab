/**
 * Un proveedor de carpetas en la nube de mentira, escrito de cero según la interfaz pública de la
 * API de archivos de Google Drive (v3) en lo que el adaptador usa, con datos inventados: un servidor
 * HTTP en un puerto que pide el sistema (nunca uno fijo).
 *
 * - `POST /oauth2/token`: cambia un pedido firmado (JWT, RS256) de una cuenta de servicio por una
 *   ficha de acceso. Revisa la firma con la llave pública de la cuenta, quién lo emite (`iss`), a
 *   quién va (`aud`: esta misma dirección), su vigencia y qué permiso pide (`scope`). Un pedido malo
 *   responde 400 `invalid_grant`.
 * - `GET /drive/v3/files/{id}`: los datos de un archivo o carpeta (`id`, `name`, `mimeType`, `size`,
 *   `parents`, `trashed`, `capabilities.canEdit`), los que pida `fields`.
 * - `GET /drive/v3/files/{id}?alt=media`: el contenido. Entiende `Range: bytes=a-b`. Un documento
 *   propio del proveedor (tipo `application/vnd.google-apps.*`) no se baja: 403
 *   `fileNotDownloadable`.
 * - `GET /drive/v3/files?q=…`: los archivos que la cuenta ve, filtrados por `q` (sin `q`, todos),
 *   en páginas (`pageSize`, `pageToken`, `nextPageToken`). Entiende las cláusulas que se usan, unidas
 *   con `and`: `'{id}' in parents`, `name = '…'` (con `\'` y `\\`), `trashed = false` y
 *   `mimeType != '…'`. Otra cláusula responde 400 `invalid`. Como la de verdad, puede entregar
 *   páginas cortas o vacías antes del final, y decir que la búsqueda no fue completa (`listing`).
 *
 * Una cuenta ve un archivo si se le compartió ese archivo o una carpeta que lo contiene, y puede
 * editarlo si se le compartió como editora. Lo que no ve responde 404 `notFound`, como la interfaz
 * de verdad, que no dice si existe.
 *
 * Los permisos de la ficha se revisan como en la de verdad: leer datos pide uno de los de archivos
 * (`drive`, `drive.readonly`, `drive.metadata.readonly`); bajar el contenido, `drive` o
 * `drive.readonly`. Una ficha sin el permiso recibe 403 `insufficientPermissions`.
 *
 * Cualquier método que no sea `GET` en la API responde 403 `insufficientPermissions` y se cuenta
 * como una escritura: el conector nunca debería provocar ninguna.
 */
import { createVerify, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export const DRIVE_FOLDER_TYPE = "application/vnd.google-apps.folder";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
export const DRIVE_READ_ONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_METADATA_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";

const METADATA_SCOPES = new Set([DRIVE_SCOPE, DRIVE_READ_ONLY_SCOPE, DRIVE_METADATA_SCOPE]);
const CONTENT_SCOPES = new Set([DRIVE_SCOPE, DRIVE_READ_ONLY_SCOPE]);
const KNOWN_SCOPES = new Set([...METADATA_SCOPES]);

export interface SimDriveAccount {
  readonly email: string;
  /** El archivo JSON de la cuenta de servicio, con su llave privada inventada. */
  readonly credentials: string;
}

export interface SimDriveFile {
  readonly id: string;
  name: string;
  readonly mimeType: string;
  readonly parents: readonly string[];
  bytes: Uint8Array;
  trashed: boolean;
  /** Las cuentas con que se compartió, como lectoras o como editoras. */
  readonly readers: Set<string>;
  readonly editors: Set<string>;
  /** Entregar el contenido en trozos de este tamaño, esperando `delayMs` entre uno y otro. */
  chunkBytes?: number;
  delayMs?: number;
}

export interface LoggedDriveRequest {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly status: number;
  /** Los permisos de la ficha con que se pidió. */
  readonly scopes: readonly string[];
}

export interface DriveStats {
  readonly requests: LoggedDriveRequest[];
  inFlight: number;
  /** Peticiones que no fueron `GET` a la API. */
  writes: number;
  /** Fichas entregadas, y con qué permiso. */
  readonly grants: string[];
  /** Las fichas mismas y los pedidos firmados que llegaron: para mirar que no salgan del conector. */
  readonly tokens: string[];
  readonly assertions: string[];
  /** Cuántas veces se bajó cada archivo, por id. */
  readonly downloads: Map<string, number>;
}

export interface SimulatedDrive {
  readonly origin: string;
  readonly apiUrl: string;
  readonly tokenUrl: string;
  /** Suma una cuenta de servicio, con un par de llaves inventado. */
  addAccount(name: string): SimDriveAccount;
  /** Una carpeta nueva, dentro de `parent` si se dice. */
  addFolder(name: string, parent?: string): SimDriveFile;
  /** Un archivo nuevo dentro de una carpeta. */
  addFile(
    folder: string,
    name: string,
    content: string | Uint8Array,
    options?: { mimeType?: string; chunkBytes?: number; delayMs?: number },
  ): SimDriveFile;
  /** Comparte un archivo o carpeta con una cuenta. */
  share(file: SimDriveFile, account: SimDriveAccount, role: "reader" | "writer"): void;
  readonly files: ReadonlyMap<string, SimDriveFile>;
  /** Se llama antes de entregar un contenido, con cuántas veces se entregó ya. */
  onDownload: ((file: SimDriveFile, delivered: number) => void) | null;
  /** Deja de aceptar las fichas entregadas, como si vencieran antes de lo dicho. */
  revokeTokens(): void;
  /**
   * Cómo entrega las listas. `shortPages`: una página vacía y otra de a un archivo, alternadas,
   * hasta el final. `incomplete`: cada página dice que la búsqueda no fue completa.
   */
  listing: { readonly shortPages?: boolean; readonly incomplete?: boolean };
  /** Si se dice, el contenido de un archivo responde con una redirección a esta dirección. */
  redirectDownloads: string | null;
  readonly stats: DriveStats;
  close(): Promise<void>;
}

interface Grant {
  readonly email: string;
  readonly scopes: ReadonlySet<string>;
  readonly expiresAt: number;
}

const encoder = new TextEncoder();

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readText(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function send(response: ServerResponse, status: number, body: unknown): number {
  const text = JSON.stringify(body);
  response
    .writeHead(status, {
      "content-type": "application/json; charset=UTF-8",
      "content-length": Buffer.byteLength(text),
    })
    .end(text);
  return status;
}

/** Un error con la forma de los de la interfaz de verdad. */
function apiError(response: ServerResponse, code: number, reason: string, message: string): number {
  return send(response, code, {
    error: { code, message, errors: [{ domain: "global", reason, message }] },
  });
}

/** Lee el texto entre comillas simples de una cláusula, con `\'` y `\\`. */
function quoted(text: string): string | null {
  if (!text.startsWith("'") || !text.endsWith("'") || text.length < 2) return null;
  const inner = text.slice(1, -1);
  let out = "";
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char === "\\") {
      const next = inner[index + 1];
      if (next !== "'" && next !== "\\") return null;
      out += next;
      index += 1;
    } else if (char === "'") {
      return null;
    } else {
      out += char;
    }
  }
  return out;
}

type Filter = (file: SimDriveFile) => boolean;

/** Parte `q` en cláusulas unidas con ` and ` que no estén dentro de comillas. */
function clausesOf(q: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuote = false;
  for (let index = 0; index < q.length; index += 1) {
    const char = q[index] ?? "";
    if (char === "\\" && inQuote) {
      current += char + (q[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (char === "'") inQuote = !inQuote;
    if (!inQuote && q.startsWith(" and ", index)) {
      out.push(current.trim());
      current = "";
      index += 4;
      continue;
    }
    current += char;
  }
  out.push(current.trim());
  return out;
}

function filterOf(q: string): Filter | null {
  // Sin búsqueda, todo lo que la cuenta ve.
  if (q.trim() === "") return () => true;
  const filters: Filter[] = [];
  for (const clause of clausesOf(q)) {
    let found = /^('(?:[^'\\]|\\.)*') in parents$/.exec(clause);
    if (found) {
      const id = quoted(found[1] ?? "");
      if (id === null) return null;
      filters.push((file) => file.parents.includes(id));
      continue;
    }
    found = /^name = ('(?:[^'\\]|\\.)*')$/.exec(clause);
    if (found) {
      const name = quoted(found[1] ?? "");
      if (name === null) return null;
      filters.push((file) => file.name === name);
      continue;
    }
    if (clause === "trashed = false") {
      filters.push((file) => !file.trashed);
      continue;
    }
    found = /^mimeType != ('(?:[^'\\]|\\.)*')$/.exec(clause);
    if (found) {
      const type = quoted(found[1] ?? "");
      if (type === null) return null;
      filters.push((file) => file.mimeType !== type);
      continue;
    }
    return null;
  }
  return (file) => filters.every((filter) => filter(file));
}

export async function startSimulatedDrive(): Promise<SimulatedDrive> {
  const files = new Map<string, SimDriveFile>();
  const keys = new Map<string, KeyObject>();
  const grants = new Map<string, Grant>();
  const stats: DriveStats = {
    requests: [],
    inFlight: 0,
    writes: 0,
    grants: [],
    tokens: [],
    assertions: [],
    downloads: new Map(),
  };
  let origin = "";
  const idOf = () => randomBytes(21).toString("base64url");

  /** Las carpetas que contienen un archivo, hacia arriba. */
  const ancestors = (file: SimDriveFile): SimDriveFile[] => {
    const out: SimDriveFile[] = [];
    const pending = [...file.parents];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const id = pending.pop() ?? "";
      if (seen.has(id)) continue;
      seen.add(id);
      const parent = files.get(id);
      if (parent === undefined) continue;
      out.push(parent);
      pending.push(...parent.parents);
    }
    return out;
  };
  const canEdit = (file: SimDriveFile, email: string) =>
    [file, ...ancestors(file)].some((one) => one.editors.has(email));
  const canSee = (file: SimDriveFile, email: string) =>
    [file, ...ancestors(file)].some((one) => one.readers.has(email) || one.editors.has(email));

  const sim: SimulatedDrive = {
    get origin() {
      return origin;
    },
    get apiUrl() {
      return origin;
    },
    get tokenUrl() {
      return `${origin}/oauth2/token`;
    },
    addAccount(name) {
      const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const email = `${name}@proyecto-inventado.ejemplo.test`;
      keys.set(email, publicKey);
      const credentials = JSON.stringify({
        type: "service_account",
        project_id: "proyecto-inventado",
        private_key_id: randomBytes(20).toString("hex"),
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        client_email: email,
      });
      return { email, credentials };
    },
    addFolder(name, parent) {
      const folder: SimDriveFile = {
        id: idOf(),
        name,
        mimeType: DRIVE_FOLDER_TYPE,
        parents: parent === undefined ? [] : [parent],
        bytes: new Uint8Array(0),
        trashed: false,
        readers: new Set(),
        editors: new Set(),
      };
      files.set(folder.id, folder);
      return folder;
    },
    addFile(folder, name, content, options = {}) {
      const file: SimDriveFile = {
        id: idOf(),
        name,
        mimeType: options.mimeType ?? "text/csv",
        parents: [folder],
        bytes: typeof content === "string" ? encoder.encode(content) : content,
        trashed: false,
        readers: new Set(),
        editors: new Set(),
        ...(options.chunkBytes === undefined ? {} : { chunkBytes: options.chunkBytes }),
        ...(options.delayMs === undefined ? {} : { delayMs: options.delayMs }),
      };
      files.set(file.id, file);
      return file;
    },
    share(file, account, role) {
      (role === "writer" ? file.editors : file.readers).add(account.email);
    },
    files,
    onDownload: null,
    revokeTokens: () => grants.clear(),
    listing: {},
    redirectDownloads: null,
    stats,
    close: () => close(),
  };

  async function handleToken(request: IncomingMessage, response: ServerResponse): Promise<number> {
    const form = new URLSearchParams(await readText(request));
    const bad = (error: string, description: string) =>
      send(response, 400, { error, error_description: description });
    if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") {
      return bad("unsupported_grant_type", "Invalid grant_type");
    }
    const assertion = form.get("assertion") ?? "";
    if (assertion !== "") stats.assertions.push(assertion);
    const parts = assertion.split(".");
    if (parts.length !== 3) return bad("invalid_grant", "Invalid JWT: Wrong number of segments");
    const [head = "", payload = "", signature = ""] = parts;
    let header: { alg?: unknown };
    let claims: { iss?: unknown; aud?: unknown; scope?: unknown; exp?: unknown; iat?: unknown };
    try {
      header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as typeof header;
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as typeof claims;
    } catch {
      return bad("invalid_grant", "Invalid JWT: Token must be a short-lived token");
    }
    const key = typeof claims.iss === "string" ? keys.get(claims.iss) : undefined;
    if (header.alg !== "RS256" || key === undefined || typeof claims.iss !== "string") {
      return bad("invalid_grant", "Invalid JWT Signature.");
    }
    const valid = createVerify("RSA-SHA256")
      .update(`${head}.${payload}`)
      .verify(key, Buffer.from(signature, "base64url"));
    if (!valid) return bad("invalid_grant", "Invalid JWT Signature.");
    const now = Date.now() / 1000;
    if (
      typeof claims.exp !== "number" ||
      typeof claims.iat !== "number" ||
      claims.exp <= now ||
      claims.iat > now + 60 ||
      claims.exp - claims.iat > 3600
    ) {
      return bad("invalid_grant", "Invalid JWT: Token must be a short-lived token (60 minutes).");
    }
    if (claims.aud !== sim.tokenUrl) return bad("invalid_grant", "Invalid JWT: audience");
    const scope = typeof claims.scope === "string" ? claims.scope : "";
    if (scope === "" || !scope.split(" ").every((one) => KNOWN_SCOPES.has(one))) {
      return bad("invalid_scope", "Invalid OAuth scope or ID token audience provided.");
    }
    const token = `ya29.${randomBytes(24).toString("base64url")}`;
    grants.set(token, {
      email: claims.iss,
      scopes: new Set(scope.split(" ")),
      expiresAt: Date.now() + 3_599_000,
    });
    stats.grants.push(scope);
    stats.tokens.push(token);
    return send(response, 200, { access_token: token, expires_in: 3599, token_type: "Bearer" });
  }

  function metadataOf(file: SimDriveFile, email: string, fields: string | null) {
    const all: Record<string, unknown> = {
      kind: "drive#file",
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      parents: file.parents,
      trashed: file.trashed,
      capabilities: { canEdit: canEdit(file, email), canDownload: true },
      ...(file.mimeType.startsWith("application/vnd.google-apps.")
        ? {}
        : { size: String(file.bytes.byteLength) }),
    };
    if (fields === null || fields === "*") return all;
    const out: Record<string, unknown> = {};
    for (const field of fields.split(",").map((one) => one.trim())) {
      const [top, sub] = field.split("/");
      if (top === undefined || !(top in all)) continue;
      if (sub !== undefined && top === "capabilities") {
        const caps = all.capabilities as Record<string, unknown>;
        out.capabilities = { ...(out.capabilities as object | undefined), [sub]: caps[sub] };
      } else {
        out[top] = all[top];
      }
    }
    return out;
  }

  async function handleApi(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    log: (scopes: readonly string[]) => void,
  ): Promise<number> {
    const bearer = request.headers.authorization ?? "";
    const grant = bearer.startsWith("Bearer ") ? grants.get(bearer.slice(7)) : undefined;
    if (grant === undefined || grant.expiresAt <= Date.now()) {
      return apiError(
        response,
        401,
        "authError",
        "Request had invalid authentication credentials.",
      );
    }
    log([...grant.scopes]);
    const has = (accepted: ReadonlySet<string>) => [...grant.scopes].some((s) => accepted.has(s));
    if (request.method !== "GET") {
      stats.writes += 1;
      return apiError(response, 403, "insufficientPermissions", "Insufficient Permission");
    }
    if (!has(METADATA_SCOPES)) {
      return apiError(response, 403, "insufficientPermissions", "Insufficient Permission");
    }
    const params = url.searchParams;
    if (url.pathname === "/drive/v3/files") {
      const filter = filterOf(params.get("q") ?? "");
      if (filter === null) return apiError(response, 400, "invalid", "Invalid Value");
      // La ficha de página es `desde:vuelta`: la vuelta decide, con páginas cortas, si va vacía.
      const [fromText = "0", turnText = "0"] = (params.get("pageToken") ?? "0:0").split(":");
      const from = Number(fromText) || 0;
      const turn = Number(turnText) || 0;
      const asked = Math.min(1000, Math.max(1, Number(params.get("pageSize") ?? "100") || 100));
      const size = sim.listing.shortPages === true ? turn % 2 : asked;
      const visible = [...files.values()].filter(
        (file) => canSee(file, grant.email) && filter(file),
      );
      const page = visible.slice(from, from + size);
      const fields = params.get("fields");
      const inner = fields?.match(/files\(([^)]*)\)/)?.[1] ?? null;
      return send(response, 200, {
        kind: "drive#fileList",
        incompleteSearch: sim.listing.incomplete === true,
        files: page.map((file) => metadataOf(file, grant.email, inner)),
        ...(from + size < visible.length ? { nextPageToken: `${from + size}:${turn + 1}` } : {}),
      });
    }
    const found = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
    const file = found ? files.get(found[1] ?? "") : undefined;
    if (file === undefined || !canSee(file, grant.email)) {
      return apiError(response, 404, "notFound", `File not found: ${found?.[1] ?? ""}.`);
    }
    if (params.get("alt") !== "media") {
      return send(response, 200, metadataOf(file, grant.email, params.get("fields")));
    }
    if (!has(CONTENT_SCOPES)) {
      return apiError(response, 403, "insufficientPermissions", "Insufficient Permission");
    }
    if (sim.redirectDownloads !== null) {
      response.writeHead(302, { location: sim.redirectDownloads }).end();
      return 302;
    }
    if (file.mimeType.startsWith("application/vnd.google-apps.")) {
      return apiError(
        response,
        403,
        "fileNotDownloadable",
        "Only files with binary content can be downloaded.",
      );
    }
    const delivered = stats.downloads.get(file.id) ?? 0;
    sim.onDownload?.(file, delivered);
    stats.downloads.set(file.id, delivered + 1);
    let bytes = file.bytes;
    let status = 200;
    const headers: Record<string, string | number> = { "content-type": file.mimeType };
    const range = request.headers.range;
    if (range !== undefined) {
      const parsed = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(parsed?.[1] ?? Number.NaN);
      const end = Number(parsed?.[2] ?? Number.NaN);
      if (!parsed || start >= bytes.byteLength || end < start) {
        response.writeHead(416, { "content-range": `bytes */${bytes.byteLength}` }).end();
        return 416;
      }
      const last = Math.min(end, bytes.byteLength - 1);
      headers["content-range"] = `bytes ${start}-${last}/${bytes.byteLength}`;
      bytes = bytes.subarray(start, last + 1);
      status = 206;
    }
    headers["content-length"] = bytes.byteLength;
    response.writeHead(status, headers);
    const size = Math.max(1, file.chunkBytes ?? bytes.byteLength);
    for (let from = 0; from < bytes.byteLength; from += size) {
      if (response.destroyed) return status;
      if (from > 0 && file.delayMs !== undefined) await wait(file.delayMs);
      if (response.destroyed) return status;
      response.write(bytes.subarray(from, from + size));
    }
    response.end();
    return status;
  }

  const server: Server = createServer((request, response) => {
    stats.inFlight += 1;
    let counted = true;
    response.on("close", () => {
      if (!counted) return;
      counted = false;
      stats.inFlight -= 1;
    });
    const url = new URL(request.url ?? "/", "http://sim.invalid");
    let scopes: readonly string[] = [];
    const work =
      url.pathname === "/oauth2/token" && request.method === "POST"
        ? handleToken(request, response)
        : url.pathname.startsWith("/drive/v3/files")
          ? handleApi(request, response, url, (seen) => {
              scopes = seen;
            })
          : Promise.resolve(apiError(response, 404, "notFound", "Not Found"));
    work
      .then((status) =>
        stats.requests.push({
          method: request.method ?? "",
          path: url.pathname,
          query: url.search,
          status,
          scopes,
        }),
      )
      .catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  origin = `http://127.0.0.1:${address.port}`;

  function close(): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  return sim;
}
