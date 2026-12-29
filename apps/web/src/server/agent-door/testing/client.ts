/**
 * Un agente de prueba: una llave de verdad de una persona, y sus llamadas a la puerta tal como
 * llegan de afuera. Lo que se mira es el texto de la respuesta: es todo lo que el agente recibe.
 */
import type { Actor } from "@mixto/core";
import { type Database, saveAgentSettings, session } from "@mixto/db";
import type { ToolScope } from "@mixto/tools";
import { eq, sql } from "drizzle-orm";
import { createAgentKey } from "../../auth/agent-grants";
import { openSession } from "../../test-helpers";
import { type AgentDoorDeps, handleAgentDoor } from "../door";

export const ORIGIN = "http://mixto.test";

export interface AgentReply<Data> {
  readonly ok: boolean;
  readonly data: Data;
  readonly cut: { readonly shown: number; readonly total: number | null } | null;
  readonly error?: {
    readonly code: string;
    readonly reason: string;
    readonly message: string;
    readonly hint?: string;
  };
  /** La respuesta tal como sale. */
  readonly text: string;
}

export interface TestAgent<Data> {
  readonly actor: Actor;
  offered(): Promise<string[]>;
  call(name: string, args?: object): Promise<AgentReply<Data>>;
}

/** El agente de `actor`, con una llave de ese ámbito. */
export async function connectAgent<Data>(
  deps: AgentDoorDeps,
  db: Database,
  actor: Actor,
  scope: ToolScope,
): Promise<TestAgent<Data>> {
  // La puerta nace apagada en cada espacio (ADR 0281): un agente de prueba la enciende antes.
  await saveAgentSettings(db, {
    workspaceId: actor.workspaceId,
    userId: actor.userId,
    settings: { enabled: true, callsPerDay: null, retentionDays: null },
  });
  const sessionToken = await openSession(db, actor.userId);
  const [row] = await db
    .update(session)
    .set({ identifiedAt: sql`now()` })
    .where(eq(session.token, sessionToken))
    .returning({ id: session.id });
  if (!row) throw new Error("the session was not opened");
  const { key } = await createAgentKey(db, actor, {
    workspaceId: actor.workspaceId,
    session: { sessionId: row.id, sessionToken },
    name: "Asistente del huerto",
    scope,
  });
  const send = async (method: string, params: object = {}) => {
    const response = await handleAgentDoor(
      new Request(`${ORIGIN}/api/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      deps,
    );
    const text = await response.text();
    // La respuesta puede venir como JSON o como un evento con el JSON adentro.
    const json = text.startsWith("{") ? text : (text.match(/^data: (.*)$/m)?.[1] ?? text);
    return JSON.parse(json).result;
  };
  return {
    actor,
    async offered() {
      const { tools } = await send("tools/list");
      return (tools as { name: string }[]).map((tool) => tool.name).sort();
    },
    async call(name, args = {}) {
      const result = await send("tools/call", { name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { ...JSON.parse(text), text };
    },
  };
}
