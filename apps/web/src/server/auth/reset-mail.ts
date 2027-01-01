/**
 * The password recovery emails. The text comes from the language keys, in the person's language,
 * and goes as plain text: no images or colors to maintain.
 */
import type { MailMessage } from "@mixto/platform";
import { createTranslator } from "next-intl";
import { pickLocale } from "@/i18n/locales";
import { loadMessages } from "@/i18n/messages";
import { PASSWORD_RESET_TTL_MS } from "./policy";

interface Recipient {
  to: string;
  name: string;
  /** Language of the account or of its workspace. Without any, the first of the language list. */
  locale: string | null;
}

async function translator(locale: string | null) {
  const picked = pickLocale({ user: locale });
  const messages = await loadMessages(picked);
  return {
    t: createTranslator({ locale: picked, messages, namespace: "mail" }),
    app: messages.app.name,
  };
}

/** The email with the link to choose a new password. */
export async function renderResetMail(
  mail: Recipient & { link: string },
  appUrl: string,
): Promise<MailMessage> {
  const { t, app } = await translator(mail.locale);
  const minutes = Math.round(PASSWORD_RESET_TTL_MS / 60_000);
  return {
    to: mail.to,
    fromName: app,
    subject: t("passwordReset.subject", { app }),
    text: t("passwordReset.body", { app, name: mail.name, link: mail.link, minutes, url: appUrl }),
  };
}

/** What to say of a password by where it came from: a link, the account or the first one it has. */
const CHANGED_MAILS = {
  link: "passwordChanged",
  account: "passwordChangedFromAccount",
  created: "passwordCreated",
} as const;

/**
 * The notice that the password changed, so that the person finds out if it was not them. `via` says
 * by where: with a link (all sessions were closed) or from the account screen (the others were
 * closed).
 */
export async function renderPasswordChangedMail(
  mail: Recipient,
  appUrl: string,
  via: keyof typeof CHANGED_MAILS = "link",
): Promise<MailMessage> {
  const { t, app } = await translator(mail.locale);
  const key = CHANGED_MAILS[via];
  return {
    to: mail.to,
    fromName: app,
    subject: t(`${key}.subject`, { app }),
    text: t(`${key}.body`, { app, name: mail.name, url: appUrl }),
  };
}
