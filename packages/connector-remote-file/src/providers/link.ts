/**
 * The link adapter: a file, or a folder of files, that a server delivers over HTTPS to whoever has the
 * link. It knows of no provider.
 *
 * The link is stored as a secret of the connection, not as a resource option: a shared link is a
 * credential (whoever has it reads the file), and a resource's options are stored in the clear and
 * shown (ADR 0108). That is why no error, log or result repeats its path or its parameters, which is
 * where the secret goes. Of it, at most, the file name and the server are named: the network gateway
 * says which server it rejected when it does not let a destination be reached.
 *
 * Two kinds of link:
 * - **To a file** (the usual): the link is the file, and the resource names none.
 * - **To a folder**: a link that ends in `/` and brings no parameters. The resource names the file
 *   within it (`ventas.csv`, `2031/ventas.csv`), and never one outside: the name is checked
 *   (`paths.ts`) and the resulting address has to stay within the folder.
 *
 * A redirect is followed, up to five, and each hop is a new request through the network gateway, which
 * checks its destination like the first one's (task 4): a public server that redirects to an internal
 * network or to a metadata address does not get there. A hop to `http` is rejected if the connection
 * does not allow unencrypted addresses.
 *
 * With a folder, the test file is the only thing that says the key works: the connection test and each
 * session that is opened request it, and if it is no longer there the connection fails as
 * `authentication` and says so. Without a test file, a folder cannot be tested and its reads say the
 * file is not there.
 *
 * Whether the credential can write cannot be known from the link (a link may be one of those that
 * allow editing on the provider's site): the connection test says `unknown`.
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
  request,
} from "@mixto/source-kit/http";
import { baseName, encodePart, nameParts } from "../paths";
import type { Download, FileProvider, FileTarget, ProviderSession } from "../provider";
import { addressOf, assertAddressAllowed, plainHttpAllowed, targetOfUrl, textOf } from "./address";

export const LINK_ID = "link";

/** How many redirects are followed, at most. */
export const MAX_REDIRECTS = 5;
/** The longest a link can be. */
const LINK_MAX_LENGTH = 4000;
const USER_AGENT = "mixto-connector-remote-file/1.0";

const ONLY_HERE = { field: "provider", equals: LINK_ID } as const;

export const LINK_FIELDS = [
  {
    key: "link",
    kind: "secret",
    label: { en: "Link", es: "Enlace" },
    help: {
      en: "The address that gives the file. If it ends in / it is a folder, and each table names its file. It is kept as a secret: whoever has the link can read the file.",
      es: "La dirección que entrega el archivo. Si termina en / es una carpeta, y cada tabla nombra su archivo. Se guarda como secreto: quien tiene el enlace puede leer el archivo.",
    },
    required: true,
    maxLength: LINK_MAX_LENGTH,
    visibleWhen: ONLY_HERE,
  },
] as const satisfies readonly ConnectorField[];

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

/**
 * The link was not accepted: it may be badly written, have expired or no longer be shared. With a
 * folder what was tested is its test file, and it may also be that that file is no longer there:
 * from outside, a bad key and a missing file answer the same.
 */
function linkRejected(status: number, folder: boolean): SourceError {
  return new SourceError("authentication", "The link was not accepted", {
    sourceMessage: folder
      ? `HTTP ${status} on the test file of the folder: the link may be wrong, expired or no longer shared, or the test file is no longer in the folder`
      : `HTTP ${status} on the link: it may be wrong, expired or no longer shared`,
  });
}

/**
 * The address of each `FileTarget` this adapter built. It goes apart, and not in the object
 * returned, so that the address (a secret) never travels with it.
 */
const URLS = new WeakMap<FileTarget, URL>();

function urlOf(target: FileTarget): URL {
  const url = URLS.get(target);
  if (url === undefined) throw invalid("The file was not prepared by this connection");
  return url;
}

function linkTarget(name: string, url: URL): FileTarget {
  const target: FileTarget = Object.freeze({ name });
  URLS.set(target, url);
  return target;
}

class LinkSession implements ProviderSession {
  readonly targets;
  private readonly folder: boolean;

  constructor(
    private readonly link: URL,
    private readonly network: ConnectorNetwork,
    private readonly allowPlainHttp: boolean,
    private readonly testFile: string | undefined,
  ) {
    this.targets = [targetOfUrl(link)];
    this.folder = link.pathname.endsWith("/") && link.search === "";
  }

  targetOf(file: string): FileTarget {
    if (!this.folder) {
      if (file !== "") {
        throw invalid("This connection is a link to a single file: leave the file empty");
      }
      const parts = this.link.pathname.split("/");
      let name = "";
      try {
        name = decodeURIComponent(parts[parts.length - 1] ?? "");
      } catch {
        // A name that cannot be read gives no format: it is left empty.
      }
      return linkTarget(name, this.link);
    }
    const parts = nameParts(file, "name of the file");
    const url = new URL(parts.map(encodePart).join("/"), this.link);
    // The resulting address stays within the link folder, on the same server.
    if (url.origin !== this.link.origin || !url.pathname.startsWith(this.link.pathname)) {
      throw invalid("The file is outside the folder of the link");
    }
    return linkTarget(baseName(parts), url);
  }

  /** Requests an address following the redirects, each one through the network gateway. */
  private async get(start: URL, signal: AbortSignal): Promise<Response> {
    let current = start;
    for (let hop = 0; ; hop += 1) {
      const response = await request(
        this.network,
        current,
        { method: "GET", headers: { accept: "*/*" }, userAgent: USER_AGENT },
        signal,
      );
      if (!REDIRECT_STATUSES.has(response.status)) return response;
      await discardBody(response);
      if (hop >= MAX_REDIRECTS) {
        throw new SourceError("configuration", "The link redirects too many times", {
          sourceMessage: `more than ${MAX_REDIRECTS} redirections`,
        });
      }
      const location = response.headers.get("location");
      let next: URL;
      try {
        if (location === null || location.trim() === "") throw new Error("no location");
        next = new URL(location, current);
      } catch {
        throw new SourceError(
          "configuration",
          "The link redirects to an address that is not valid",
        );
      }
      assertAddressAllowed(next, "address the link redirects to", this.allowPlainHttp);
      next.hash = "";
      current = next;
    }
  }

  /** What is tested on identifying itself: the link to a file, or the test file of the folder. */
  private probe(): URL | null {
    if (!this.folder) return this.link;
    if (this.testFile === undefined) return null;
    return urlOf(this.targetOf(this.testFile));
  }

  async authenticate(signal: AbortSignal): Promise<boolean> {
    const probe = this.probe();
    // With nothing to read, only that the server answers is looked at: any response will do.
    const response = await this.get(probe ?? this.link, signal);
    await discardBody(response);
    if (probe === null) return false;
    if ([401, 403, 404, 410].includes(response.status)) {
      throw linkRejected(response.status, this.folder);
    }
    if (response.status < 200 || response.status > 299) {
      throw errorForStatus(response.status, response.headers, "the link");
    }
    return true;
  }

  async checkRead(): Promise<boolean> {
    // Identifying itself already read the file: with a link, being able to get in is being able to
    // read.
    return this.probe() !== null;
  }

  async checkWrite(): Promise<WriteAccess> {
    return "unknown";
  }

  async download(
    target: FileTarget,
    options: { readonly maxBytes: number | undefined; readonly signal: AbortSignal },
  ): Promise<Download> {
    const response = await this.get(urlOf(target), options.signal);
    if (response.status !== 200) {
      await discardBody(response);
      throw errorForStatus(response.status, response.headers, "the file of the link");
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

export const linkProvider: FileProvider = {
  id: LINK_ID,
  open(config: FieldValues, network: ConnectorNetwork): ProviderSession {
    const text = textOf(config, "link");
    if (text === undefined) throw invalid("Write the link");
    const allowPlainHttp = plainHttpAllowed(config);
    const link = addressOf(text, "link", allowPlainHttp);
    return new LinkSession(link, network, allowPlainHttp, textOf(config, "testFile"));
  },
};
