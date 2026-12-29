/**
 * Tests of the rules of the new password (SA-04, ADR 0096): the length, the list of common ones
 * that travels with the app and the context words. The people and passwords are made up; the common
 * ones are from the list.
 */
import { AppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { CORE, WHOLE } from "./common-passwords";
import { CORE_COUNT, renderModule, selectLists, WHOLE_COUNT } from "./generate-common-passwords";
import { contextWords, MIN_CONTEXT_WORD, PRODUCT_WORDS, passwordProblem } from "./password-rules";
import { comparisonKey, letterCore, listHash } from "./password-words";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./policy";
import { assertPasswordAllowed, passwordErrorKey } from "./users";

const PERSON = { email: "lucia.ferrada@cooperativa.example", name: "Lucía Ferrada" };

describe("el largo", () => {
  it("de 12 a 128 caracteres, como antes", () => {
    expect(passwordProblem("x".repeat(PASSWORD_MIN_LENGTH - 1))).toBe("too_short");
    expect(passwordProblem("y".repeat(PASSWORD_MAX_LENGTH + 1))).toBe("too_long");
    expect(passwordProblem(`una frase ${"larga ".repeat(19)}`.slice(0, PASSWORD_MAX_LENGTH))).toBe(
      null,
    );
  });
});

describe("las comunes", () => {
  it("se rechazan tal cual, sin importar mayúsculas", () => {
    for (const common of ["qwerty123456", "1q2w3e4r5t6y", "123456789012", "QWERTY123456"]) {
      expect(passwordProblem(common)).toBe("common");
    }
  });

  it("se rechazan rellenadas con números o símbolos en las puntas", () => {
    // The examples of the security walkthrough (SA-04) and others with the same mold.
    for (const padded of [
      "password123456",
      "Password123456!",
      "2026superman!!",
      "!!iloveyou2026",
    ]) {
      expect(passwordProblem(padded)).toBe("common");
    }
  });

  it("una frase propia pasa", () => {
    for (const fine of [
      "mi perro come huesos azules",
      "tres tazas de té en la mañana",
      "clave-larga-inventada-1",
      "correct horse battery staple",
    ]) {
      expect(passwordProblem(fine)).toBe(null);
    }
  });
});

describe("las palabras del contexto", () => {
  it("el nombre del producto, sin nada propio, no alcanza", () => {
    expect(PRODUCT_WORDS).toContain("mixto");
    expect(passwordProblem("mixto12345678")).toBe("context");
    expect(passwordProblem("MixtoMixtoMixto")).toBe("context");
  });

  it("el correo, sus partes, el nombre y sus partes no alcanzan, con tildes o sin ellas", () => {
    for (const weak of [
      "lucia.ferrada2026!!",
      "LuciaFerrada-1985",
      "cooperativa.example",
      "Lucía Ferrada 2026",
      "ferrada-ferrada-ferrada",
    ]) {
      expect(passwordProblem(weak, PERSON)).toBe("context");
    }
  });

  it("lo que queda sin esas palabras tampoco puede ser común", () => {
    // Without "lucia" what remains is "-qwerty123456", which is common even though it has the
    // length.
    expect(passwordProblem("lucia-qwerty123456", PERSON)).toBe("context");
    expect(passwordProblem("ferradapassword1234", PERSON)).toBe("context");
  });

  it("con bastante más que esas palabras, pasa", () => {
    expect(passwordProblem("lucía camina al cerro cada domingo", PERSON)).toBe(null);
    expect(passwordProblem("ferrada y su gato naranjo gordo", PERSON)).toBe(null);
  });

  it("las palabras de otra persona no cuentan", () => {
    expect(passwordProblem("lucia.ferrada2026!!")).toBe(null);
  });

  it("del correo salen el correo entero, lo de antes de la @ y cada parte; las cortas no", () => {
    const words = contextWords({ email: "al.ferrada@ejemplo.test", name: "Al Ferrada" });
    expect(words).toEqual(
      expect.arrayContaining([
        "al.ferrada@ejemplo.test",
        "al.ferrada",
        "ferrada",
        "ejemplo",
        "al ferrada",
        "mixto",
      ]),
    );
    // Neither the short words nor the end of the domain, which belongs to everyone.
    expect(words).not.toContain("al");
    expect(words).not.toContain("test");
    expect(words.every((word) => word.length >= MIN_CONTEXT_WORD)).toBe(true);
  });

  it("una frase propia no se rechaza por llevar dentro un nombre corto o el final del dominio", () => {
    // With 3-letter words, "ana" came out of "mañana" and "com" out of "como", and these were
    // rejected.
    const ana = { email: "ana@empresa.com", name: "Ana Pérez" };
    for (const fine of [
      "como comer compota",
      "mañana anaranjada",
      "sol de mañana!",
      "la orga del coro",
    ]) {
      expect(passwordProblem(fine, ana)).toBe(null);
    }
    // The long parts of the email and the name still count.
    expect(passwordProblem("empresa2026!!", ana)).toBe("context");
    expect(passwordProblem("perez-perez-2026", ana)).toBe("context");
  });
});

describe("la lista que viaja con la app", () => {
  it("guarda huellas, no texto, y trae lo que dice", () => {
    expect(WHOLE).toMatch(/^[0-9a-f\s]+$/);
    expect(CORE).toMatch(/^[0-9a-f\s]+$/);
    expect(WHOLE.replace(/\s+/g, "")).toHaveLength(WHOLE_COUNT * 16);
    expect(CORE.replace(/\s+/g, "")).toHaveLength(CORE_COUNT * 16);
  });

  it("el generador elige en el orden de la fuente y normaliza igual que la app", () => {
    const source = [
      "123456", // short: it only goes to the middle if it starts and ends in a letter (no)
      "Dragon", // to the middle
      "Ｑｗｅｒｔｙ１２３４５６", // whole, already normalized
      "dragon", // repeated: does not add
      "abcdefghijklm", // whole and of the middle
      "",
    ].join("\r\n");
    const lists = selectLists(source);
    expect(lists.whole).toEqual([listHash("qwerty123456"), listHash("abcdefghijklm")]);
    expect(lists.core).toEqual([listHash("dragon"), listHash("abcdefghijklm")]);
    expect(renderModule(lists)).toContain(listHash("qwerty123456"));
  });

  it("la forma de comparar y el centro", () => {
    expect(comparisonKey("CONTRASEÑA Ｃｌａｖｅ")).toBe("contrasena clave");
    expect(letterCore("!!clave2026")).toBe("clave");
    expect(letterCore("12345")).toBe("");
  });
});

describe("el error que ven las pantallas", () => {
  it("cada motivo tiene su clave de idioma, y otro error no", () => {
    const keyOf = (password: string, context = {}) => {
      try {
        assertPasswordAllowed(password, context);
        return "aceptada";
      } catch (error) {
        return passwordErrorKey(error);
      }
    };
    expect(keyOf("corta")).toBe("passwordShort");
    expect(keyOf("z".repeat(PASSWORD_MAX_LENGTH + 1))).toBe("tooLong");
    expect(keyOf("password123456")).toBe("passwordCommon");
    expect(keyOf("lucia.ferrada2026!!", PERSON)).toBe("passwordContext");
    expect(keyOf("mi perro come huesos azules", PERSON)).toBe("aceptada");
    expect(passwordErrorKey(new AppError("validation_failed", "x", { details: {} }))).toBe(null);
    expect(passwordErrorKey(new Error("otra cosa"))).toBe(null);
  });
});
