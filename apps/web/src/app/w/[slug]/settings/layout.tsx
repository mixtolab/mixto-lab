import type { ReactNode } from "react";
import { settingsHref, settingsLinks } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";
import { getSignInProviders } from "@/server/auth/instance";
import { getDb } from "@/server/db";
import { settingsValues } from "@/server/settings-values";
import { SettingsFrame } from "./settings-frame";

/**
 * Everything that can be set, in one place (ADR 0382): what belongs to the person, which everybody
 * has, and what belongs to the workspace, which goes by the permission of each section.
 */
export default async function SettingsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const ctx = await getWorkspaceContext(slug);
  const { person, workspace } = settingsLinks(ctx.workspace.slug, ctx.allowed);
  const sections = workspace.map((link) => link.id);
  const [values, providers] = await Promise.all([
    settingsValues(getDb(), ctx, sections),
    sections.includes("sign-in") ? getSignInProviders() : [],
  ]);
  return (
    <SettingsFrame
      base={settingsHref(ctx.workspace.slug)}
      groups={[
        { id: "person", name: ctx.viewer.name || ctx.viewer.email, links: person },
        ...(workspace.length > 0
          ? [{ id: "workspace" as const, name: ctx.workspace.name, links: workspace }]
          : []),
      ]}
      values={values}
      signInWith={providers.map(({ id, kind, name }) => ({ id, kind, name }))}
    >
      {children}
    </SettingsFrame>
  );
}
