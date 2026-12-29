/**
 * Mail over SMTP, the protocol any mail server speaks. The installation says which server it is
 * delivered to; the product assumes none.
 *
 * - `starttls` (by default) and `tls` require encryption and a valid certificate. If the server
 *   does not offer encryption, the message does not go out: it never drops to plain text on its
 *   own.
 * - `none` sends in the clear. It is for a server on one's own network; the configuration does not
 *   allow sending a user and password this way.
 */
import { AppError, type SmtpSecurity } from "@mixto/core";
import nodemailer from "nodemailer";
import type { Mailer, MailMessage } from "./types";

export interface SmtpMailerOptions {
  host: string;
  port: number;
  security: SmtpSecurity;
  /** Address that signs the emails. */
  from: string;
  auth?: { user: string; password: string };
  /** Cap for each step (connecting, greeting, waiting for an answer). By default, 15 seconds. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * What is passed to the library. It goes separately so the encryption rule can be tested without a
 * network.
 */
export function smtpTransportOptions(options: SmtpMailerOptions) {
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    host: options.host,
    port: options.port,
    // `tls`: encrypted from the first byte. `starttls`: it is asked for on greeting and is
    // mandatory.
    secure: options.security === "tls",
    requireTLS: options.security === "starttls",
    ignoreTLS: options.security === "none",
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" as const },
    ...(options.auth ? { auth: { user: options.auth.user, pass: options.auth.password } } : {}),
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    // A message never reads files from the server or downloads addresses to attach them.
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/** Line breaks and the like: in a header they would let another one slip in. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** A single address, without a name, without a list and with nothing that splits a header. */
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
      // The server may accept the conversation and reject the recipient.
      if (!result.accepted.includes(message.to)) {
        throw new AppError("internal", "The mail server did not accept the recipient");
      }
    },
  };
}
