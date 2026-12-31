import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { SamplePanel } from "@/components/home/sample-panel";
import { PageHeader } from "@/components/page-header";
import { NewPageForm } from "@/components/pages/new-page-form";
import { getWorkspaceContext } from "@/server/access";
import { getConnectorRegistry } from "@/server/connectors";
import { getDb } from "@/server/db";
import { sampleConnectorId } from "@/server/sample/connector";
import { findSample } from "@/server/sample/find";

/**
 * Create a page: its name and its address. The rest is built in the editor. The page with sample data
 * is also asked for here, at any time, until the workspace has it (ADR 0370).
 */
export default async function NewPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("pages.new")]);
  if (!ctx.allowed("page.edit")) return <Forbidden ctx={ctx} permission="page.edit" />;
  const canCreateSample =
    ctx.allowed("connection.manage") &&
    ctx.allowed("query.edit") &&
    sampleConnectorId(getConnectorRegistry()) !== undefined;
  const sample = canCreateSample ? await findSample(getDb(), ctx.workspace.id) : null;
  const offersSample = canCreateSample && (sample === null || sample.pageSlug === null);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("title")} subtitle={t("intro")} />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,36rem)_minmax(0,22rem)]">
        <NewPageForm slug={ctx.workspace.slug} />
        {offersSample ? (
          <SamplePanel slug={ctx.workspace.slug} again={sample !== null} secondary />
        ) : null}
      </div>
    </div>
  );
}
