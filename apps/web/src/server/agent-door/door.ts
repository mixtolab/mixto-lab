/**
 * La puerta por donde se conectan los agentes externos (F2b tarea 3, ADR 0262): un servidor MCP por
 * HTTP. No nombra ninguna herramienta ni ningún agente: lista las del registro y ejecuta con
 * `runTool` la que le pidan.
 *
 * Cada petición se atiende sola, sin sesión ni memoria entre una y otra: trae su llave, se lee de
 * nuevo quién es, y una llave revocada o vencida queda fuera en la petición siguiente. Sirve igual
 * con varias instancias y en serverless. La llave viaja solo en `Authorization: Bearer`; la cookie
 * del navegador no se mira.
 *
 * El orden importa: origen, llave, cuerpo y recién entonces el protocolo. Quien no
 * trae una llave que valga no hace leer su cuerpo ni llega al protocolo.
 */

import { AppError, isAppError, type Logger, toPublicError } from "@mixto/core";
import { type Database, getAgentSettings, member, user, workspace } from "@mixto/db";
import { runTool, type ToolCaller, type ToolDescription, type ToolRegistry } from "@mixto/tools";
import {
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
} from "@modelcontextprotocol/server";
import { and, eq } from "drizzle-orm";
import { type Locale, pickLocale } from "../../i18n/locales";
import { readBytes } from "../api";
import { readAgentCaller } from "../auth/agent-grants";
import { addressForLimit, admit, agentKeyRule } from "../auth/rate-limit";
import { requestInfoFrom, type SecurityLog } from "../auth/security-log";
import { isCrossSiteWrite } from "../request-guard";
import { agentsOff, countRefusedWhileOff, createAgentToolHost } from "./host";
import type { AgentToolServices } from "./services";

/**
 * Tope del cuerpo de una petición. La entrada de una herramienta llega a 1,2 MB medida como JSON
 * compacto (`TOOL_MAX_INPUT_BYTES`); escrita con escapes o con sangrías puede ocupar más.
 */
export const AGENT_DOOR_MAX_BODY_BYTES = 4 * 1024 * 1024;

/** La versión de lo que la puerta ofrece, no la de la app. */
const DOOR_INFO = { name: "mixto", title: "Mixto Lab", version: "1" } as const;

export interface AgentDoorDeps {
  db: Database;
  logger: Logger;
  registry: ToolRegistry<AgentToolServices>;
  /** Los tipos de widget y los conectores instalados, para las herramientas que los leen. */
  widgets: AgentToolServices["widgets"];
  connectors: AgentToolServices["connectors"];
  /** El motor de consultas, para las que leen datos. */
  query: AgentToolServices["query"];
  runner?: AgentToolServices["runner"];
  securityLog: SecurityLog;
  /** El origen de la app: una petición de navegador desde otro sitio no entra. */
  appOrigin: string;
  addressOf: (headers: Headers) => string | null;
  /** La instalación dijo de qué cabecera sale la dirección (`CLIENT_IP_HEADER`). */
  trackAddress: boolean;
  fingerprintSecret: string;
}

interface Entry {
  readonly key: string;
  readonly caller: ToolCaller;
}

const NO_STORE = { "cache-control": "no-store" } as const;

function refuse(
  error: AppError,
  headers: Record<string, string> = {},
  status = error.status,
): Response {
  return Response.json(
    { error: toPublicError(error) },
    { status, headers: { ...NO_STORE, ...headers } },
  );
}

/** Igual sin llave, con una mal escrita, desconocida, vencida o revocada. */
const unauthorized = (): Response =>
  refuse(new AppError("unauthenticated", "A valid access key is required"), {
    "www-authenticate": 'Bearer realm="mixto"',
  });

/** Un rechazo que el protocolo entiende, para lo que no llega a la librería. */
const malformed = (code: number, message: string): Response =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code, message } },
    { status: 400, headers: NO_STORE },
  );

function bearerKey(header: string | null): string | null {
  return header?.match(/^bearer +([^ ]+) *$/i)?.[1] ?? null;
}

/**
 * Lee quién entra. La llave se busca primero y la que vale entra sin contarse: ningún límite por
 * dirección deja fuera a quien tiene una llave buena, aunque comparta su dirección con quien no.
 */
async function authenticate(request: Request, deps: AgentDoorDeps): Promise<Entry | Response> {
  const key = bearerKey(request.headers.get("authorization"));
  if (key === null) return unauthorized();
  try {
    return { key, caller: await readAgentCaller(deps.db, key) };
  } catch (error) {
    if (!isAppError(error) || error.code !== "unauthenticated") throw error;
  }
  return rejectedKey(request, deps);
}

/** Una llave que no vale se cuenta por dirección y, pasado el tope, recibe 429 en vez de 401. */
async function rejectedKey(request: Request, deps: AgentDoorDeps): Promise<Response> {
  const { db, logger, securityLog } = deps;
  const info = requestInfoFrom(request, deps.addressOf);
  const address = addressForLimit(deps.addressOf(request.headers), deps.trackAddress);
  // Sin una dirección en la que confiar no hay límite por dirección (ADR 0133).
  const admission = address === null ? null : await admit({ db, logger }, [agentKeyRule(address)]);
  if (admission && !admission.ok) {
    securityLog.rateLimited(
      { scope: "agent_key", by: admission.by, until: admission.until, subject: admission.subject },
      info,
    );
    return refuse(new AppError("rate_limited", "Too many attempts. Wait and try again"), {
      "retry-after": String(admission.retryAfterSeconds),
    });
  }
  securityLog.agentKeyRejected(info);
  return unauthorized();
}

/** El idioma de los títulos: el de la persona, el de su espacio o el que pida el agente. */
async function languageOf(
  db: Database,
  { actor }: ToolCaller,
  acceptLanguage: string | null,
): Promise<Locale> {
  const [saved] = await db
    .select({ user: user.locale, workspace: workspace.locale })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(and(eq(member.userId, actor.userId), eq(member.workspaceId, actor.workspaceId)));
  return pickLocale({ user: saved?.user, workspace: saved?.workspace, acceptLanguage });
}

function listed(tool: ToolDescription, language: Locale) {
  return {
    name: tool.name,
    title: tool.title[language],
    description: tool.description,
    inputSchema: { ...tool.inputSchema, type: "object" as const },
    outputSchema: { ...tool.outputSchema, type: "object" as const },
    annotations: {
      readOnlyHint: tool.effect !== "write_draft",
      // Lo que se escribe son borradores: nada se borra ni sale de la app.
      destructiveHint: false,
      openWorldHint: false,
    },
  };
}

/** Una falla de la app no viaja con su mensaje, que puede nombrar tablas o valores. */
async function guarded<T>(logger: Logger, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    logger.error("agent.door_failed", { error });
    throw new ProtocolError(ProtocolErrorCode.InternalError, "Internal error");
  }
}

/** El servidor de una petición: se arma con quien entró y se descarta al responder. */
function serverFor(request: Request, entry: Entry, deps: AgentDoorDeps): Server {
  const { db, logger, registry, securityLog } = deps;
  const server = new Server(DOOR_INFO, { capabilities: { tools: {} } });
  // Todas en una respuesta: el registro tiene tope (`TOOL_REGISTRY_MAX`).
  server.setRequestHandler("tools/list", () =>
    guarded(logger, async () => {
      const language = await languageOf(db, entry.caller, request.headers.get("accept-language"));
      return { tools: registry.offered(entry.caller).map((tool) => listed(tool, language)) };
    }),
  );
  server.setRequestHandler("tools/call", (message, context) =>
    guarded(logger, async () => {
      const host = createAgentToolHost({
        db,
        logger,
        securityLog,
        widgets: deps.widgets,
        connectors: deps.connectors,
        query: deps.query,
        runner: deps.runner,
        request: requestInfoFrom(request, deps.addressOf),
        key: entry.key,
        fingerprintSecret: deps.fingerprintSecret,
        signal: AbortSignal.any([request.signal, context.mcpReq.signal]),
      });
      const { name, arguments: input } = message.params;
      const outcome = await runTool(registry, { name, input }, host);
      // Un permiso negado a un agente va al registro de seguridad como cualquier otro (SR-07).
      if (!outcome.reply.ok && outcome.reply.error.code === "forbidden") {
        const { userId, workspaceId } = entry.caller.actor;
        const details = { action: name, reason: outcome.reply.error.reason };
        securityLog.registerDenied(new AppError("forbidden", "Tool call denied", { details }), {
          via: "agent",
          userId,
          workspaceId,
          ...requestInfoFrom(request, deps.addressOf),
        });
      }
      // Va el texto que se midió. Lo que se dibuja en la app (`screen`) no sale por aquí.
      return {
        content: [{ type: "text" as const, text: outcome.text }],
        ...(outcome.reply.ok ? { structuredContent: { ...outcome.reply } } : { isError: true }),
      };
    }),
  );
  return server;
}

/**
 * Atiende una petición `POST` de la puerta. Una falla propia de antes del protocolo (buscar la
 * llave, mirar el interruptor, leer el cuerpo) se anota como `agent.door_failed` y sale como un
 * 500 con la forma de las demás respuestas, sin el mensaje del error.
 */
export async function handleAgentDoor(request: Request, deps: AgentDoorDeps): Promise<Response> {
  try {
    return await receive(request, deps);
  } catch (error) {
    deps.logger.error("agent.door_failed", { error });
    return refuse(new AppError("internal", "Internal error"));
  }
}

async function receive(request: Request, deps: AgentDoorDeps): Promise<Response> {
  if (isCrossSiteWrite(request, deps.appOrigin)) {
    return refuse(new AppError("forbidden", "Request from another site rejected"));
  }
  const entry = await authenticate(request, deps);
  if (entry instanceof Response) return entry;
  // El interruptor del espacio se mira en cada petición, sin guardar la respuesta: apagarlo corta
  // la siguiente (ADR 0281). Va después de la llave, así que quien no trae una que valga no se
  // entera de si la puerta está encendida.
  const settings = await getAgentSettings(deps.db, entry.caller.actor.workspaceId);
  if (!settings.enabled) {
    await countRefusedWhileOff(deps.db, deps.logger, entry.caller);
    return refuse(agentsOff(), { "cache-control": "no-store" });
  }

  let bytes: Uint8Array;
  try {
    bytes = await readBytes(request, AGENT_DOOR_MAX_BODY_BYTES);
  } catch (error) {
    if (isAppError(error) && error.code === "validation_failed") return refuse(error, {}, 413);
    throw error;
  }
  let message: unknown;
  try {
    message = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return malformed(ProtocolErrorCode.ParseError, "Parse error: the body is not valid JSON");
  }
  // Un lote metería muchas llamadas en una petición. El protocolo ya no los tiene.
  if (Array.isArray(message)) {
    return malformed(
      ProtocolErrorCode.InvalidRequest,
      "Batches are not accepted: send one message per request",
    );
  }

  const handler = createMcpHandler(() => serverFor(request, entry, deps), {
    // Sin avisos del servidor al agente no hay por qué dejar una conexión abierta.
    maxSubscriptions: 0,
    onerror: (error) => deps.logger.debug("agent.protocol_rejected", { error }),
  });
  return handler.fetch(request, { parsedBody: message });
}
