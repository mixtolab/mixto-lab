/**
 * El envío de correo contra un servidor de prueba que habla SMTP de verdad por la red local.
 * Los datos son inventados.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMailerFromConfig } from "../factory";
import { type FakeSmtpServer, startFakeSmtpServer } from "../testing/fake-smtp-server";
import { createSmtpMailer, type SmtpMailerOptions, smtpTransportOptions } from "./smtp";

let server: FakeSmtpServer;

beforeEach(async () => {
  server = await startFakeSmtpServer({ rejectRecipients: ["nadie@example.test"] });
});
afterEach(async () => {
  await server.close();
});

const options = (extra: Partial<SmtpMailerOptions> = {}): SmtpMailerOptions => ({
  host: server.host,
  port: server.port,
  security: "none",
  from: "avisos@example.test",
  timeoutMs: 2000,
  ...extra,
});

describe("correo por SMTP", () => {
  it("entrega un mensaje de texto con su asunto, remitente y destinatario", async () => {
    const mailer = createSmtpMailer(options());
    await mailer.send({
      to: "ana@example.test",
      subject: "Elige una contraseña nueva",
      text: "Hola, Ana.\n\nÁbrelo aquí: https://bi.example.test/reset-password/abc_DEF-123\n\n.punto al inicio",
      fromName: "Mixto Lab Prueba",
    });
    expect(server.messages).toHaveLength(1);
    const [mail] = server.messages;
    expect(mail?.envelopeFrom).toBe("avisos@example.test");
    expect(mail?.envelopeTo).toEqual(["ana@example.test"]);
    expect(mail?.subject).toBe("Elige una contraseña nueva");
    expect(mail?.headers.from).toBe("Mixto Lab Prueba <avisos@example.test>");
    expect(mail?.headers.to).toBe("ana@example.test");
    expect(mail?.headers["content-type"]).toMatch(/^text\/plain/);
    expect(mail?.text).toBe(
      "Hola, Ana.\n\nÁbrelo aquí: https://bi.example.test/reset-password/abc_DEF-123\n\n.punto al inicio",
    );
  });

  it("un enlace largo llega entero aunque el correo parta las líneas", async () => {
    const link = `https://bi.example.test/reset-password/${"aB3-_".repeat(30)}`;
    await createSmtpMailer(options()).send({
      to: "ana@example.test",
      subject: "Asunto",
      text: `Enlace:\n${link}\nFin, con acentos: áéíóú ñ`,
    });
    expect(server.messages[0]?.text).toContain(link);
  });

  it("si el servidor rechaza al destinatario, el envío falla", async () => {
    const mailer = createSmtpMailer(options());
    await expect(
      mailer.send({ to: "nadie@example.test", subject: "Asunto", text: "Texto" }),
    ).rejects.toThrow();
    expect(server.messages).toHaveLength(0);
  });

  it("si exige cifrado y el servidor no lo ofrece, no manda nada en claro", async () => {
    const mailer = createSmtpMailer(options({ security: "starttls" }));
    await expect(
      mailer.send({ to: "ana@example.test", subject: "Asunto", text: "Texto" }),
    ).rejects.toThrow();
    expect(server.messages).toHaveLength(0);
  });

  it("si nadie responde en el servidor, falla en vez de quedarse esperando", async () => {
    await server.close();
    const mailer = createSmtpMailer(options({ timeoutMs: 500 }));
    await expect(
      mailer.send({ to: "ana@example.test", subject: "Asunto", text: "Texto" }),
    ).rejects.toThrow();
  });

  it("no acepta un destinatario, un asunto o un nombre que partan una cabecera", async () => {
    const mailer = createSmtpMailer(options());
    const base = { to: "ana@example.test", subject: "Asunto", text: "Texto" };
    for (const to of [
      "ana@example.test, otra@example.test",
      "ana@example.test\r\nBcc: otra@example.test",
      "Ana <ana@example.test>",
      "sin-arroba",
      "",
    ]) {
      await expect(mailer.send({ ...base, to })).rejects.toMatchObject({
        code: "validation_failed",
      });
    }
    await expect(
      mailer.send({ ...base, subject: "Asunto\r\nBcc: otra@example.test" }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    await expect(mailer.send({ ...base, subject: "" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(
      mailer.send({ ...base, fromName: "Mixto Lab\nBcc: x@example.test" }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    expect(server.messages).toHaveLength(0);
    expect(() => createSmtpMailer(options({ from: "Avisos <avisos@example.test>" }))).toThrow();
  });
});

describe("regla de cifrado", () => {
  const base: SmtpMailerOptions = {
    host: "correo.example.test",
    port: 587,
    security: "starttls",
    from: "avisos@example.test",
  };

  it("starttls exige el cifrado al saludar y tls cifra desde el inicio", () => {
    expect(smtpTransportOptions(base)).toMatchObject({
      secure: false,
      requireTLS: true,
      ignoreTLS: false,
    });
    expect(smtpTransportOptions({ ...base, security: "tls" })).toMatchObject({
      secure: true,
      requireTLS: false,
      ignoreTLS: false,
    });
    expect(smtpTransportOptions({ ...base, security: "none" })).toMatchObject({
      secure: false,
      requireTLS: false,
      ignoreTLS: true,
    });
  });

  it("siempre comprueba el certificado y no deja leer archivos ni direcciones", () => {
    for (const security of ["starttls", "tls", "none"] as const) {
      expect(smtpTransportOptions({ ...base, security })).toMatchObject({
        tls: { rejectUnauthorized: true },
        disableFileAccess: true,
        disableUrlAccess: true,
      });
    }
  });

  it("el usuario y la contraseña van solo si la instalación los dio", () => {
    expect(smtpTransportOptions(base)).not.toHaveProperty("auth");
    expect(
      smtpTransportOptions({ ...base, auth: { user: "avisos", password: "clave-inventada" } }),
    ).toMatchObject({ auth: { user: "avisos", pass: "clave-inventada" } });
  });
});

describe("createMailerFromConfig", () => {
  const none = {
    SMTP_HOST: undefined,
    SMTP_PORT: 587,
    SMTP_SECURITY: "starttls" as const,
    SMTP_USER: undefined,
    SMTP_PASSWORD: undefined,
    MAIL_FROM: undefined,
  };

  it("sin servidor de correo configurado no hay envío", () => {
    expect(createMailerFromConfig(none)).toBeNull();
  });

  it("con servidor configurado arma el envío y manda", async () => {
    const mailer = createMailerFromConfig({
      ...none,
      SMTP_HOST: server.host,
      SMTP_PORT: server.port,
      SMTP_SECURITY: "none",
      MAIL_FROM: "avisos@example.test",
    });
    await mailer?.send({ to: "ana@example.test", subject: "Asunto", text: "Texto" });
    expect(server.messages).toHaveLength(1);
  });

  it("un servidor sin remitente no se acepta", () => {
    expect(() => createMailerFromConfig({ ...none, SMTP_HOST: "correo.example.test" })).toThrow(
      /MAIL_FROM/,
    );
  });
});
