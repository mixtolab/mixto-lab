"use client";

import { ArrowLeft, ChevronRight, Mail } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { Initial } from "@/components/shell/menu-parts";
import type { ProviderChoice } from "@/components/sign-in/provider-buttons";
import { ProviderMark } from "@/components/sign-in/provider-mark";
import type { SettingsLink } from "@/lib/nav";

export interface SettingsGroupOfLinks {
  id: "person" | "workspace";
  /** The name of whoever it belongs to: it is what tells one group from the other. */
  name: string;
  links: SettingsLink[];
}

/**
 * The frame of Settings (ADR 0382). On a computer and on a tablet, the sections stay at the side of
 * the one that is open. On a phone the list is the first screen, each section takes the whole
 * screen and «Ajustes» goes back to the list. What opens from inside a section (a catalog) takes
 * all the width and has its own way back. The list does not take part in the entrance of the
 * screen: on changing section it stays and only the content is new (ADR 0305).
 */
export function SettingsFrame({
  base,
  groups,
  values,
  signInWith = [],
  children,
}: {
  base: string;
  groups: SettingsGroupOfLinks[];
  /** What each section says of today beside its name. */
  values: Partial<Record<SettingsLink["id"], string>>;
  /** The providers that are on: that section says them with their marks. */
  signInWith?: readonly ProviderChoice[];
  children: ReactNode;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const pathname = usePathname();
  const id = useId();
  const index = pathname === base;
  const links = groups.flatMap((group) => group.links);
  // The list on its own opens the first section beside it, where there is room for both.
  const current = index ? links[0] : links.find((link) => pathname === link.href);
  if (!index && links.some((link) => pathname.startsWith(`${link.href}/`))) return children;
  return (
    <div className="flex flex-col gap-5">
      <h1 className={`text-title font-strong ${index ? "" : "max-md:sr-only"}`}>
        {t("settings.title")}
      </h1>
      <div className="md:grid md:grid-cols-[11.5rem_minmax(0,1fr)] md:items-start md:gap-6 lg:grid-cols-[14.5rem_minmax(0,1fr)] lg:gap-10">
        <nav
          aria-label={t("settings.sections")}
          className={`flex-col gap-7 md:sticky md:top-[calc(var(--mx-sticky-top,0px)+1.75rem)] md:flex md:gap-5 ${index ? "flex" : "hidden"}`}
        >
          {groups.map((group) => (
            <div key={group.id}>
              <p
                id={`${id}-${group.id}`}
                className="flex items-center gap-2 px-1 pb-2 text-body font-strong md:px-2 md:pb-1.5"
              >
                <Initial text={group.name} small person={group.id === "person"} />
                <span className="min-w-0 truncate">{group.name}</span>
              </p>
              <ul
                aria-labelledby={`${id}-${group.id}`}
                className="flex flex-col max-md:divide-y max-md:border-y md:gap-0.5"
              >
                {group.links.map((link) => {
                  const active = link === current;
                  const value = values[link.id];
                  return (
                    <li key={link.id}>
                      <Link
                        href={link.href}
                        aria-current={active ? "page" : undefined}
                        className={`flex min-h-12 items-center gap-2 pr-1 pl-10 text-body motion-colors md:min-h-8 md:rounded-theme md:pr-2 md:pl-3 md:hover:bg-accent md:hover:text-accent-foreground lg:pl-10 ${
                          active ? "md:bg-accent md:font-emphasis md:text-accent-foreground" : ""
                        }`}
                      >
                        <span className="min-w-0 flex-1 wrap-anywhere">{t(link.title)}</span>
                        {value === undefined ? null : (
                          <span className="shrink-0 text-support font-regular text-muted-foreground md:text-caption">
                            {value}
                          </span>
                        )}
                        {link.id === "sign-in" ? (
                          <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                            <Mail aria-hidden className="size-4" />
                            {signInWith.map(({ id: provider, kind, name }) => (
                              <span key={provider}>
                                <ProviderMark kind={kind} />
                                <span className="sr-only">
                                  {` ${name ?? t("account.signIn.provider")}`}
                                </span>
                              </span>
                            ))}
                          </span>
                        ) : null}
                        {link.id === "preferences" ? (
                          <span className="shrink-0 text-support text-muted-foreground md:hidden">
                            {t(`locale.${locale}`)}
                          </span>
                        ) : null}
                        <ChevronRight
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground md:hidden"
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className={`min-w-0 ${index ? "max-md:hidden" : ""}`}>
          {index ? null : (
            <Link
              href={base}
              className="mb-2 inline-flex min-h-touch items-center gap-1.5 text-body text-muted-foreground hover:underline md:hidden"
            >
              <ArrowLeft aria-hidden className="size-4" />
              {t("settings.title")}
            </Link>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}
