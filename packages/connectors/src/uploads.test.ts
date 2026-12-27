/**
 * Lo que sube una persona (ADR 0100): la extensión, lo que el conector declara de ella y la regla
 * con que la plataforma decide que un comienzo es texto (ADR 0079). Las pruebas de la
 * regla vinieron de `apps/web/src/server/files-text.test.ts`, que tenía la regla antes de que
 * pasara al contrato.
 */
import { describe, expect, it } from "vitest";
import type { UploadDeclaration } from "./manifest";
import {
  HeadCollector,
  isTextEncoding,
  looksLikeText,
  TEXT_ENCODINGS,
  TEXT_SNIFF_BYTES,
  unknownEncodingProblem,
  uploadExtensionOf,
  uploadKindOf,
} from "./uploads";

/** Las que declara el conector de archivos para sus tres extensiones (y sabe leer). */
const ENCODINGS = ["utf-8", "windows-1252"] as const;
const isText = (head: Uint8Array) => looksLikeText(head, ENCODINGS);
const utf8 = (text: string) => new TextEncoder().encode(text);

describe("looksLikeText", () => {
  it("UTF-8 con tildes, saltos de línea, tabulaciones y ESC pasa", () => {
    expect(isText(utf8("año\tmés\r\nméxico\u000b\u000c\u001b\u001a\n"))).toBe(true);
    expect(isText(new Uint8Array())).toBe(true);
  });

  it("windows-1252 con tildes, que no es UTF-8 válido, pasa", () => {
    expect(isText(Uint8Array.from([0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f, 0x0a]))).toBe(true);
  });

  it("un byte nulo, en cualquier lugar del comienzo, no pasa", () => {
    expect(isText(Uint8Array.from([0x61, 0x62, 0x00, 0x63]))).toBe(false);
    // UTF-16: texto con nulos entre letra y letra.
    expect(isText(Uint8Array.from([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00]))).toBe(false);
  });

  it("los demás controles que ningún texto lleva no pasan", () => {
    for (const code of [...range(0x01, 0x08), ...range(0x0e, 0x19), ...range(0x1c, 0x1f)]) {
      expect(isText(Uint8Array.from([0x61, code, 0x62])), String(code)).toBe(false);
    }
    // Cabecera de un PNG.
    expect(isText(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(
      false,
    );
  });

  it("un carácter de varios bytes cortado al final no es un archivo inválido", () => {
    const whole = utf8("ab€");
    for (let cut = 1; cut < 3; cut += 1) {
      const head = whole.subarray(0, whole.byteLength - cut);
      expect(new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true })).toBe("ab");
      expect(isText(head)).toBe(true);
    }
  });

  it("prueba solo las codificaciones que recibe, y basta con una", () => {
    const latin = Uint8Array.from([0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f]);
    expect(looksLikeText(latin, ["utf-8"])).toBe(false);
    expect(looksLikeText(latin, ["windows-1252"])).toBe(true);
    expect(looksLikeText(latin, ENCODINGS)).toBe(true);
    // Sin ninguna, nada es texto.
    expect(looksLikeText(utf8("hola"), [])).toBe(false);
    // Una etiqueta que el sistema no conoce se salta: no tumba la revisión.
    expect(looksLikeText(utf8("hola"), ["no-existe", "utf-8"])).toBe(true);
    expect(looksLikeText(utf8("hola"), ["no-existe"])).toBe(false);
  });

  it("con solo UTF-8, un carácter cortado al final pasa y uno roto en medio no", () => {
    // Un conector puede declarar solo UTF-8: sin la lectura en continuo, el corte del final sería
    // una secuencia inválida (con windows-1252 al lado no se nota, porque lee cualquier byte).
    const whole = utf8("ab€");
    for (let cut = 1; cut < 3; cut += 1) {
      expect(looksLikeText(whole.subarray(0, whole.byteLength - cut), ["utf-8"])).toBe(true);
    }
    expect(looksLikeText(Uint8Array.from([0x61, 0xe2, 0x82, 0x62]), ["utf-8"])).toBe(false);
  });
});

describe("las codificaciones que la plataforma conoce", () => {
  it("el decodificador de la plataforma lee cada una, con ese mismo nombre", () => {
    expect(TEXT_ENCODINGS.length).toBe(new Set(TEXT_ENCODINGS).size);
    for (const name of TEXT_ENCODINGS) {
      expect(new TextDecoder(name, { fatal: true }).encoding, name).toBe(name);
      expect(isTextEncoding(name)).toBe(true);
    }
    // La que no lee nada no está.
    expect(() => new TextDecoder("replacement")).toThrow();
    expect(isTextEncoding("replacement")).toBe(false);
  });

  it("de otro nombre de una que conoce, el problema dice cuál escribir", () => {
    expect(unknownEncodingProblem("latin1")).toBe(
      '"latin1" is another name for "windows-1252": write "windows-1252"',
    );
    expect(unknownEncodingProblem("UTF-8")).toBe(
      '"UTF-8" is another name for "utf-8": write "utf-8"',
    );
    expect(unknownEncodingProblem("ebcdic")).toBe(
      '"ebcdic" is not an encoding the platform knows (see TEXT_ENCODINGS)',
    );
    expect(unknownEncodingProblem("iso-2022-kr")).toBe(
      '"iso-2022-kr" is not an encoding the platform knows (see TEXT_ENCODINGS)',
    );
  });
});

describe("qué es un archivo para su conector", () => {
  const upload: UploadDeclaration = {
    extensions: ["csv", "txt", "xlsx"],
    text: [
      { extension: "csv", encodings: ["utf-8", "windows-1252"] },
      { extension: "txt", encodings: ["utf-16le"] },
    ],
  };

  it("la extensión es lo que sigue al último punto, en minúsculas", () => {
    expect(uploadExtensionOf("ventas.csv")).toBe("csv");
    expect(uploadExtensionOf("Ventas 2031.CSV")).toBe("csv");
    expect(uploadExtensionOf("copia.csv.xlsx")).toBe("xlsx");
    expect(uploadExtensionOf("sin-extension")).toBe("");
    expect(uploadExtensionOf("termina-en-punto.")).toBe("");
    expect(uploadExtensionOf(".csv")).toBe("csv");
  });

  it("lo declarado texto, con sus codificaciones; lo demás aceptado, no texto", () => {
    expect(uploadKindOf(upload, "ventas.CSV")).toEqual({
      text: true,
      encodings: ["utf-8", "windows-1252"],
    });
    expect(uploadKindOf(upload, "notas.txt")).toEqual({ text: true, encodings: ["utf-16le"] });
    expect(uploadKindOf(upload, "libro.xlsx")).toEqual({ text: false });
  });

  it("una extensión que el conector no acepta no es de ninguna clase", () => {
    expect(uploadKindOf(upload, "imagen.png")).toBeUndefined();
    expect(uploadKindOf(upload, "sin-extension")).toBeUndefined();
    // Aunque se llame como algo que tiene todo objeto.
    expect(uploadKindOf(upload, "x.constructor")).toBeUndefined();
    expect(uploadKindOf({ extensions: ["csv"], text: [] }, "ventas.csv")).toEqual({ text: false });
  });
});

describe("HeadCollector", () => {
  it("junta el comienzo repartido entre trozos, con un carácter partido en la juntura", () => {
    const bytes = utf8("año,€\n");
    const collector = new HeadCollector();
    collector.add(bytes.subarray(0, 5)); // "añ" + primer byte de la coma... corta el euro luego
    collector.add(bytes.subarray(5, 7));
    collector.add(bytes.subarray(7));
    expect(collector.head()).toEqual(bytes);
    expect(isText(collector.head())).toBe(true);
    // Cortado justo en medio del euro (3 bytes) y repartido en dos trozos.
    const split = new HeadCollector();
    const at = bytes.indexOf(0xe2) + 1;
    split.add(bytes.subarray(0, at));
    expect(isText(split.head())).toBe(true);
    split.add(bytes.subarray(at));
    expect(split.head()).toEqual(bytes);
  });

  it("no junta más que lo que se mira", () => {
    const collector = new HeadCollector();
    collector.add(new Uint8Array(TEXT_SNIFF_BYTES - 1).fill(0x61));
    collector.add(new Uint8Array(100).fill(0x62));
    collector.add(new Uint8Array(100).fill(0x00));
    expect(collector.head().byteLength).toBe(TEXT_SNIFF_BYTES);
    expect(collector.missing).toBe(0);
    expect(isText(collector.head())).toBe(true);
  });
});

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
