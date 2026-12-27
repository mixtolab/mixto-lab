/**
 * Vuelta desde el proveedor de identidad. Es la única ruta de la entrada con proveedor que se
 * llama desde afuera, y hay que registrarla en el proveedor: APP_URL + /api/auth/oidc/callback.
 * Sin proveedor configurado responde 404, como cualquier ruta que no existe.
 */
import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import {
  addressOfRequest,
  getAuthService,
  getOidc,
  usesSecureCookies,
} from "@/server/auth/instance";
import { finishOidcCallback, oidcCookieNames } from "@/server/auth/oidc-http";
import { getConfig } from "@/server/config";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  const oidc = getOidc();
  if (!oidc) return new NextResponse(null, { status: 404 });
  const secure = usesSecureCookies();
  const jar = await cookies();
  const result = await finishOidcCallback(
    { oidc, service: getAuthService(), secure },
    {
      params: request.nextUrl.searchParams,
      flowCookie: jar.get(oidcCookieNames(secure).flow)?.value,
      headers: request.headers,
      // Solo si la instalación dijo de qué cabecera sale (CLIENT_IP_HEADER): si no, el límite por
      // dirección no corre y quedan el del flujo y el de todos (ADR 0125).
      address: addressOfRequest(request.headers),
    },
  );
  // Las cookies se dejan por el marco web, igual que lo hace la librería con la de sesión: él
  // las junta en la respuesta. Al juntarlas descarta la vida cero, así que las que se borran
  // llevan además una fecha ya pasada.
  for (const { name, value, attributes } of result.cookies) jar.set(name, value, attributes);
  // La dirección de destino se arma con la de la app, no con la que traiga la petición.
  const response = NextResponse.redirect(new URL(result.location, getConfig().APP_URL), 303);
  response.headers.set("cache-control", "no-store");
  return response;
}
