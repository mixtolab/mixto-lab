/**
 * The address of the external agents' door: `POST /api/mcp` (ADR 0262). It does not use the browser
 * session; the key says who it is and in which workspace.
 */
import { createLogger } from "@mixto/core";
import { handleAgentDoor } from "@/server/agent-door/door";
import { getToolRegistry } from "@/server/agent-door/registry";
import { requestIdOf } from "@/server/api";
import { addressOfRequest, getSecurityLog } from "@/server/auth/instance";
import { getConfig } from "@/server/config";
import { getConnectorRegistry } from "@/server/connectors";
import { getDb } from "@/server/db";
import { getQueryRunDeps } from "@/server/query-run-deps";
import { getWidgetRegistry } from "@/server/widgets";

export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  const config = getConfig();
  return handleAgentDoor(request, {
    db: getDb(),
    logger: createLogger({ level: config.LOG_LEVEL }).child({ requestId: requestIdOf(request) }),
    registry: getToolRegistry(),
    widgets: getWidgetRegistry(),
    connectors: getConnectorRegistry(),
    query: getQueryRunDeps(requestIdOf(request)),
    securityLog: getSecurityLog(),
    appOrigin: new URL(config.APP_URL).origin,
    addressOf: addressOfRequest,
    trackAddress: config.CLIENT_IP_HEADER !== undefined,
    fingerprintSecret: config.AUTH_SECRET,
  });
}
