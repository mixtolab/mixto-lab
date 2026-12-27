/**
 * Caja para los datos de paso de la autenticación que viajan en cookies (el flujo con el
 * proveedor de identidad). Usa el mismo cifrado que los secretos guardados (ver `@mixto/core`),
 * pero con una llave que sale de `AUTH_SECRET`, no de la llave maestra: lo que protege la
 * sesión protege también estos datos, y cambiar `AUTH_SECRET` los invalida junto con las
 * sesiones.
 */
import { createHash } from "node:crypto";
import { createSecretBox, type SecretBox } from "@mixto/core";

export const AUTH_FLOW_PURPOSE = "auth-flow";

export function createFlowBox(authSecret: string): SecretBox {
  const material = createHash("sha256").update(`mixto/auth-flow/v1:${authSecret}`).digest();
  return createSecretBox({
    keyring: { current: { id: "auth", material: new Uint8Array(material) }, readOnly: [] },
    purpose: AUTH_FLOW_PURPOSE,
  });
}
