/**
 * Box for the authentication pass data that travels in cookies (the flow with the identity
 * provider). It uses the same encryption as stored secrets (see `@mixto/core`), but with a key that
 * comes from `AUTH_SECRET`, not from the master key: what protects the session also protects this
 * data, and changing `AUTH_SECRET` invalidates it along with the sessions.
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
