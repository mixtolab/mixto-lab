/**
 * The installation's rule about which addresses a connector can reach.
 *
 * - Metadata addresses, link-local ones and those that are not routed are always blocked. There is
 *   no setting that opens them.
 * - Private networks, the machine itself and the shared space are allowed or not according to
 *   `CONNECTOR_PRIVATE_NETWORKS`: `allow` (by default, because whoever installs for themselves
 *   usually has their databases on a private network), `deny`, or a list of ranges that are
 *   allowed.
 * - `CONNECTOR_BLOCKED_NETWORKS` adds ranges the installation also blocks, public or not.
 *
 * The services of the installation itself (its database, its object store, the app...) are always
 * blocked, also with private networks open: that rule needs the written name, the port and asking
 * for names, so it does not live here but in `installation.ts` (ADR 0121).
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
  /** What happens with private networks: they are allowed, not, or only these ranges. */
  readonly privateNetworks: "allow" | "deny" | readonly IpRange[];
  /** Ranges that are also blocked, whatever kind they are. */
  readonly blocked: readonly IpRange[];
}

/** The default rule: private networks allowed, nothing extra blocked. */
export const DEFAULT_NETWORK_POLICY: NetworkPolicy = Object.freeze({
  privateNetworks: "allow",
  blocked: Object.freeze([]),
});

/**
 * Why an address is not allowed:
 * - `invalid`: it is not an address.
 * - `always_blocked`: it is of a kind that is always blocked (metadata, link-local...).
 * - `private_network`: it is of a private network and the installation does not allow it.
 * - `blocked_by_installation`: it falls in a range of `CONNECTOR_BLOCKED_NETWORKS`.
 */
export type BlockReason =
  | "invalid"
  | "always_blocked"
  | "private_network"
  | "blocked_by_installation";

export type AddressVerdict =
  | { readonly allowed: true; readonly kind: AddressKind }
  | { readonly allowed: false; readonly kind: AddressKind | null; readonly reason: BlockReason };

/** Whether the rule allows reaching this already read address, and if not, why. */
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

/** The same for a written address. What cannot be read as an address does not pass. */
export function checkAddress(address: string, policy: NetworkPolicy): AddressVerdict {
  const ip = parseIp(address);
  if (!ip) return { allowed: false, kind: null, reason: "invalid" };
  return checkIp(ip, policy);
}

/** A setting that cannot be read: the installation variable and what is wrong with it. */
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
 * Builds the rule from the installation configuration. `privateNetworks` is `allow`, `deny` or a
 * list of ranges; `blocked`, a list of ranges. Without a value, the default rule.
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
