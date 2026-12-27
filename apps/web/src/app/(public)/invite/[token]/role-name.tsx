"use client";

import { useMessages, useTranslations } from "next-intl";

/** "Te invitaron como {rol} con el correo {correo}", con el rol en el idioma de la pantalla. */
export function RoleName({ role, email }: { role: string; email: string }) {
  const t = useTranslations();
  const known = useMessages().roles;
  const name = Object.hasOwn(known, role) ? t(`roles.${role as keyof typeof known}`) : role;
  return <>{t("invite.intro", { role: name, email })}</>;
}
