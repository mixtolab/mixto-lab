/**
 * Los correos de la recuperación salen de las claves de idioma, en el idioma de la persona, y
 * llevan lo que ella necesita: su nombre, el enlace y cuánto dura. Los datos son inventados.
 */
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { clientAddress } from "./address";
import { renderPasswordChangedMail, renderResetMail } from "./reset-mail";

const APP_URL = "https://bi.example.test";
const LINK = `${APP_URL}/reset-password/${"a".repeat(43)}`;
const person = { to: "persona@example.test", name: "Persona De Prueba" };

describe("correo con el enlace", () => {
  it("va en el idioma de la persona, con su nombre, el enlace entero y los 30 minutos", async () => {
    const inSpanish = await renderResetMail({ ...person, locale: "es", link: LINK }, APP_URL);
    const inEnglish = await renderResetMail({ ...person, locale: "en", link: LINK }, APP_URL);

    expect(inSpanish.to).toBe(person.to);
    expect(inSpanish.fromName).toBe(es.app.name);
    expect(inEnglish.fromName).toBe(en.app.name);
    expect(inSpanish.subject).not.toBe(inEnglish.subject);
    expect(inSpanish.text).not.toBe(inEnglish.text);
    for (const mail of [inSpanish, inEnglish]) {
      expect(mail.text).toContain(person.name);
      expect(mail.text).toContain(LINK);
      expect(mail.text).toContain("30");
      expect(mail.text).toContain(APP_URL);
      // Ninguna llave sin llenar: todo lo que el texto pide, se le pasó.
      expect(`${mail.subject}${mail.text}`).not.toMatch(/[{}]/);
    }
  });

  it("sin idioma, o con uno que la instalación no tiene, usa el primero de la lista", async () => {
    const byDefault = await renderResetMail({ ...person, locale: null, link: LINK }, APP_URL);
    const unknown = await renderResetMail({ ...person, locale: "xx", link: LINK }, APP_URL);
    expect(unknown.subject).toBe(byDefault.subject);
    expect(unknown.text).toBe(byDefault.text);
  });

  it("un nombre con llaves o saltos no rompe el texto ni el asunto", async () => {
    const mail = await renderResetMail(
      { ...person, name: "{link} 'x'\r\nBcc: otra@example.test", locale: "es", link: LINK },
      APP_URL,
    );
    expect(mail.subject).not.toContain("\n");
    expect(mail.subject).not.toContain("otra@example.test");
    expect(mail.text).toContain("{link} 'x'");
  });
});

describe("aviso de que la contraseña cambió", () => {
  it("nombra a la persona y la instalación, y no lleva ningún enlace para cambiarla", async () => {
    for (const locale of ["es", "en"]) {
      const mail = await renderPasswordChangedMail({ ...person, locale }, APP_URL);
      expect(mail.to).toBe(person.to);
      expect(mail.text).toContain(person.name);
      expect(mail.text).toContain(APP_URL);
      expect(mail.text).not.toContain("/reset-password/");
      expect(`${mail.subject}${mail.text}`).not.toMatch(/[{}]/);
    }
  });

  it("desde la cuenta dice que se cerraron las otras sesiones, no todas (ADR 0060)", async () => {
    for (const locale of ["es", "en"]) {
      const byLink = await renderPasswordChangedMail({ ...person, locale }, APP_URL);
      const fromAccount = await renderPasswordChangedMail(
        { ...person, locale },
        APP_URL,
        "account",
      );
      expect(fromAccount.text).not.toBe(byLink.text);
      expect(fromAccount.text).toContain(person.name);
      expect(fromAccount.text).toContain(APP_URL);
      expect(fromAccount.text).not.toContain("/reset-password/");
      expect(`${fromAccount.subject}${fromAccount.text}`).not.toMatch(/[{}]/);
    }
  });
});

describe("dirección de quien pide", () => {
  const config = { CLIENT_IP_HEADER: "x-test-address", TRUSTED_PROXIES: [] };

  it("sin cabecera configurada no hay dirección, aunque el pedido traiga una", () => {
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.9",
      "x-test-address": "203.0.113.9",
    });
    expect(clientAddress(headers, { CLIENT_IP_HEADER: undefined, TRUSTED_PROXIES: [] })).toBeNull();
  });

  it("con cabecera configurada lee solo esa, y si no viene no inventa una", () => {
    expect(clientAddress(new Headers({ "x-test-address": "203.0.113.9" }), config)).toBe(
      "203.0.113.9",
    );
    expect(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.9" }), config)).toBeNull();
  });
});
