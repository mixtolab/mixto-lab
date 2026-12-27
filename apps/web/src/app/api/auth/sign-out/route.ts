/**
 * Salir. Es una ruta y no una acción del servidor porque su respuesta lleva `Clear-Site-Data`, y
 * una acción no puede poner cabeceras en la suya (ADR 0058). Se llega con un formulario normal:
 * la persona termina en una carga completa de la pantalla de entrada, sin nada de la sesión en la
 * memoria de la página.
 *
 * `proxy.ts` rechaza el envío si viene de otro sitio, como cualquier otro que cambia algo.
 *
 * Si la sesión no se pudo borrar, la persona no salió (ADR 0245): conserva su cookie, no se
 * le limpia el navegador y va a una pantalla que se lo dice y deja volver a intentarlo.
 */
import { createLogger } from "@mixto/core";
import { type NextRequest, NextResponse } from "next/server";
import { getAuthService } from "@/server/auth/instance";
import { LOGIN_PATH, SIGN_OUT_FAILED_PATH } from "@/server/auth/paths";
import { getConfig } from "@/server/config";
import { REQUEST_ID_HEADER } from "@/server/request-guard";
import { CLEAR_SITE_DATA, NO_STORE } from "@/server/security-headers";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  // La librería borra la sesión en la base y deja en la respuesta la cookie vencida: el marco
  // web la junta con esta respuesta, igual que en la vuelta del proveedor de identidad.
  const config = getConfig();
  try {
    await getAuthService().signOut(request.headers);
  } catch (error) {
    createLogger({ level: config.LOG_LEVEL }).error("auth.sign_out_failed", {
      requestId: request.headers.get(REQUEST_ID_HEADER),
      error,
    });
    const failed = NextResponse.redirect(new URL(SIGN_OUT_FAILED_PATH, config.APP_URL), 303);
    failed.headers.set("cache-control", NO_STORE);
    return failed;
  }
  const response = NextResponse.redirect(new URL(LOGIN_PATH, config.APP_URL), 303);
  response.headers.set("clear-site-data", CLEAR_SITE_DATA);
  response.headers.set("cache-control", NO_STORE);
  return response;
}
