/**
 * Correo por SMTP, el protocolo que habla cualquier servidor de correo. La instalación dice a
 * qué servidor se le entrega; el producto no supone ninguno.
 *
 * - `starttls` (por defecto) y `tls` exigen cifrado y un certificado válido. Si el servidor no
 *   ofrece cifrado, el mensaje no sale: nunca se baja a texto en claro por cuenta propia.
 * - `none` manda en claro. Es para un servidor de la propia red; la configuración no deja
 *   mandar usuario y contraseña así.
 */
import { AppError, type SmtpSecurity } from "@mixto/core";
import nodemailer from "nodemailer";
import type { Mailer, MailMessage } from "./types";

export interface SmtpMailerOptions {
  host: string;
  port: number;
  security: SmtpSecurity;
  /** Dirección que firma los correos. */
  from: string;
  auth?: { user: string; password: string };
  /** Tope de cada paso (conectar, saludar, esperar respuesta). Por defecto, 15 segundos. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/** Lo que se le pasa a la librería. Va aparte para poder probar la regla de cifrado sin red. */
export function smtpTransportOptions(options: SmtpMailerOptions) {
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    host: options.host,
    port: options.port,
    // `tls`: cifrado desde el primer byte. `starttls`: se pide al saludar y es obligatorio.
    secure: options.security === "tls",
    requireTLS: options.security === "starttls",
    ignoreTLS: options.security === "none",
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" as const },
    ...(options.auth ? { auth: { user: options.auth.user, pass: options.auth.password } } : {}),
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    // Un mensaje nunca lee archivos del servidor ni baja direcciones para adjuntarlos.
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/** Saltos de línea y parecidos: en una cabecera permitirían colar otra. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Una sola dirección, sin nombre, sin lista y sin nada que parta una cabecera. */
function isSingleAddress(value: string): boolean {
  return /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+$/.test(value) && value.length <= 320;
}

function invalid(field: string): AppError {
  return new AppError("validation_failed", `Invalid mail ${field}`, { details: { field } });
}

export function createSmtpMailer(options: SmtpMailerOptions): Mailer {
  if (!isSingleAddress(options.from)) throw invalid("from");
  const transport = nodemailer.createTransport(smtpTransportOptions(options));
  return {
    async send(message: MailMessage): Promise<void> {
      if (!isSingleAddress(message.to)) throw invalid("to");
      if (message.subject === "" || hasControlCharacter(message.subject)) throw invalid("subject");
      const fromName = message.fromName?.trim();
      if (fromName !== undefined && hasControlCharacter(fromName)) throw invalid("fromName");
      const result = await transport.sendMail({
        from: fromName ? { name: fromName, address: options.from } : options.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
      });
      // El servidor puede aceptar la conversación y rechazar al destinatario.
      if (!result.accepted.includes(message.to)) {
        throw new AppError("internal", "The mail server did not accept the recipient");
      }
    },
  };
}
