/**
 * Los servicios de la propia instalación, que las conexiones no alcanzan nunca (ADR 0121),
 * diga lo que diga `CONNECTOR_PRIVATE_NETWORKS`: la base de la app, su almacén de objetos, su
 * caché, la propia app (su dirección y el puerto en que escucha) y lo que la instalación declara
 * en `CONNECTOR_INSTALLATION_SERVICES`.
 *
 * Cómo se compara un destino con la lista. Cuándo se compara por dirección es la decisión del equipo
 * del 23-nov-2026; que por nombre se compare siempre lo sumó la revisión:
 * - **Por nombre y puerto, siempre** (`serviceByName`): el nombre escrito (o el de cada salto de
 *   una redirección) contra los nombres de la lista, y las direcciones contra las IP que la
 *   configuración trae escritas. No depende de lo que conteste el DNS: el nombre de un servicio es
 *   ese servicio.
 * - **Además por dirección resuelta y puerto** si alguna dirección del destino es privada,
 *   compartida, de enlace local o de esta máquina (`comparesByAddress`). Así no se salta con otro
 *   nombre ni con otra forma de escribir la dirección. Los nombres de la lista se resuelven en ese
 *   momento, en cada intento: no se guarda nada de un intento a otro.
 * - Si todas son públicas, solo por nombre. En una dirección pública caben muchos sitios (una
 *   plataforma, una base administrada, un almacén de una nube): comparar por dirección dejaría
 *   afuera a todos.
 *
 * Esta máquina es un solo destino: un servicio que escucha en todas sus direcciones contesta en
 * cualquiera de ellas. Si un servicio de la lista resuelve a la propia máquina, su puerto se
 * bloquea en `127.0.0.0/8`, `::1` y cada dirección de sus interfaces, que se leen en cada intento.
 */
import { domainToASCII } from "node:url";
import {
  INSTALLATION_ALLOWABLE,
  type InstallationAllowable,
  isOwnMachineHost,
  readInstallationService,
} from "@mixto/core";
import { classifyIp, type IpAddress, parseIp, sameAddress, sameDestination } from "./addresses";

/**
 * Qué servicio de la instalación es un destino. Lo nombra el error y decide qué puede abrir
 * `CONNECTOR_INSTALLATION_ALLOW`:
 * - `database`, `files`, `cache` y `app` salen de la configuración (`DATABASE_URL`,
 *   `S3_ENDPOINT`, `REDIS_URL` y `APP_URL`), y se pueden abrir uno por uno.
 * - `listener`, el puerto en que escucha la app en esta máquina (`PORT`), no se abre nunca.
 * - `declared`, lo que la instalación nombra en `CONNECTOR_INSTALLATION_SERVICES`, tampoco: quien
 *   no quiere bloquear algo, no lo declara.
 */
export type InstallationService = InstallationAllowable | "listener" | "declared";

/** La variable de la configuración de donde sale cada servicio, para decirle a quien administra. */
export const INSTALLATION_SERVICE_VARIABLES: Readonly<Record<InstallationService, string>> = {
  database: "DATABASE_URL",
  files: "S3_ENDPOINT",
  cache: "REDIS_URL",
  app: "APP_URL",
  listener: "PORT",
  declared: "CONNECTOR_INSTALLATION_SERVICES",
};

export interface InstallationDestination {
  readonly service: InstallationService;
  /** Un nombre ya normalizado (`normalizeName`), una IP, o `null`: la propia máquina. */
  readonly host: string | null;
  /** El puerto, o `null`: el servidor entero, en todos sus puertos. */
  readonly port: number | null;
}

/** La lista de la instalación, armada una vez al arrancar. Sus nombres se resuelven al usarla. */
export interface Installation {
  readonly destinations: readonly InstallationDestination[];
}

/** Un servidor y su puerto como los dice la configuración. */
export interface ServiceAddress {
  /** Un nombre, una IP, o la ruta de un socket de Unix (que es la propia máquina). */
  readonly host: string;
  readonly port: number;
}

/** Lo que el arranque sabe de cada servicio, ya leído de la configuración y de quien conecta. */
export interface InstallationSettings {
  /** El servidor y el puerto a los que conecta el conductor de la base de la app. */
  readonly database?: ServiceAddress | undefined;
  /** Los servidores a los que conecta el almacén de objetos. */
  readonly files?: readonly ServiceAddress[] | undefined;
  readonly cache?: ServiceAddress | undefined;
  /** El servidor y el puerto de `APP_URL`. */
  readonly app?: ServiceAddress | undefined;
  /** El puerto en que escucha la app (`PORT`). */
  readonly listenPort?: number | undefined;
  /** `CONNECTOR_INSTALLATION_SERVICES`. */
  readonly declared?: string | readonly string[] | undefined;
  /** `CONNECTOR_INSTALLATION_ALLOW`. */
  readonly allow?: string | readonly string[] | undefined;
}

export interface InstallationProblem {
  readonly variable: "CONNECTOR_INSTALLATION_SERVICES" | "CONNECTOR_INSTALLATION_ALLOW";
  readonly problem: string;
}

export type InstallationResult =
  | { readonly ok: true; readonly installation: Installation }
  | { readonly ok: false; readonly problems: readonly InstallationProblem[] };

/**
 * Un nombre de servidor en una sola forma: sin mayúsculas, sin corchetes, sin el punto final y en
 * su forma ASCII si es un nombre internacional (`bäse` y `xn--bse-qla` son el mismo). Una IP queda
 * como se escribió: se compara por sus bytes, no por su texto.
 */
export function normalizeName(text: string): string {
  let name = text.trim().toLowerCase();
  if (name.startsWith("[") && name.endsWith("]")) name = name.slice(1, -1);
  if (name.endsWith(".")) name = name.slice(0, -1);
  if (parseIp(name)) return name;
  const ascii = domainToASCII(name);
  return ascii === "" ? name : ascii;
}

function listOf(text: string | readonly string[] | undefined): string[] {
  const items = typeof text === "string" ? text.split(",") : [...(text ?? [])];
  return items.map((item) => item.trim()).filter((item) => item !== "");
}

/**
 * Un servidor de la configuración: la propia máquina si lo dice su nombre, si es un socket o si es
 * una dirección que no sale de ella. Eso es cualquiera de `127.0.0.0/8` y de sus formas en IPv6, y
 * también `0.0.0.0` y `::`: no son un destino, y quien conecta ahí llega a esta misma máquina. Una
 * base escrita como `0.0.0.0:5432` es la que contesta en `127.0.0.1:5432`.
 */
function hostOf(host: string): string | null {
  if (host.startsWith("/") || isOwnMachineHost(host)) return null;
  const written = parseIp(host);
  if (written) {
    const kind = classifyIp(written);
    if (kind === "loopback" || kind === "unspecified") return null;
  }
  return normalizeName(host);
}

/**
 * Arma la lista desde la configuración. `allow` deja afuera los servicios que la instalación abre
 * a propósito, y solo esos: el puerto en que escucha la app y lo declarado quedan siempre.
 */
export function installationFrom(settings: InstallationSettings): InstallationResult {
  const problems: InstallationProblem[] = [];
  const allowed = new Set<InstallationAllowable>();
  for (const item of listOf(settings.allow)) {
    const word = item.toLowerCase();
    const known = INSTALLATION_ALLOWABLE.find((one) => one === word);
    if (known) allowed.add(known);
    else
      problems.push({
        variable: "CONNECTOR_INSTALLATION_ALLOW",
        problem: `"${item}" is not one of ${INSTALLATION_ALLOWABLE.join(", ")}`,
      });
  }
  const destinations: InstallationDestination[] = [];
  const derived = (service: InstallationAllowable, address: ServiceAddress | undefined) => {
    if (address === undefined || allowed.has(service)) return;
    destinations.push({ service, host: hostOf(address.host), port: address.port });
  };
  derived("database", settings.database);
  for (const address of settings.files ?? []) derived("files", address);
  derived("cache", settings.cache);
  derived("app", settings.app);
  if (settings.listenPort !== undefined) {
    destinations.push({ service: "listener", host: null, port: settings.listenPort });
  }
  for (const item of listOf(settings.declared)) {
    const entry = readInstallationService(item);
    if (entry)
      destinations.push({ service: "declared", host: hostOf(entry.host), port: entry.port });
    else
      problems.push({
        variable: "CONNECTOR_INSTALLATION_SERVICES",
        problem: `"${item}" is not a server name or IP address with an optional port, like proxy:8080`,
      });
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    installation: Object.freeze({ destinations: Object.freeze(destinations) }),
  };
}

// ── Comparar ───────────────────────────────────────────────────────────────────────────

/** Si la dirección es de esta máquina: `127.0.0.0/8`, `::1` o una de sus interfaces. */
export function isThisMachine(ip: IpAddress, local: readonly IpAddress[]): boolean {
  return classifyIp(ip) === "loopback" || local.some((address) => sameDestination(ip, address));
}

/**
 * **La decisión del equipo, en un solo lugar:** si un destino se compara también por dirección
 * (cierto) o solo por nombre. Por dirección cuando alguna de sus direcciones no es pública o es de
 * esta máquina: entre una pública y una privada, gana la privada. Por nombre se compara siempre.
 */
export function comparesByAddress(
  addresses: readonly IpAddress[],
  local: readonly IpAddress[],
): boolean {
  return addresses.some((ip) => classifyIp(ip) !== "public" || isThisMachine(ip, local));
}

const portMatches = (destination: { readonly port: number | null }, port: number) =>
  destination.port === null || destination.port === port;

/**
 * El servicio de la instalación al que lleva un destino por su nombre, o `null`. Se mira el nombre
 * escrito y, contra las IP que la configuración trae escritas, sus direcciones. Vale para todo
 * destino; para uno público es la única comparación.
 */
export function serviceByName(
  host: string,
  addresses: readonly IpAddress[],
  port: number,
  installation: Installation,
): InstallationService | null {
  const name = parseIp(host) ? null : normalizeName(host);
  for (const destination of installation.destinations) {
    if (destination.host === null || !portMatches(destination, port)) continue;
    const written = parseIp(destination.host);
    const same = written
      ? addresses.some((ip) => sameDestination(ip, written))
      : name !== null && destination.host === name;
    if (same) return destination.service;
  }
  return null;
}

/** Un destino de la lista, resuelto en este intento. `null`: la propia máquina. */
export interface ResolvedDestination {
  readonly service: InstallationService;
  readonly port: number | null;
  readonly addresses: readonly IpAddress[] | null;
}

/** El servicio de la instalación al que lleva una dirección con su puerto, o `null`. */
export function serviceByAddress(
  ip: IpAddress,
  port: number,
  resolved: readonly ResolvedDestination[],
  local: readonly IpAddress[],
): InstallationService | null {
  const here = isThisMachine(ip, local);
  for (const destination of resolved) {
    if (!portMatches(destination, port)) continue;
    const { addresses } = destination;
    const same =
      addresses === null
        ? here
        : addresses.some(
            (address) => sameDestination(ip, address) || (here && isThisMachine(address, local)),
          );
    if (same) return destination.service;
  }
  return null;
}

/** Las direcciones escritas de esta máquina, leídas; lo que no se lee como dirección se deja. */
export function localAddressesFrom(texts: readonly string[]): IpAddress[] {
  const found: IpAddress[] = [];
  for (const text of texts) {
    const ip = parseIp(text);
    if (ip && !found.some((other) => sameAddress(other, ip))) found.push(ip);
  }
  return found;
}
