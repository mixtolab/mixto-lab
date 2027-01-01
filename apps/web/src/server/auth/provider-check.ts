/**
 * Whether the keys of a provider are good, before they are saved (ADR 0383). The only way of knowing
 * without a person is asking for a token with a made-up code: the provider looks first at who is
 * asking, so a wrong key is answered with one error and a wrong code with another. Nobody signs in.
 */
import * as client from "openid-client";
import {
  clientAuth,
  libraryFetch,
  type OidcSettings,
  PROVIDER_TIMEOUT_SECONDS,
  type ProviderFetch,
} from "./oidc";
import { waysOf } from "./provider-kinds";

export type ProviderProblem =
  /** It does not answer at that address, or what answers is not a provider. */
  | "unreachable"
  /** It does not recognize the identifier or the key. */
  | "keys"
  /** It knows the client, and the address to return to is not registered there. */
  | "return_address";

const KEY_ERRORS = new Set(["invalid_client", "unauthorized_client"]);
const ADDRESS_ERRORS = new Set(["redirect_uri_mismatch", "invalid_redirect_uri"]);

/** Null: the provider took the keys for good. */
export async function checkProvider(
  settings: OidcSettings,
  redirectUri: string,
  reach: ProviderFetch,
): Promise<ProviderProblem | null> {
  const issuer = new URL(settings.issuer);
  const ask = libraryFetch(reach);
  let configuration: client.Configuration;
  try {
    configuration = await client.discovery(
      issuer,
      settings.clientId,
      undefined,
      clientAuth(settings.clientSecret),
      {
        timeout: PROVIDER_TIMEOUT_SECONDS,
        [client.customFetch]: ask,
        execute: issuer.protocol === "http:" ? [client.allowInsecureRequests] : [],
      },
    );
  } catch {
    return "unreachable";
  }
  try {
    await client.genericGrantRequest(configuration, "authorization_code", {
      code: "mixto-lab-is-only-checking-the-keys",
      redirect_uri: redirectUri,
      ...(waysOf(settings.issuer).pkce ? { code_verifier: client.randomPKCECodeVerifier() } : {}),
    });
  } catch (error) {
    if (error instanceof client.ResponseBodyError) {
      if (KEY_ERRORS.has(error.error)) return "keys";
      if (ADDRESS_ERRORS.has(error.error)) return "return_address";
      // It looked at the code: it had already accepted who was asking.
      return null;
    }
    // A 401 with no body of the standard is the same answer said another way.
    if (error instanceof client.WWWAuthenticateChallengeError) return "keys";
    return "unreachable";
  }
  return null;
}
