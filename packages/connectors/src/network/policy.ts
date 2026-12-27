/**
 * La regla de la instalación sobre a qué direcciones puede llegar un conector.
 *
 * - Las direcciones de metadatos, las de enlace local y las que no se enrutan se bloquean
 *   siempre. No hay ajuste que las abra.
 * - Las redes privadas, la propia máquina y el espacio compartido se permiten o no según
 *   `CONNECTOR_PRIVATE_NETWORKS`: `allow` (por defecto, porque quien instala para sí mismo suele
 *   tener sus bases en una red privada), `deny`, o una lista de rangos que se permiten.
 * - `CONNECTOR_BLOCKED_NETWORKS` suma rangos que la instalación bloquea además, públicos o no.
 *
 * Los servicios de la propia instalación (su base, su almacén de objetos, la app...) se bloquean
 * siempre, también con las redes privadas abiertas: esa regla necesita el nombre escrito, el puerto
 * y preguntar por nombres, así que no vive aquí sino en `installation.ts` (ADR 0121).
 */
import {
  type AddressKind,
  ALWAYS_BLOCKED_KINDS,
  addressForms,
  classifyIp,
  type IpAddress,
  type IpRange,
  inRange,
  PRIVATE_KINDS,
  parseIp,
  parseIpRange,
} from "./addresses";

export interface NetworkPolicy {
  /** Qué pasa con las redes privadas: se permiten, no, o solo estos rangos. */
  readonly privateNetworks: "allow" | "deny" | readonly IpRange[];
  /** Rangos que se bloquean además, sean de la clase que sean. */
  readonly blocked: readonly IpRange[];
}

/** La regla por defecto: redes privadas permitidas, nada bloqueado de más. */
export const DEFAULT_NETWORK_POLICY: NetworkPolicy = Object.freeze({
  privateNetworks: "allow",
  blocked: Object.freeze([]),
});

/**
 * Por qué no se permite una dirección:
 * - `invalid`: no es una dirección.
 * - `always_blocked`: es de una clase que se bloquea siempre (metadatos, enlace local...).
 * - `private_network`: es de una red privada y la instalación no la permite.
 * - `blocked_by_installation`: cae en un rango de `CONNECTOR_BLOCKED_NETWORKS`.
 */
export type BlockReason =
  | "invalid"
  | "always_blocked"
  | "private_network"
  | "blocked_by_installation";

export type AddressVerdict =
  | { readonly allowed: true; readonly kind: AddressKind }
  | { readonly allowed: false; readonly kind: AddressKind | null; readonly reason: BlockReason };

/** Si la regla permite llegar a esta dirección ya leída, y si no, por qué. */
export function checkIp(ip: IpAddress, policy: NetworkPolicy): AddressVerdict {
  const kind = classifyIp(ip);
  if (ALWAYS_BLOCKED_KINDS.has(kind)) return { allowed: false, kind, reason: "always_blocked" };
  const forms = addressForms(ip);
  if (policy.blocked.some((target) => forms.some((form) => inRange(form, target)))) {
    return { allowed: false, kind, reason: "blocked_by_installation" };
  }
  if (PRIVATE_KINDS.has(kind)) {
    const rule = policy.privateNetworks;
    const allowed =
      rule === "allow" ||
      (rule !== "deny" && rule.some((target) => forms.some((form) => inRange(form, target))));
    if (!allowed) return { allowed: false, kind, reason: "private_network" };
  }
  return { allowed: true, kind };
}

/** Lo mismo para una dirección escrita. Lo que no se puede leer como dirección no pasa. */
export function checkAddress(address: string, policy: NetworkPolicy): AddressVerdict {
  const ip = parseIp(address);
  if (!ip) return { allowed: false, kind: null, reason: "invalid" };
  return checkIp(ip, policy);
}

/** Un ajuste que no se puede leer: la variable de la instalación y qué le pasa. */
export interface PolicyProblem {
  readonly variable: "CONNECTOR_PRIVATE_NETWORKS" | "CONNECTOR_BLOCKED_NETWORKS";
  readonly problem: string;
}

export type PolicyResult =
  | { readonly ok: true; readonly policy: NetworkPolicy }
  | { readonly ok: false; readonly problems: readonly PolicyProblem[] };

function rangesOf(
  items: readonly string[],
  variable: PolicyProblem["variable"],
  problems: PolicyProblem[],
): IpRange[] {
  const ranges: IpRange[] = [];
  for (const item of items) {
    const parsed = parseIpRange(item);
    if (parsed) ranges.push(parsed);
    else
      problems.push({
        variable,
        problem: `"${item}" is not an IP address or range like 10.0.0.0/8`,
      });
  }
  return ranges;
}

function listOf(text: string | readonly string[] | undefined): string[] {
  const items = typeof text === "string" ? text.split(",") : [...(text ?? [])];
  return items.map((item) => item.trim()).filter((item) => item !== "");
}

/**
 * Arma la regla desde la configuración de la instalación. `privateNetworks` es `allow`, `deny` o
 * una lista de rangos; `blocked`, una lista de rangos. Sin valor, la regla por defecto.
 */
export function networkPolicyFrom(settings: {
  privateNetworks?: string | readonly string[] | undefined;
  blocked?: string | readonly string[] | undefined;
}): PolicyResult {
  const problems: PolicyProblem[] = [];
  const raw = settings.privateNetworks;
  const word = typeof raw === "string" ? raw.trim().toLowerCase() : undefined;
  let privateNetworks: NetworkPolicy["privateNetworks"];
  if (raw === undefined || word === "" || word === "allow") privateNetworks = "allow";
  else if (word === "deny") privateNetworks = "deny";
  else privateNetworks = rangesOf(listOf(raw), "CONNECTOR_PRIVATE_NETWORKS", problems);
  const blocked = rangesOf(listOf(settings.blocked), "CONNECTOR_BLOCKED_NETWORKS", problems);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, policy: Object.freeze({ privateNetworks, blocked }) };
}
