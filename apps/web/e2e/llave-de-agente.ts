import { actorFromMember, OWNER_ROLE } from "@mixto/core";
import { member, session } from "@mixto/db";
import { eq, sql } from "drizzle-orm";
import { createAgentKey } from "../src/server/auth/agent-grants";
import { withDatabase } from "./db";
import type { FlowsInstance } from "./env";

/** Una llave de quien hizo el primer arranque. Todavía no hay pantalla para crearla (tarea 13). */
export const crearLlaveDeAgente = (instance: FlowsInstance) =>
  withDatabase(async (db) => {
    const [owner] = await db.select().from(member);
    const [current] = await db
      .update(session)
      .set({ identifiedAt: sql`now()` })
      .where(eq(session.userId, owner?.userId ?? ""))
      .returning({ id: session.id, token: session.token });
    if (!owner || !current) throw new Error("the first start left no owner session");
    const { userId, workspaceId } = owner;
    const actor = actorFromMember({ userId, workspaceId, role: OWNER_ROLE });
    const { key, grant } = await createAgentKey(db, actor, {
      workspaceId,
      session: { sessionId: current.id, sessionToken: current.token },
      name: "Asistente del recorrido",
      scope: "drafts",
    });
    return { key, revoke: { actor, workspaceId, grantId: grant.id } };
  }, instance);
