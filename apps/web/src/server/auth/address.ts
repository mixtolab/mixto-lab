/**
 * La dirección de red de quien pide, para lo que corre fuera de la librería de autenticación
 * (pedir la recuperación de la contraseña, anotar la auditoría). Sigue la misma regla que el
 * límite de intentos de entrada: solo vale la cabecera que la instalación configuró.
 */
import type { AppConfig } from "@mixto/core";
import { getIP } from "better-auth/api";
import { addressSettings } from "./auth";

export type AddressConfig = Pick<AppConfig, "CLIENT_IP_HEADER" | "TRUSTED_PROXIES">;

/** La dirección de quien pide, o nulo si la instalación no dijo de dónde sale o no viene. */
export function clientAddress(requestHeaders: Headers, config: AddressConfig): string | null {
  if (!config.CLIENT_IP_HEADER) return null;
  // Se lee la cabecera a mano antes de preguntarle a la librería: en desarrollo y en pruebas
  // ella inventa una dirección local cuando falta, y aquí "no viene" tiene que ser "no viene".
  if (requestHeaders.get(config.CLIENT_IP_HEADER) === null) return null;
  return getIP(requestHeaders, { advanced: { ipAddress: addressSettings(config) } });
}
