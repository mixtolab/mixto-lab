"use client";

import { useMessages, useTranslations } from "next-intl";

/** "You were invited as {role} with the email {email}", with the role in the screen language. */
export function RoleName({ role, email }: { role: string; email: string }) {
  const t = useTranslations();
  const known = useMessages().roles;
  const name = Object.hasOwn(known, role) ? t(`roles.${role as keyof typeof known}`) : role;
  return <>{t("invite.intro", { role: name, email })}</>;
}
