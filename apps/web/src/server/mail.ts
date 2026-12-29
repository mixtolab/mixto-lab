/**
 * The installation's mail sending, one per process, built from the configuration. Null if the
 * installation did not configure a mail server: whatever depends on mail asks first.
 */
import { createMailerFromConfig, type Mailer } from "@mixto/platform";
import { getConfig } from "./config";

const holder = globalThis as typeof globalThis & { __mixtoMailer?: Mailer | null };

export function getMailer(): Mailer | null {
  if (holder.__mixtoMailer === undefined)
    holder.__mixtoMailer = createMailerFromConfig(getConfig());
  return holder.__mixtoMailer;
}
