import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { AccountIcon } from "@/app/account/account-forms";
import { Forbidden } from "@/components/forbidden";
import {
  SettingsGroup,
  SettingsList,
  SettingsRow,
  SettingsSection,
} from "@/components/settings/section";
import { settingsHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";
import { inDesktopApp } from "@/server/auth/instance";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { listProviderSettings } from "@/server/sign-in-settings";
import {
  removeSignInProviderAction,
  saveSignInProviderAction,
  turnSignInProviderAction,
} from "../actions";
import { OnMark, ProviderSetupRow } from "./provider-setup";

/** What people sign in with, and who can (ADR 0383). It belongs to the installation. */
export default async function SignInSettings({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.signIn"),
  ]);
  if (!ctx.allowed("workspace.own")) return <Forbidden ctx={ctx} permission="workspace.own" />;
  const providers = await listProviderSettings(getDb(), getConfig());
  const desktop = inDesktopApp();
  return (
    <SettingsSection title={t("title")} intro={t(desktop ? "introDesktop" : "intro")}>
      <SettingsList label={t("title")}>
        <SettingsRow icon={<AccountIcon name="mail" />} name={t("password")}>
          <OnMark>{t("always")}</OnMark>
        </SettingsRow>
        {providers.map((provider) => (
          <ProviderSetupRow
            key={provider.kind}
            provider={provider}
            desktop={desktop}
            save={saveSignInProviderAction.bind(null, ctx.workspace.slug, provider.kind)}
            turn={turnSignInProviderAction.bind(null, ctx.workspace.slug, provider.kind)}
            remove={removeSignInProviderAction.bind(null, ctx.workspace.slug, provider.kind)}
          />
        ))}
      </SettingsList>
      {desktop ? null : (
        <SettingsGroup title={t("who")}>
          <p className="text-body">
            {t("whoBody")}{" "}
            <Link
              href={settingsHref(ctx.workspace.slug, "members")}
              className="text-primary underline underline-offset-2"
            >
              {t("invite")}
            </Link>
          </p>
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}
