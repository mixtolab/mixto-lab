/**
 * The network address of whoever asks, for what runs outside the authentication library (asking for
 * password recovery, noting the audit). It follows the same rule as the sign-in attempt limit: only
 * the header the installation configured holds.
 */
import type { AppConfig } from "@mixto/core";
import { getIP } from "better-auth/api";
import { addressSettings } from "./auth";

export type AddressConfig = Pick<AppConfig, "CLIENT_IP_HEADER" | "TRUSTED_PROXIES">;

/**
 * The address of whoever asks, or null if the installation did not say where it comes from or it
 * does not come.
 */
export function clientAddress(requestHeaders: Headers, config: AddressConfig): string | null {
  if (!config.CLIENT_IP_HEADER) return null;
  // The header is read by hand before asking the library: in development and in tests it invents a
  // local address when it is missing, and here "it does not come" has to be "it does not come".
  if (requestHeaders.get(config.CLIENT_IP_HEADER) === null) return null;
  return getIP(requestHeaders, { advanced: { ipAddress: addressSettings(config) } });
}
