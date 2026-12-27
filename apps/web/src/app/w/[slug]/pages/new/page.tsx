import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/page-header";
import { NewPageForm } from "@/components/pages/new-page-form";
import { getWorkspaceContext } from "@/server/access";

/** Crear una página: su nombre y su dirección. Lo demás se arma en el editor. */
export default async function NewPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("pages.new")]);
  if (!ctx.allowed("page.edit")) return <Forbidden ctx={ctx} permission="page.edit" />;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("title")} subtitle={t("intro")} />
      <div className="w-full max-w-xl">
        <NewPageForm slug={ctx.workspace.slug} />
      </div>
    </div>
  );
}
