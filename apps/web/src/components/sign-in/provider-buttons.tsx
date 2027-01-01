"use client";

import { useTranslations } from "next-intl";
import { OIDC_START_PATH } from "@/server/auth/paths";
import type { ProviderKind } from "@/server/auth/provider-kinds";
import { ProviderMark } from "./provider-mark";

export interface ProviderChoice {
  id: string;
  kind: ProviderKind;
  name: string | null;
}

/**
 * One button for each provider one can sign in with, and under them what separates them from the
 * email. It is a normal submission to a route, not an action: it works the same with the page ready,
 * before its scripts load and without JavaScript, and the response carries `Refresh` (ADR 0058).
 */
export function ProviderButtons({
  providers,
  fields,
  last = null,
  or,
}: {
  providers: readonly ProviderChoice[];
  /** What for, and where to return. */
  fields: Readonly<Record<string, string>>;
  /** The one this browser signed in with the last time. */
  last?: string | null;
  /** What goes below, before what is filled in by hand. */
  or: string;
}) {
  const t = useTranslations("auth.signIn");
  if (providers.length === 0) return null;
  return (
    <>
      <form method="post" action={OIDC_START_PATH} className="flex flex-col gap-2">
        {Object.entries(fields).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {providers.map(({ id, kind, name }) => (
          <button
            key={id}
            type="submit"
            name="provider"
            value={id}
            className="flex min-h-10 w-full items-center gap-3 rounded-theme border border-input-border bg-background px-3 py-1.5 text-left text-body font-emphasis motion-colors hover:bg-accent hover:text-accent-foreground max-md:min-h-touch"
          >
            <ProviderMark kind={kind} />
            <span className="min-w-0 wrap-anywhere">
              {name ? t("withProvider", { name }) : t("withProviderGeneric")}
            </span>
            {last === id ? (
              <span className="ml-auto shrink-0 text-caption font-regular text-muted-foreground">
                {t("lastTime")}
              </span>
            ) : null}
          </button>
        ))}
      </form>
      <p className="flex items-center gap-3 text-caption text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        {or}
      </p>
    </>
  );
}

/** With which account of a provider the person arrived. */
export function ArrivedAs({
  kind,
  title,
  detail,
  children,
}: {
  kind: ProviderKind;
  title: string;
  detail?: string | undefined;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-theme border px-3 py-2 text-body">
      <ProviderMark kind={kind} />
      <span className="min-w-0 flex-1 wrap-anywhere">
        {title}
        {detail ? <span className="block text-caption text-muted-foreground">{detail}</span> : null}
      </span>
      {children}
    </div>
  );
}
