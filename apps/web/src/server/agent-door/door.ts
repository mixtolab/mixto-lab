/**
 * The door through which external agents connect (F2b task 3, ADR 0262): an MCP server over HTTP.
 * It names no tool and no agent: it lists those of the registry and runs with `runTool` the one
 * asked for.
 *
 * Each request is served alone, without session or memory between one and another: it brings its
 * key, who it is is read again, and a revoked or expired key is left out on the next request. It
 * works the same with several instances and on serverless. The key travels only in
 * `Authorization: Bearer`; the browser cookie is not looked at.
 *
 * The order matters: origin, key, body and only then the protocol. Whoever does not bring a key
 * that holds does not get their body read nor reach the protocol.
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
 * Cap of a request body. A tool's input reaches 1.2 MB measured as compact JSON
 * (`TOOL_MAX_INPUT_BYTES`); written with escapes or with indentation it may take up more.
 */
export const AGENT_DOOR_MAX_BODY_BYTES = 4 * 1024 * 1024;

/** The version of what the door offers, not that of the app. */
const DOOR_INFO = { name: "mixto", title: "Mixto Lab", version: "1" } as const;

export interface AgentDoorDeps {
  db: Database;
  logger: Logger;
  registry: ToolRegistry<AgentToolServices>;
  /** The installed widget types and connectors, for the tools that read them. */
  widgets: AgentToolServices["widgets"];
  connectors: AgentToolServices["connectors"];
  /** The query engine, for those that read data. */
  query: AgentToolServices["query"];
  runner?: AgentToolServices["runner"];
  securityLog: SecurityLog;
  /** The app's origin: a browser request from another site does not get in. */
  appOrigin: string;
  addressOf: (headers: Headers) => string | null;
  /** The installation said from which header the address comes (`CLIENT_IP_HEADER`). */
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

/** The same without a key, with a badly written, unknown, expired or revoked one. */
const unauthorized = (): Response =>
  refuse(new AppError("unauthenticated", "A valid access key is required"), {
    "www-authenticate": 'Bearer realm="mixto"',
  });

/** A rejection the protocol understands, for what does not reach the library. */
const malformed = (code: number, message: string): Response =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code, message } },
    { status: 400, headers: NO_STORE },
  );

function bearerKey(header: string | null): string | null {
  return header?.match(/^bearer +([^ ]+) *$/i)?.[1] ?? null;
}

/**
 * Reads who gets in. The key is looked up first and one that holds gets in without being counted:
 * no per-address limit leaves out whoever has a good key, even if they share their address with
 * someone who does not.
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

/**
 * A key that does not hold is counted by address and, past the cap, receives 429 instead of 401.
 */
async function rejectedKey(request: Request, deps: AgentDoorDeps): Promise<Response> {
  const { db, logger, securityLog } = deps;
  const info = requestInfoFrom(request, deps.addressOf);
  const address = addressForLimit(deps.addressOf(request.headers), deps.trackAddress);
  // Without an address to trust there is no per-address limit (ADR 0133).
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

/**
 * The language of the titles: that of the person, that of their workspace or the one the agent asks
 * for.
 */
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
      // What is written are drafts: nothing is deleted or leaves the app.
      destructiveHint: false,
      openWorldHint: false,
    },
  };
}

/** A failure of the app does not travel with its message, which may name tables or values. */
async function guarded<T>(logger: Logger, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    logger.error("agent.door_failed", { error });
    throw new ProtocolError(ProtocolErrorCode.InternalError, "Internal error");
  }
}

/** The server of one request: it is built with who got in and discarded on answering. */
function serverFor(request: Request, entry: Entry, deps: AgentDoorDeps): Server {
  const { db, logger, registry, securityLog } = deps;
  const server = new Server(DOOR_INFO, { capabilities: { tools: {} } });
  // All in one answer: the registry has a cap (`TOOL_REGISTRY_MAX`).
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
      // A permission denied to an agent goes to the security log like any other (SR-07).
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
      // The text that was measured goes. What is drawn in the app (`screen`) does not go out
      // through here.
      return {
        content: [{ type: "text" as const, text: outcome.text }],
        ...(outcome.reply.ok ? { structuredContent: { ...outcome.reply } } : { isError: true }),
      };
    }),
  );
  return server;
}

/**
 * Serves a `POST` request of the door. A failure of its own before the protocol (looking up the
 * key, looking at the switch, reading the body) is noted as `agent.door_failed` and comes out as a
 * 500 with the shape of the other answers, without the error message.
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
  // The workspace switch is looked at on each request, without keeping the answer: turning it off
  // cuts the next one (ADR 0281). It goes after the key, so whoever does not bring one that holds
  // does not find out whether the door is on.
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
  // A batch would put many calls in one request. The protocol no longer has them.
  if (Array.isArray(message)) {
    return malformed(
      ProtocolErrorCode.InvalidRequest,
      "Batches are not accepted: send one message per request",
    );
  }

  const handler = createMcpHandler(() => serverFor(request, entry, deps), {
    // Without notices from the server to the agent there is no reason to leave a connection open.
    maxSubscriptions: 0,
    onerror: (error) => deps.logger.debug("agent.protocol_rejected", { error }),
  });
  return handler.fetch(request, { parsedBody: message });
}
