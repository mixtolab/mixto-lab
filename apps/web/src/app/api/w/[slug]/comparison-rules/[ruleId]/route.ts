import { NextResponse } from "next/server";
import { comparisonRuleChangeInput, comparisonRuleDto } from "@/lib/comparison-rule-api";
import { deleteInput } from "@/lib/dataset-api";
import { handleApi, NO_STORE, readBody, readOptionalBody, respond } from "@/server/api";
import { comparisonRuleDtoOf, getComparisonRuleDeps } from "@/server/comparison-rule-api";
import {
  deleteComparisonRule,
  getComparisonRule,
  updateComparisonRule,
} from "@/server/comparison-rules";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; ruleId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { slug, ruleId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const target = { workspaceId: ctx.workspaceId, ruleId };
    const rule = await getComparisonRule(getComparisonRuleDeps(), ctx.actor, target);
    return respond(comparisonRuleDto, comparisonRuleDtoOf(rule));
  });
}

/** Changes how it aligns. The name does not change: it is what pages name it by. */
export async function PATCH(request: Request, { params }: Params) {
  const { slug, ruleId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, comparisonRuleChangeInput);
    const rule = await updateComparisonRule(getComparisonRuleDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      ruleId,
    });
    return respond(comparisonRuleDto, comparisonRuleDtoOf(rule));
  });
}

/** Deletes the rule. If a page names it, it has to be confirmed: `{"confirm": true}`. */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, ruleId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { confirm } = await readOptionalBody(request, deleteInput, {});
    await deleteComparisonRule(getComparisonRuleDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      ruleId,
      confirm: confirm === true,
    });
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  });
}
