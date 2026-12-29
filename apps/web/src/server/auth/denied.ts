/**
 * The denied permissions born in a server action or on a screen, which do not receive the request:
 * the headers are read from the current request. Those of a JSON route are noted in `handleApi`
 * (`../api`). All three end in `SecurityLog.denied` (ADR 0122).
 */
import type { Permission } from "@mixto/core";
import { headers } from "next/headers";
import { addressOfRequest, getSecurityLog } from "./instance";
import { requestInfoFrom } from "./security-log";

/** Who asked and where, as the caller knows it. */
export interface DeniedWho {
  userId?: string | null;
  workspaceId?: string;
  slug?: string;
}

/**
 * Notes the error of a server action if it is a `403`. It is safe to call it with any error and
 * more than once with the same: the same error stays in a single line.
 */
export async function registerActionDenied(error: unknown, who: DeniedWho): Promise<void> {
  getSecurityLog().registerDenied(error, {
    via: "action",
    ...who,
    ...requestInfoFrom(await headers(), addressOfRequest, "POST"),
  });
}

/**
 * What was already noted in each request. The key is the headers object the framework delivers:
 * there is a single one per request and nobody outside chooses it. The request identifier is no use
 * for this, because `proxy.ts` keeps the one sent by whoever asks: by repeating it, their denied
 * screens would leave neither line nor count. What is remembered goes away with the request, with
 * no cap to watch.
 */
const drawnInRequest = new WeakMap<object, Set<string>>();

/**
 * The "no permission" screen was drawn: someone asked for a screen their role does not open. A page
 * may draw its notice more than once in the same request; one is noted. If the framework stopped
 * delivering the same headers object throughout the request, one per drawing would be noted, which
 * goes through the quota and stays counted: none is ever lost.
 */
export async function registerPageDenied(
  who: Required<DeniedWho>,
  action: Permission | "settings.open",
): Promise<void> {
  const requestHeaders = await headers();
  const key = JSON.stringify([who.userId, who.workspaceId, action]);
  const drawn = drawnInRequest.get(requestHeaders) ?? new Set<string>();
  if (drawn.has(key)) return;
  drawn.add(key);
  drawnInRequest.set(requestHeaders, drawn);
  getSecurityLog().denied({
    via: "page",
    ...who,
    action,
    reason: "missing_permission",
    ...requestInfoFrom(requestHeaders, addressOfRequest, "GET"),
  });
}
