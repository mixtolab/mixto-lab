/**
 * El envío de correo de la instalación, uno por proceso, armado desde la configuración. Nulo si
 * la instalación no configuró un servidor de correo: lo que dependa del correo pregunta primero.
 */
import { createMailerFromConfig, type Mailer } from "@mixto/platform";
import { getConfig } from "./config";

const holder = globalThis as typeof globalThis & { __mixtoMailer?: Mailer | null };

export function getMailer(): Mailer | null {
  if (holder.__mixtoMailer === undefined)
    holder.__mixtoMailer = createMailerFromConfig(getConfig());
  return holder.__mixtoMailer;
}
