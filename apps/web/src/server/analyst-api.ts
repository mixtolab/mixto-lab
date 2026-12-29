/** The route side of the analyst (ADR 0300): what it needs from the running app. */
import { piEngine } from "@mixto/agent/pi";
import { ANALYST_QUESTION_MAX_LENGTH, AppError } from "@mixto/core";
import { workspace } from "@mixto/db";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getLocale, getTranslations } from "next-intl/server";
import { z } from "zod";
import { dataLocale } from "@/lib/format";
import { askAnalyst } from "./analyst";
import { type ApiContext, NO_STORE, readBody } from "./api";
import { addressOfRequest, getSecurityLog } from "./auth/instance";
import { requestInfoFrom } from "./auth/security-log";
import { getConfig } from "./config";
import { getDb } from "./db";
import { getPageDeps } from "./page-api";
import { pageDataRequestSchema } from "./page-data";
import { getQueryRunDeps } from "./query-run-deps";
import { getSecretBox } from "./secrets";

/** The same request the page makes for its data, plus the question. */
const analystRequestSchema = pageDataRequestSchema.extend({
  question: z.string().min(1).max(ANALYST_QUESTION_MAX_LENGTH).optional(),
});

export async function serveAnalyst(
  request: Request,
  ctx: ApiContext,
  pageId: string,
): Promise<Response> {
  const body = await readBody(request, analystRequestSchema);
  const [space] = await getDb()
    .select({
      locale: workspace.locale,
      formatLocale: workspace.formatLocale,
      timezone: workspace.timezone,
      currency: workspace.currency,
    })
    .from(workspace)
    .where(eq(workspace.id, ctx.workspaceId));
  if (space === undefined) throw new AppError("not_found", "The workspace does not exist");
  const info = requestInfoFrom(request, addressOfRequest);
  const answer = await askAnalyst(
    {
      page: getPageDeps(),
      query: getQueryRunDeps(),
      box: getSecretBox(),
      engineFor: (choice) => piEngine(choice),
      parallel: getConfig().QUERY_MAX_PER_PERSON,
      registerDenied: (error) =>
        getSecurityLog().registerDenied(error, {
          ...info,
          via: "api",
          userId: ctx.actor.userId,
          workspaceId: ctx.workspaceId,
        }),
      environment: {
        locale: dataLocale(space),
        timeZone: space.timezone,
        currency: space.currency,
      },
      screen: async () => {
        const [locale, reasons] = await Promise.all([
          getLocale(),
          getTranslations("format.reasons"),
        ]);
        return {
          language: locale,
          reasonText: (reason) => reasons(reason),
        };
      },
    },
    ctx.actor,
    { workspaceId: ctx.workspaceId, pageId },
    {
      data: {
        versionId: body.versionId,
        widgets: body.widgets,
        variables: body.variables,
        strict: true,
      },
      question: body.question,
    },
  );
  return NextResponse.json(answer, { headers: NO_STORE });
}
