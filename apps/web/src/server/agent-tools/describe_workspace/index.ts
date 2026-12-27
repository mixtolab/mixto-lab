import { AppError } from "@mixto/core";
import { workspace } from "@mixto/db";
import { defineTool } from "@mixto/tools";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { READ_LIMITS } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "describe_workspace",
    title: { es: "Ver el espacio de trabajo", en: "Describe the workspace" },
    description:
      "Returns the name of the workspace and how it writes things: interface language, number and date locale, time zone, currency and first day of the week. Call it first, so titles and labels match the workspace.",
    effect: "read_structure",
    permissions: ["page.view"],
    limits: READ_LIMITS,
    list: null,
  },
  input: z.strictObject({}),
  output: z.strictObject({
    name: z.string(),
    language: z.string(),
    /** Nulo: números y fechas se escriben como en `language`. */
    formatLocale: z.string().nullable(),
    timeZone: z.string(),
    currency: z.string(),
    /** 1 lunes ... 7 domingo (ISO 8601). */
    weekStart: z.int(),
  }),
  async run(_input, { actor, services }) {
    const [row] = await services.db
      .select({
        name: workspace.name,
        language: workspace.locale,
        formatLocale: workspace.formatLocale,
        timeZone: workspace.timezone,
        currency: workspace.currency,
        weekStart: workspace.weekStart,
      })
      .from(workspace)
      .where(and(eq(workspace.id, actor.workspaceId), isNull(workspace.deletedAt)));
    if (!row) throw new AppError("not_found", "Workspace not found");
    return { output: row };
  },
});
