"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { LogOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { SIGN_OUT_FORM_ID } from "./constants";
import { menuItem } from "./menu-parts";

/**
 * Sign out, inside the account menu. It submits the sign-out form the shell leaves outside the menu
 * (`SIGN_OUT_FORM_ID`): it is a normal submission, not an action, because the response has to carry
 * `Clear-Site-Data` (ADR 0058).
 */
export function SignOutItem() {
  const t = useTranslations("auth");
  return (
    <Menu.Item
      className={menuItem}
      onSelect={() => {
        const form = document.getElementById(SIGN_OUT_FORM_ID);
        if (form instanceof HTMLFormElement) form.requestSubmit();
      }}
    >
      <LogOut aria-hidden className="size-4" />
      <span className="flex-1">{t("signOut")}</span>
    </Menu.Item>
  );
}
