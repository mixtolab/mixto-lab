/**
 * Return from the identity provider of the server's variables (`OIDC_*`), which has this address
 * registered: APP_URL + /api/auth/oidc/callback. Without one it answers 404, like any route that
 * does not exist. Those set up in the app return to their own (`./[provider]`).
 */
import type { NextRequest } from "next/server";
import { SERVER_PROVIDER } from "@/server/auth/oidc";
import { serveReturn } from "./serve";

export const dynamic = "force-dynamic";

export const GET = (request: NextRequest): Promise<Response> =>
  serveReturn(request, SERVER_PROVIDER);
