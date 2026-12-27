/**
 * Los permisos negados que nacen en una acción del servidor o en una pantalla, que no reciben la
 * petición: las cabeceras se leen de la petición en curso. Los de una ruta JSON se anotan en
 * `handleApi` (`../api`). Los tres terminan en `SecurityLog.denied` (ADR 0122).
 */
import type { Permission } from "@mixto/core";
import { headers } from "next/headers";
import { addressOfRequest, getSecurityLog } from "./instance";
import { requestInfoFrom } from "./security-log";

/** Quién pidió y dónde, tal como lo sabe quien llama. */
export interface DeniedWho {
  userId?: string | null;
  workspaceId?: string;
  slug?: string;
}

/**
 * Anota el error de una acción del servidor si es un `403`. Es seguro llamarla con cualquier error
 * y más de una vez con el mismo: el mismo error queda en una sola línea.
 */
export async function registerActionDenied(error: unknown, who: DeniedWho): Promise<void> {
  getSecurityLog().registerDenied(error, {
    via: "action",
    ...who,
    ...requestInfoFrom(await headers(), addressOfRequest, "POST"),
  });
}

/**
 * Lo que ya se anotó en cada petición. La llave es el objeto de cabeceras que el marco entrega: es
 * uno solo por petición y nadie de afuera lo elige. El identificador de la petición no sirve para
 * esto, porque `proxy.ts` conserva el que mande quien pide: repitiéndolo, sus pantallas negadas
 * no dejarían línea ni cuenta. Lo recordado se va con la petición, sin tope que cuidar.
 */
const drawnInRequest = new WeakMap<object, Set<string>>();

/**
 * La pantalla "sin permiso" se dibujó: alguien pidió una pantalla que su rol no abre. Una página
 * puede dibujar su aviso más de una vez en la misma petición; se anota una. Si el marco dejara de
 * entregar el mismo objeto de cabeceras en toda la petición, se anotaría una por dibujo, que pasa
 * por el cupo y queda contada: nunca se pierde una.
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
