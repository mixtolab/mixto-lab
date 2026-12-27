/**
 * El adaptador de enlace: un archivo, o una carpeta de archivos, que entrega un servidor por HTTPS a
 * quien tiene el enlace. No sabe de ningún proveedor.
 *
 * El enlace se guarda como secreto de la conexión, no como opción del recurso: un enlace compartido
 * es una credencial (quien lo tiene lee el archivo), y las opciones de un recurso se guardan en
 * claro y se muestran (ADR 0108). Por eso ningún error, registro ni resultado repite su ruta ni sus
 * parámetros, que es donde va lo secreto. De él se nombra, a lo más, el nombre del archivo y el
 * servidor: la puerta a la red dice qué servidor rechazó cuando no deja llegar a un destino.
 *
 * Dos clases de enlace:
 * - **A un archivo** (lo normal): el enlace es el archivo, y el recurso no nombra ninguno.
 * - **A una carpeta**: un enlace que termina en `/` y no trae parámetros. El recurso nombra el
 *   archivo dentro de ella (`ventas.csv`, `2031/ventas.csv`), y nunca uno de afuera: el nombre se
 *   revisa (`paths.ts`) y la dirección que resulta tiene que quedar dentro de la carpeta.
 *
 * Una redirección se sigue, hasta cinco, y cada salto es una petición nueva por la puerta a la red,
 * que revisa su destino como el del primero (tarea 4): un servidor público que redirige a una red
 * interna o a una dirección de metadatos no llega. Un salto a `http` se rechaza si la conexión no
 * permite direcciones sin cifrado.
 *
 * Con una carpeta, el archivo de prueba es lo único que dice que la clave sirve: la prueba de conexión
 * y cada sesión que se abre lo piden, y si ya no está la conexión falla como `authentication` y lo
 * dice. Sin archivo de prueba, una carpeta no se puede probar y sus lecturas dicen que el archivo
 * no está.
 *
 * Si la credencial puede escribir no se puede saber desde el enlace (un enlace puede ser de los que
 * dejan editar en el sitio del proveedor): la prueba de conexión dice `unknown`.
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

/** Cuántas redirecciones se siguen, como mucho. */
export const MAX_REDIRECTS = 5;
/** Lo más largo que puede ser un enlace. */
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
 * El enlace no se aceptó: puede estar mal escrito, haber vencido o no compartirse más. Con una
 * carpeta lo que se probó es su archivo de prueba, y también puede ser que ese archivo ya no esté:
 * desde afuera, una clave mala y un archivo que falta responden igual.
 */
function linkRejected(status: number, folder: boolean): SourceError {
  return new SourceError("authentication", "The link was not accepted", {
    sourceMessage: folder
      ? `HTTP ${status} on the test file of the folder: the link may be wrong, expired or no longer shared, or the test file is no longer in the folder`
      : `HTTP ${status} on the link: it may be wrong, expired or no longer shared`,
  });
}

/**
 * La dirección de cada `FileTarget` que armó este adaptador. Va aparte, y no en el objeto que se
 * devuelve, para que la dirección (un secreto) nunca viaje con él.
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
        // Un nombre que no se puede leer no da formato: queda vacío.
      }
      return linkTarget(name, this.link);
    }
    const parts = nameParts(file, "name of the file");
    const url = new URL(parts.map(encodePart).join("/"), this.link);
    // La dirección que resulta queda dentro de la carpeta del enlace, en el mismo servidor.
    if (url.origin !== this.link.origin || !url.pathname.startsWith(this.link.pathname)) {
      throw invalid("The file is outside the folder of the link");
    }
    return linkTarget(baseName(parts), url);
  }

  /** Pide una dirección siguiendo las redirecciones, cada una por la puerta a la red. */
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

  /** Lo que se prueba al identificarse: el enlace a un archivo, o el archivo de prueba de la carpeta. */
  private probe(): URL | null {
    if (!this.folder) return this.link;
    if (this.testFile === undefined) return null;
    return urlOf(this.targetOf(this.testFile));
  }

  async authenticate(signal: AbortSignal): Promise<boolean> {
    const probe = this.probe();
    // Sin nada que leer, se mira solo que el servidor responda: cualquier respuesta sirve.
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
    // Identificarse ya leyó el archivo: con un enlace, poder entrar es poder leer.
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
