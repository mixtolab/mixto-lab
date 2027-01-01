"use client";

import { useMessages, useTranslations } from "next-intl";

/** As what the person comes in and what they can do. A role of their own says only its name. */
export function RoleIntro({ role }: { role: string }) {
  const t = useTranslations("invite");
  const known = useMessages().invite.as;
  return (
    <>
      {Object.hasOwn(known, role) ? t(`as.${role as keyof typeof known}`) : t("asOther", { role })}
    </>
  );
}
