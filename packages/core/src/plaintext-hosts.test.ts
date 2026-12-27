/**
 * Con quién se acepta hablar sin cifrar (ADR 0120): la propia máquina, y lo que la
 * instalación declara. Se decide por el texto: ninguna de estas pruebas resuelve un nombre.
 */
import { describe, expect, it } from "vitest";
import {
  allowsPlaintext,
  isAddressOrRange,
  isOwnMachineHost,
  isServerName,
  normalizeHost,
} from "./plaintext-hosts";

describe("la propia máquina", () => {
  it("es localhost, 127.0.0.1 y ::1, escritos como sea", () => {
    for (const host of ["localhost", "LOCALHOST", "127.0.0.1", "::1", "[::1]"]) {
      expect(isOwnMachineHost(host), host).toBe(true);
    }
  });

  it("no es ninguna otra cosa, aunque se parezca", () => {
    for (const host of [
      "localhost.",
      "localhost.example.test",
      "127.0.0.2",
      "0.0.0.0",
      "::ffff:127.0.0.1",
      "",
      "example.test",
    ]) {
      expect(isOwnMachineHost(host), host).toBe(false);
    }
  });

  it("los corchetes de IPv6 y las mayúsculas se quitan al comparar", () => {
    expect(normalizeHost("[::1]")).toBe("::1");
    expect(normalizeHost(" Archivos.Ejemplo.TEST ")).toBe("archivos.ejemplo.test");
  });
});

describe("qué es una IP o un rango y qué es un nombre", () => {
  it("reconoce IP y rangos de las dos familias", () => {
    for (const entry of ["10.0.0.5", "10.0.0.0/8", "0.0.0.0/0", "fd00::1", "fd00::/8", "::/0"]) {
      expect(isAddressOrRange(entry), entry).toBe(true);
    }
  });

  it("rechaza un prefijo que no cabe y lo que no es IP", () => {
    for (const entry of [
      "10.0.0.0/33",
      "fd00::/129",
      "10.0.0.0/",
      "10.0.0.0/x",
      "10.0.0/8",
      "minio.interno",
      "999.0.0.1",
    ]) {
      expect(isAddressOrRange(entry), entry).toBe(false);
    }
  });

  it("un nombre de servidor no lleva protocolo, puerto ni ruta", () => {
    expect(isServerName("minio.interno")).toBe(true);
    expect(isServerName("minio")).toBe(true);
    for (const entry of ["http://minio", "minio:9000", "minio/ruta", "mi minio", "*.interno", ""]) {
      expect(isServerName(entry), entry).toBe(false);
    }
  });
});

describe("allowsPlaintext", () => {
  it("la propia máquina siempre, sin declarar nada", () => {
    expect(allowsPlaintext("localhost", [])).toBe(true);
    expect(allowsPlaintext("[::1]", [])).toBe(true);
  });

  it("otra máquina, nunca sin declarar", () => {
    for (const host of ["archivos.ejemplo.test", "10.0.0.5", "minio", "fd00::5", ""]) {
      expect(allowsPlaintext(host, []), host).toBe(false);
    }
  });

  it("un nombre declarado calza con él y con sus subdominios, solo en el borde de una etiqueta", () => {
    const declared = ["minio.interno"];
    expect(allowsPlaintext("minio.interno", declared)).toBe(true);
    expect(allowsPlaintext("MINIO.interno", declared)).toBe(true);
    expect(allowsPlaintext("bucket.minio.interno", declared)).toBe(true);
    expect(allowsPlaintext("a.b.minio.interno", declared)).toBe(true);
    // El borde de una etiqueta: ni un sufijo de texto ni un nombre más corto ni más largo.
    expect(allowsPlaintext("malminio.interno", declared)).toBe(false);
    expect(allowsPlaintext("minio.interno.example.test", declared)).toBe(false);
    expect(allowsPlaintext("interno", declared)).toBe(false);
    expect(allowsPlaintext("minio-interno", declared)).toBe(false);
  });

  it("un nombre no calza con un rango, y una IP no calza con un nombre: nada se resuelve", () => {
    // Que `minio` resuelva a 10.0.0.5 no cambia nada: se mira el texto.
    expect(allowsPlaintext("minio", ["10.0.0.0/8"])).toBe(false);
    expect(allowsPlaintext("10.0.0.5", ["minio"])).toBe(false);
    expect(allowsPlaintext("10.0.0.5", ["10"])).toBe(false);
    // Una IP declarada no se vuelve un dominio: `x.10.0.0.5` es un nombre, no esa IP.
    expect(allowsPlaintext("bucket.10.0.0.5", ["10.0.0.5"])).toBe(false);
    expect(allowsPlaintext("10.0.0.5.ejemplo.test", ["10.0.0.5"])).toBe(false);
  });

  it("una IP calza con su rango y no con uno vecino", () => {
    expect(allowsPlaintext("10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(allowsPlaintext("10.0.0.5", ["10.0.0.5"])).toBe(true);
    expect(allowsPlaintext("11.0.0.1", ["10.0.0.0/8"])).toBe(false);
    expect(allowsPlaintext("10.0.0.6", ["10.0.0.5"])).toBe(false);
    expect(allowsPlaintext("172.16.0.1", ["172.16.0.0/12"])).toBe(true);
    expect(allowsPlaintext("172.32.0.1", ["172.16.0.0/12"])).toBe(false);
    // /30 son cuatro direcciones, de .8 a .11.
    expect(allowsPlaintext("192.168.1.11", ["192.168.1.8/30"])).toBe(true);
    expect(allowsPlaintext("192.168.1.12", ["192.168.1.8/30"])).toBe(false);
    expect(allowsPlaintext("192.168.1.7", ["192.168.1.8/30"])).toBe(false);
  });

  it("IPv6: rangos, corchetes y la forma comprimida", () => {
    expect(allowsPlaintext("fd00::5", ["fd00::/8"])).toBe(true);
    expect(allowsPlaintext("[fd00:0:0:0:0:0:0:5]", ["fd00::/8"])).toBe(true);
    expect(allowsPlaintext("fe80::5", ["fd00::/8"])).toBe(false);
    expect(allowsPlaintext("fd00::5", ["fd00::5"])).toBe(true);
    expect(allowsPlaintext("fd00::6", ["fd00::5"])).toBe(false);
    // Una familia no calza con la otra.
    expect(allowsPlaintext("fd00::5", ["10.0.0.0/8"])).toBe(false);
    expect(allowsPlaintext("10.0.0.5", ["fd00::/8"])).toBe(false);
  });

  it("una IPv4 escrita como IPv6 mapeada se toma como esa IPv4", () => {
    expect(allowsPlaintext("::ffff:10.0.0.5", ["10.0.0.0/8"])).toBe(true);
    expect(allowsPlaintext("::ffff:11.0.0.5", ["10.0.0.0/8"])).toBe(false);
  });

  it("0.0.0.0/0 abre todo, y es lo que dice: una declaración explícita", () => {
    expect(allowsPlaintext("8.8.8.8", ["0.0.0.0/0"])).toBe(true);
  });
});
