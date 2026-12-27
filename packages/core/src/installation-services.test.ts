/**
 * Cómo se escribe un servicio de la instalación en `CONNECTOR_INSTALLATION_SERVICES` (ADR 0121). Los nombres y las direcciones son inventados.
 */
import { describe, expect, it } from "vitest";
import { readInstallationService } from "./installation-services";

describe("readInstallationService", () => {
  it("un nombre o una IP, con o sin puerto; sin puerto es el servidor entero", () => {
    expect(readInstallationService("proxy")).toEqual({ host: "proxy", port: null });
    expect(readInstallationService(" Proxy:8080 ")).toEqual({ host: "proxy", port: 8080 });
    expect(readInstallationService("base.instalacion.test:5432")).toEqual({
      host: "base.instalacion.test",
      port: 5432,
    });
    expect(readInstallationService("10.0.0.5")).toEqual({ host: "10.0.0.5", port: null });
    expect(readInstallationService("10.0.0.5:65535")).toEqual({ host: "10.0.0.5", port: 65_535 });
  });

  it("una IPv6 sola no lleva puerto; entre corchetes, puede", () => {
    expect(readInstallationService("fd00::5")).toEqual({ host: "fd00::5", port: null });
    expect(readInstallationService("[FD00::5]")).toEqual({ host: "fd00::5", port: null });
    expect(readInstallationService("[fd00::5]:8080")).toEqual({ host: "fd00::5", port: 8080 });
  });

  it("lo que no se puede leer no pasa", () => {
    for (const text of [
      "",
      "proxy:",
      "proxy:0",
      "proxy:080",
      "proxy:65536",
      "proxy:http",
      "proxy:80:81",
      "http://proxy",
      "proxy/ruta",
      "a b",
      "300.1.2.3",
      "10.0.0",
      "[proxy]:80",
      "[fd00::5]:",
      "fd00::5:80:",
      "10.0.0.0/8",
    ]) {
      expect(readInstallationService(text), text).toBeUndefined();
    }
  });
});
