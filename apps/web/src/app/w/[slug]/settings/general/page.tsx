import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { getWorkspaceContext } from "@/server/access";
import { updateGeneralAction } from "../actions";
import { GeneralForm } from "./general-form";

export default async function GeneralSettings({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("settings")]);
  if (!ctx.allowed("workspace.configure"))
    return <Forbidden ctx={ctx} permission="workspace.configure" />;
  const w = ctx.workspace;
  return (
    <section className="flex flex-col gap-4">
      <p className="text-body text-muted-foreground">{t("general.intro")}</p>
      <GeneralForm
        action={updateGeneralAction.bind(null, w.slug)}
        initial={{
          name: w.name,
          slug: w.slug,
          timezone: w.timezone,
          locale: w.locale,
          formatLocale: w.formatLocale ?? "",
          currency: w.currency,
          weekStart: w.weekStart,
        }}
      />
    </section>
  );
}
