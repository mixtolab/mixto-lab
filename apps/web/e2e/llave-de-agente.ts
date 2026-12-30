import { actorFromMember, OWNER_ROLE } from "@mixto/core";
import { member, saveAgentSettings, session } from "@mixto/db";
import { eq, sql } from "drizzle-orm";
import { createAgentKey } from "../src/server/auth/agent-grants";
import { withDatabase } from "./db";
import type { FlowsInstance } from "./env";

/**
 * A key of whoever did the first start, without going through its screen (which `agent-keys.spec.ts`
 * walks). The door is born switched off in each workspace (ADR 0281): by default it is turned on;
 * with `{ encender: false }` it is left as it was born, for the walkthrough that turns it on from
 * the screen.
 */
export const crearLlaveDeAgente = (
  instance: FlowsInstance,
  { encender = true }: { encender?: boolean } = {},
) =>
  withDatabase(async (db) => {
    const [owner] = await db.select().from(member);
    const [current] = await db
      .update(session)
      .set({ identifiedAt: sql`now()` })
      .where(eq(session.userId, owner?.userId ?? ""))
      .returning({ id: session.id, token: session.token });
    if (!owner || !current) throw new Error("the first start left no owner session");
    const { userId, workspaceId } = owner;
    if (encender) {
      await saveAgentSettings(db, {
        workspaceId,
        userId,
        settings: { enabled: true, callsPerDay: null, retentionDays: null },
      });
    }
    const actor = actorFromMember({ userId, workspaceId, role: OWNER_ROLE });
    const { key, grant } = await createAgentKey(db, actor, {
      workspaceId,
      session: { sessionId: current.id, sessionToken: current.token },
      name: "Asistente del recorrido",
      scope: "drafts",
    });
    return { key, revoke: { actor, workspaceId, grantId: grant.id } };
  }, instance);
