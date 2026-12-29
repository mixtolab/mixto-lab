/**
 * The cloud folder adapter: a Google Drive folder, read with a service account. The only thing in the
 * connector that knows about that provider.
 *
 * The two limits of what is read (the team's decision, 22 November 2026, ADR 0108):
 * - **The account only sees what is shared with it.** A service account has no files of its own that
 *   matter and sees no one's: the person shares the folder with it, as a reader. What was not shared
 *   with it does not exist for it (the provider answers it is not there).
 * - **The connection fixes the folder and reads only what is directly in it.** The name of a resource
 *   is a file name, without `/`: there are no subfolders. It is looked for by name among the files
 *   whose parent is the folder (`'folder' in parents`), so a file of another folder the account also
 *   sees, or of a subfolder, is not found. A shortcut is not followed: it leads to a file that may be
 *   anywhere.
 *
 * How it identifies itself: the account key signs a request (JWT, RS256) that the provider exchanges
 * for a short-lived access token (`@mixto/source-kit/service-account`, the same credential the
 * spreadsheet and warehouse connectors use). The permission requested is `drive.readonly`: with it the
 * provider rejects every write even if the account is an editor.
 *
 * Whether the account could write: the connection test looks, with that same read token, at whether the
 * account can edit the folder or any of the files it sees, up to a cap (`MAX_WRITE_CHECK_FILES`), like
 * the spreadsheet connector. If it can, `detected`: the person should share the folder with it only as
 * a reader.
 *
 * What never comes out: the key, the signed request and the access token. No error repeats a provider
 * response; at most, the reason it answered with (`notFound`, `rateLimitExceeded`).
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
  parseJson,
  REDIRECT_STATUSES,
  readBody,
  redirectNotFollowed,
  request,
} from "@mixto/source-kit/http";
import {
  ASSERTION_LIFETIME_SECONDS,
  parseCredentials,
  signAssertion,
} from "@mixto/source-kit/service-account";
import { nameParts } from "../paths";
import type { Download, FileProvider, FileTarget, ProviderSession } from "../provider";
import { addressOf, plainHttpAllowed, targetOfUrl, textOf } from "./address";

export const DRIVE_ID = "google-drive";

/** Public address of the files API. Used when the field is left empty. */
export const DEFAULT_DRIVE_API_URL = "https://www.googleapis.com";
/** Public address where the access token is requested. Used when the field is left empty. */
export const DEFAULT_DRIVE_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** The permission requested: reading files and their content, nothing more. */
export const DRIVE_READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

/** The type of a folder, of a shortcut and the beginning of its own documents. */
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const SHORTCUT_TYPE = "application/vnd.google-apps.shortcut";
const NATIVE_PREFIX = "application/vnd.google-apps.";

/** How many files, at most, the check of whether the account can write looks at. */
export const MAX_WRITE_CHECK_FILES = 1000;
const FILES_PAGE = 100;
/**
 * How many pages, at most, the search for a name in the folder walks. The provider may deliver
 * short or empty pages before the end, so the first is not enough; a name gives at most a few
 * files, and this cap only cuts off a provider that never finishes.
 */
export const MAX_FIND_PAGES = 50;
/** The most a data (not content) response weighs. */
const METADATA_BYTES = 1024 * 1024;
/** A token is renewed one minute before expiring. */
const RENEW_BEFORE_MS = 60_000;
/** The longest the key file is. */
const CREDENTIALS_MAX_LENGTH = 20_000;
/** A folder identifier: letters, digits, `-` and `_`. */
const FOLDER_ID = /^[A-Za-z0-9_-]{10,200}$/;
const USER_AGENT = "mixto-connector-remote-file/1.0";

const ONLY_HERE = { field: "provider", equals: DRIVE_ID } as const;

export const DRIVE_FIELDS = [
  {
    key: "credentials",
    kind: "secret",
    label: { en: "Service account key file", es: "Archivo de llave de la cuenta de servicio" },
    help: {
      en: "Paste the whole JSON file of a service account. Share with that account only the folder you want to read, as a reader: it is the only thing the connection can see, and it never writes.",
      es: "Pega el archivo JSON completo de una cuenta de servicio. Comparte con esa cuenta solo la carpeta que quieras leer, como lectora: es lo único que la conexión puede ver, y nunca escribe.",
    },
    required: true,
    multiline: true,
    maxLength: CREDENTIALS_MAX_LENGTH,
    visibleWhen: ONLY_HERE,
  },
  {
    key: "folder",
    kind: "text",
    label: { en: "Folder", es: "Carpeta" },
    help: {
      en: "The identifier of the folder: what comes after folders/ in its address. Only the files directly in it are read, not those of its subfolders.",
      es: "El identificador de la carpeta: lo que va después de folders/ en su dirección. Se leen solo los archivos que están directamente en ella, no los de sus subcarpetas.",
    },
    required: true,
    maxLength: 200,
    example: "1aB2cD3eF4gH5iJ6kL7mN8oP9qR",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "apiUrl",
    kind: "text",
    format: "web_address",
    label: { en: "Files API address", es: "Dirección de la API de archivos" },
    help: {
      en: "Leave empty to use the public address of the service.",
      es: "Déjala vacía para usar la dirección pública del servicio.",
    },
    required: false,
    advanced: true,
    example: "https://archivos.ejemplo.test",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "tokenUrl",
    kind: "text",
    format: "web_address",
    label: { en: "Access token address", es: "Dirección de la ficha de acceso" },
    help: {
      en: "Where the key is exchanged for a short-lived access token. Leave empty to use the public address.",
      es: "Donde la llave se cambia por una ficha de acceso de corta vida. Déjala vacía para usar la dirección pública.",
    },
    required: false,
    advanced: true,
    example: "https://acceso.ejemplo.test/ficha",
    visibleWhen: ONLY_HERE,
  },
] as const satisfies readonly ConnectorField[];

function invalid(message: string, sourceMessage?: string): SourceError {
  return new SourceError(
    "configuration",
    message,
    sourceMessage === undefined ? {} : { sourceMessage },
  );
}

/** A name written inside a search: between quotes, with `\` and `'` escaped. */
function quoted(text: string): string {
  return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** The reason the provider rejected a request with, if it says. */
async function reasonOf(response: Response, signal: AbortSignal): Promise<string | undefined> {
  try {
    const body = await readBody(response, METADATA_BYTES, signal);
    const json = parseJson(body.text) as
      | { error?: { errors?: { reason?: unknown }[]; status?: unknown } }
      | undefined;
    const reason = json?.error?.errors?.[0]?.reason ?? json?.error?.status;
    return typeof reason === "string" && /^[A-Za-z_]{1,64}$/.test(reason) ? reason : undefined;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof SourceError) return undefined;
    throw error;
  }
}

/**
 * The error of a response that is not a success. `what` names what was requested with fixed words.
 */
async function failure(
  response: Response,
  what: string,
  signal: AbortSignal,
): Promise<SourceError> {
  if (REDIRECT_STATUSES.has(response.status)) {
    await discardBody(response);
    return redirectNotFollowed(response.status);
  }
  const reason = await reasonOf(response, signal);
  const said = `HTTP ${response.status} on ${what}${reason === undefined ? "" : `: ${reason}`}`;
  if (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded") {
    return new SourceError("limit_exceeded", "The service is limiting the number of requests", {
      sourceMessage: said,
    });
  }
  if (response.status === 403) {
    return new SourceError("permission", "The service does not let the account read this", {
      sourceMessage: said,
    });
  }
  const error = errorForStatus(response.status, response.headers, what);
  return new SourceError(error.errorClass, error.message, { sourceMessage: said });
}

/** What each `FileTarget` this adapter built holds: the name to look for in the folder. */
const NAMES = new WeakMap<FileTarget, string>();

interface FoundFile {
  readonly id: string;
  readonly mimeType: string;
}

class DriveSession implements ProviderSession {
  readonly targets;
  private token: { readonly value: string; readonly expiresAt: number } | null = null;

  constructor(
    private readonly key: ReturnType<typeof parseCredentials>,
    private readonly folder: string,
    private readonly apiUrl: URL,
    private readonly tokenUrl: URL,
    private readonly network: ConnectorNetwork,
    private readonly testFile: string | undefined,
  ) {
    this.targets = [targetOfUrl(apiUrl), targetOfUrl(tokenUrl)].filter(
      (target, index, all) =>
        all.findIndex((other) => other.host === target.host && other.port === target.port) ===
        index,
    );
  }

  private async exchange(signal: AbortSignal): Promise<string> {
    const assertion = signAssertion(this.key, {
      audience: this.tokenUrl.href,
      scope: DRIVE_READ_SCOPE,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    const response = await request(
      this.network,
      this.tokenUrl,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }).toString(),
        userAgent: USER_AGENT,
      },
      signal,
    );
    if (REDIRECT_STATUSES.has(response.status)) {
      // The signed request goes only to the token address: a redirect is not followed.
      await discardBody(response);
      throw redirectNotFollowed(response.status);
    }
    if (response.status < 200 || response.status > 299) {
      await discardBody(response);
      // A 4xx of the token exchange is the credential: a key that is not the account's, a deleted
      // account, a skewed clock. A 5xx is the provider's.
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new SourceError("authentication", "The service rejected the credential", {
          sourceMessage: `HTTP ${response.status} on the access token exchange`,
        });
      }
      throw errorForStatus(response.status, response.headers, "the access token exchange");
    }
    const body = await readBody(response, METADATA_BYTES, signal);
    const json = parseJson(body.text) as
      | { access_token?: unknown; expires_in?: unknown }
      | undefined;
    const token = json?.access_token;
    if (typeof token !== "string" || token === "") {
      throw new SourceError("unavailable", "The service answered no access token");
    }
    const seconds =
      typeof json?.expires_in === "number" && Number.isFinite(json.expires_in)
        ? json.expires_in
        : ASSERTION_LIFETIME_SECONDS;
    this.token = { value: token, expiresAt: Date.now() + seconds * 1000 - RENEW_BEFORE_MS };
    return token;
  }

  private async bearer(signal: AbortSignal): Promise<string> {
    if (this.token !== null && Date.now() < this.token.expiresAt) return this.token.value;
    return await this.exchange(signal);
  }

  private url(path: string, params: Readonly<Record<string, string>> = {}): URL {
    const url = new URL(this.apiUrl.href);
    url.pathname = `${this.apiUrl.pathname.replace(/\/+$/, "")}/drive/v3/${path}`;
    url.search = "";
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    url.searchParams.set("supportsAllDrives", "true");
    return url;
  }

  /**
   * Requests with the token; if the provider rejects it as expired, requests another and tries once
   * again.
   */
  private async get(url: URL, signal: AbortSignal, headers: Record<string, string> = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const bearer = await this.bearer(signal);
      const response = await request(
        this.network,
        url,
        {
          method: "GET",
          headers: { accept: "*/*", authorization: `Bearer ${bearer}`, ...headers },
          userAgent: USER_AGENT,
        },
        signal,
      );
      if (response.status !== 401 || attempt >= 1) return response;
      await discardBody(response);
      this.token = null;
    }
  }

  private async json(url: URL, what: string, signal: AbortSignal): Promise<unknown> {
    const response = await this.get(url, signal, { accept: "application/json" });
    if (response.status === 401) {
      await discardBody(response);
      throw new SourceError("authentication", "The service rejected the access token", {
        sourceMessage: `HTTP 401 on ${what}`,
      });
    }
    if (response.status < 200 || response.status > 299) throw await failure(response, what, signal);
    const body = await readBody(response, METADATA_BYTES, signal);
    return parseJson(body.text);
  }

  async authenticate(signal: AbortSignal): Promise<boolean> {
    await this.exchange(signal);
    return true;
  }

  /** The connection folder: it has to be visible and be a folder. */
  private async checkFolder(signal: AbortSignal): Promise<void> {
    const url = this.url(`files/${encodeURIComponent(this.folder)}`, {
      fields: "id,mimeType,trashed",
    });
    const response = await this.get(url, signal, { accept: "application/json" });
    // The provider does not say whether it exists: for the account, what was not shared with it is
    // not there.
    if (response.status === 404) {
      await discardBody(response);
      throw new SourceError("permission", "The folder is not shared with the account", {
        sourceMessage:
          "the account does not see the folder: share it with the service account, as a reader",
      });
    }
    if (response.status === 401) {
      await discardBody(response);
      throw new SourceError("authentication", "The service rejected the access token", {
        sourceMessage: "HTTP 401 on the folder",
      });
    }
    if (response.status < 200 || response.status > 299) {
      throw await failure(response, "the folder", signal);
    }
    const body = await readBody(response, METADATA_BYTES, signal);
    const folder = parseJson(body.text) as { mimeType?: unknown; trashed?: unknown } | null;
    if (folder?.mimeType !== FOLDER_TYPE) {
      throw invalid("That identifier is not of a folder", "write the identifier of a folder");
    }
    if (folder.trashed === true) throw invalid("The folder is in the trash");
  }

  /**
   * The file with that name directly in the folder. It walks all the pages of the search (they may
   * come short or empty before the end) and only trusts one the provider takes as complete: if not,
   * a file that is there could come out as missing, or a repeated name as a single one.
   */
  private async find(name: string, signal: AbortSignal): Promise<FoundFile> {
    const files: { id?: unknown; mimeType?: unknown }[] = [];
    let pageToken: string | undefined;
    for (let pages = 0; ; pages += 1) {
      if (pages >= MAX_FIND_PAGES) {
        throw new SourceError("unavailable", "The service did not finish the list of the folder", {
          sourceMessage: `the search for the file did not end in ${MAX_FIND_PAGES} pages`,
        });
      }
      const url = this.url("files", {
        q: `${quoted(this.folder)} in parents and name = ${quoted(name)} and trashed = false`,
        fields: "nextPageToken,incompleteSearch,files(id,mimeType)",
        pageSize: "10",
        includeItemsFromAllDrives: "true",
        corpora: "allDrives",
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      const page = (await this.json(url, "the files of the folder", signal)) as {
        files?: unknown;
        nextPageToken?: unknown;
        incompleteSearch?: unknown;
      } | null;
      if (page === null || typeof page !== "object" || !Array.isArray(page.files)) {
        throw new SourceError("unavailable", "The service answered something that is not a list");
      }
      if (page.incompleteSearch !== false) {
        throw new SourceError("unavailable", "The service did not say the list is complete");
      }
      files.push(...(page.files as { id?: unknown; mimeType?: unknown }[]));
      // Two with the same name already say what there is to say: no need to go on.
      if (files.length > 1) break;
      if (page.nextPageToken === undefined || page.nextPageToken === null) break;
      if (typeof page.nextPageToken !== "string" || page.nextPageToken === "") {
        throw new SourceError("unavailable", "The service answered something that is not a list");
      }
      pageToken = page.nextPageToken;
    }
    if (files.length === 0) {
      // The search does not tell a folder the account does not see from one that does not have the
      // file: the folder is looked at, and if it is not visible it is a lack of permission.
      await this.checkFolder(signal);
      throw invalid(
        "The file is not in the folder",
        "no file directly in the folder has that name",
      );
    }
    if (files.length > 1) {
      throw invalid(
        "Two files in the folder have that name",
        "rename one of them: the name has to say which file it is",
      );
    }
    const [file] = files;
    const id = file?.id;
    const mimeType = file?.mimeType;
    if (typeof id !== "string" || !FOLDER_ID.test(id) || typeof mimeType !== "string") {
      throw new SourceError("unavailable", "The service answered a file without its data");
    }
    if (mimeType === FOLDER_TYPE) throw invalid("That name is of a folder, not a file");
    // A shortcut leads to a file that may be outside the folder: it is not followed.
    if (mimeType === SHORTCUT_TYPE) {
      throw invalid("That name is of a shortcut", "only files directly in the folder are read");
    }
    if (mimeType.startsWith(NATIVE_PREFIX)) {
      throw invalid(
        "That file is a document of the service, not a file",
        "export it as CSV or xlsx into the folder",
      );
    }
    return { id, mimeType };
  }

  private async open(
    file: FoundFile,
    signal: AbortSignal,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const url = this.url(`files/${encodeURIComponent(file.id)}`, { alt: "media" });
    const response = await this.get(url, signal, headers);
    if (response.status === 401) {
      await discardBody(response);
      throw new SourceError("authentication", "The service rejected the access token", {
        sourceMessage: "HTTP 401 on the file",
      });
    }
    return response;
  }

  async checkRead(signal: AbortSignal): Promise<boolean> {
    await this.checkFolder(signal);
    if (this.testFile === undefined) return true;
    const file = await this.find(this.nameOf(this.testFile), signal);
    // The first byte is enough: an empty file answers that there is no such byte, and it was also
    // read.
    const response = await this.open(file, signal, { range: "bytes=0-0" });
    if (response.status === 200 || response.status === 206 || response.status === 416) {
      await discardBody(response);
      return true;
    }
    throw await failure(response, "the test file", signal);
  }

  async checkWrite(signal: AbortSignal): Promise<WriteAccess> {
    const editable = (entry: unknown): boolean => {
      const flag = (entry as { capabilities?: { canEdit?: unknown } } | null)?.capabilities
        ?.canEdit;
      if (typeof flag !== "boolean") {
        throw new SourceError("unavailable", "The service did not say whether it can be edited");
      }
      return flag;
    };
    // First the folder: it is what the person chose.
    const folder = this.url(`files/${encodeURIComponent(this.folder)}`, {
      fields: "capabilities/canEdit",
    });
    if (editable(await this.json(folder, "the folder", signal))) return "detected";

    // Then, everything the account sees, up to the cap: being able to edit one, it can write.
    let seen = 0;
    let pageToken: string | undefined;
    for (;;) {
      const url = this.url("files", {
        fields: "nextPageToken,incompleteSearch,files/capabilities/canEdit",
        pageSize: String(Math.max(1, Math.min(FILES_PAGE, MAX_WRITE_CHECK_FILES - seen))),
        includeItemsFromAllDrives: "true",
        corpora: "allDrives",
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      const page = (await this.json(url, "the files of the account", signal)) as {
        files?: unknown;
        nextPageToken?: unknown;
        incompleteSearch?: unknown;
      } | null;
      if (page === null || typeof page !== "object" || !Array.isArray(page.files)) {
        throw new SourceError("unavailable", "The service answered something that is not a list");
      }
      // Only a search the provider says is complete allows saying that nothing can be edited.
      if (page.incompleteSearch !== false) {
        throw new SourceError("unavailable", "The service did not say the list is complete");
      }
      for (const entry of page.files) if (editable(entry)) return "detected";
      seen += page.files.length;
      if (page.nextPageToken === undefined || page.nextPageToken === null) return "not_detected";
      if (typeof page.nextPageToken !== "string" || page.nextPageToken === "") {
        throw new SourceError("unavailable", "The service answered something that is not a list");
      }
      if (seen >= MAX_WRITE_CHECK_FILES) {
        throw new SourceError(
          "limit_exceeded",
          "The account sees more files than the check looks at",
          {
            sourceMessage: `more than ${MAX_WRITE_CHECK_FILES} files are shared with the account`,
          },
        );
      }
      pageToken = page.nextPageToken;
    }
  }

  /** A file name of the folder: a single part, without subfolders. */
  private nameOf(file: string): string {
    const parts = nameParts(file, "name of the file");
    if (parts.length !== 1) {
      throw invalid(
        "Only files directly in the folder are read",
        "write the name of the file without folders",
      );
    }
    return parts[0] ?? "";
  }

  targetOf(file: string): FileTarget {
    const name = this.nameOf(file);
    const target: FileTarget = Object.freeze({ name });
    NAMES.set(target, name);
    return target;
  }

  async download(
    target: FileTarget,
    options: { readonly maxBytes: number | undefined; readonly signal: AbortSignal },
  ): Promise<Download> {
    const name = NAMES.get(target);
    if (name === undefined) throw invalid("The file was not prepared by this connection");
    const { signal } = options;
    const file = await this.find(name, signal);
    const response = await this.open(file, signal);
    if (response.status !== 200) {
      // It has just been found in the folder: if it is not there now, it was deleted in the
      // meantime.
      if (response.status === 404) {
        await discardBody(response);
        throw invalid("The file is not in the folder", "it was removed while it was being read");
      }
      throw await failure(response, "the file", signal);
    }
    try {
      assertNotEncoded(response);
    } catch (error) {
      await discardBody(response);
      throw error;
    }
    return {
      size: declaredLength(response),
      body: bodyChunks(response, options.maxBytes, signal),
    };
  }
}

export const driveProvider: FileProvider = {
  id: DRIVE_ID,
  open(config: FieldValues, network: ConnectorNetwork): ProviderSession {
    const allowPlainHttp = plainHttpAllowed(config);
    const folder = textOf(config, "folder");
    if (folder === undefined) throw invalid("Write the identifier of the folder");
    if (!FOLDER_ID.test(folder)) {
      throw invalid(
        "The identifier of the folder is not valid",
        "it has letters, digits, - and _: what comes after folders/ in its address",
      );
    }
    const apiUrl = addressOf(
      textOf(config, "apiUrl") ?? DEFAULT_DRIVE_API_URL,
      "files API address",
      allowPlainHttp,
    );
    const tokenUrl = addressOf(
      textOf(config, "tokenUrl") ?? DEFAULT_DRIVE_TOKEN_URL,
      "access token address",
      allowPlainHttp,
    );
    const key = parseCredentials(textOf(config, "credentials") ?? "");
    return new DriveSession(key, folder, apiUrl, tokenUrl, network, textOf(config, "testFile"));
  },
};
