import { z } from "zod";
import { comparisonRuleDto, newComparisonRuleInput } from "@/lib/comparison-rule-api";
import { handleApi, readBody, respond } from "@/server/api";
import { comparisonRuleDtoOf, getComparisonRuleDeps } from "@/server/comparison-rule-api";
import { createComparisonRule, listComparisonRules } from "@/server/comparison-rules";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** The comparison rules of the workspace. */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const rules = await listComparisonRules(getComparisonRuleDeps(), ctx.actor, ctx.workspaceId);
    return respond(z.array(comparisonRuleDto), rules.map(comparisonRuleDtoOf));
  });
}

/** Creates a rule. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, newComparisonRuleInput);
    const rule = await createComparisonRule(getComparisonRuleDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
    });
    return respond(comparisonRuleDto, comparisonRuleDtoOf(rule), 201);
  });
}
