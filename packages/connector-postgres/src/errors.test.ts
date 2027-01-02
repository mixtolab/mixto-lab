import {
  ENCRYPTION_REQUIRED_HELP,
  isSourceError,
  NOT_ENCRYPTED_HELP,
  SourceError,
  type SourceErrorClass,
  UNVERIFIED_CERTIFICATE_HELP,
} from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { answeredByServer, toSourceError } from "./errors";

/** An error like the one the server gives: with its five-character code and its severity. */
function serverError(code: string, message = "mensaje de la fuente") {
  return Object.assign(new Error(message), { code, severity: "ERROR" });
}

/** A Node network error: its code is a name, and it brings no severity. */
function networkError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

describe("toSourceError", () => {
  const byState: [string, SourceErrorClass][] = [
    ["28P01", "authentication"],
    ["28000", "authentication"],
    ["42501", "permission"],
    ["25006", "permission"],
    ["25001", "permission"],
    ["3D000", "configuration"],
    ["57014", "timeout"],
    ["40001", "unavailable"],
    ["40P01", "unavailable"],
    ["53300", "limit_exceeded"],
    ["53200", "limit_exceeded"],
    ["54001", "limit_exceeded"],
    ["08006", "unavailable"],
    ["57P01", "unavailable"],
    ["42601", "syntax"],
    ["42P01", "syntax"],
    ["42703", "syntax"],
    ["22P02", "syntax"],
    ["22003", "syntax"],
    ["XX000", "unavailable"],
  ];
  it.each(byState)("el código %s es de la clase %s", (code, errorClass) => {
    const error = toSourceError(serverError(code));
    expect(isSourceError(error)).toBe(true);
    expect(error.errorClass).toBe(errorClass);
  });

  const byNetwork: [string, string, SourceErrorClass][] = [
    ["ECONNREFUSED", "connect ECONNREFUSED", "unavailable"],
    ["ENOTFOUND", "getaddrinfo ENOTFOUND", "unavailable"],
    ["ECONNRESET", "read ECONNRESET", "unavailable"],
    ["ETIMEDOUT", "connect ETIMEDOUT", "timeout"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "self-signed certificate", "configuration"],
    ["CERT_HAS_EXPIRED", "certificate has expired", "configuration"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "Hostname/IP does not match", "configuration"],
  ];
  it.each(byNetwork)("el error de red %s es de la clase %s", (code, message, errorClass) => {
    expect(toSourceError(networkError(code, message)).errorClass).toBe(errorClass);
  });

  it("reconoce los mensajes de la librería que no traen código", () => {
    const class_ = (message: string) => toSourceError(new Error(message)).errorClass;
    expect(class_("The server does not support SSL connections")).toBe("configuration");
    expect(class_("timeout expired")).toBe("timeout");
    expect(class_("Connection terminated unexpectedly")).toBe("unavailable");
    expect(class_("algo que nadie vio venir")).toBe("unavailable");
  });

  it("says what to change when the encryption of both does not match", () => {
    const refused = (ending: string) =>
      toSourceError(
        serverError("28000", `no pg_hba.conf entry for host "10.0.0.7", user "u", ${ending}`),
      );
    expect(toSourceError(new Error("The server does not support SSL connections")).help).toBe(
      NOT_ENCRYPTED_HELP,
    );
    expect(toSourceError(networkError("CERT_HAS_EXPIRED", "certificate has expired")).help).toBe(
      UNVERIFIED_CERTIFICATE_HELP,
    );
    // From version 14 on, and before.
    for (const ending of ['database "d", no encryption', 'database "d", SSL off']) {
      expect(refused(ending)).toMatchObject({
        errorClass: "configuration",
        help: ENCRYPTION_REQUIRED_HELP,
      });
    }
    // With encryption it was not let in either: it is not about encrypting.
    expect(refused('database "d", SSL encryption')).toMatchObject({
      errorClass: "authentication",
      help: undefined,
    });
  });

  it("el mensaje fijo no repite el de la fuente y este queda aparte", () => {
    const error = toSourceError(serverError("42P01", 'relation "pedidos_secretos" does not exist'));
    expect(error.message).not.toContain("pedidos_secretos");
    expect(error.sourceMessage).toContain("pedidos_secretos");
  });

  it("deja pasar un error de la fuente que ya lo es", () => {
    const original = new SourceError("limit_exceeded", "Too much");
    expect(toSourceError(original)).toBe(original);
  });

  it("no guarda el error original como causa", () => {
    const error = toSourceError(Object.assign(serverError("23505"), { detail: "Key (x)=(dato)" }));
    expect(error.cause).toBeUndefined();
  });

  it("trata lo que no es un error como una falla sin detalle", () => {
    const error = toSourceError("texto suelto");
    expect(error.errorClass).toBe("unavailable");
  });
});

describe("answeredByServer", () => {
  it("reconoce el error que nació de una respuesta del servidor, y no el de la red", () => {
    expect(answeredByServer(toSourceError(serverError("42501")))).toBe(true);
    expect(answeredByServer(toSourceError(serverError("53300")))).toBe(true);
    expect(answeredByServer(toSourceError(networkError("ECONNREFUSED", "nadie atiende")))).toBe(
      false,
    );
    // A code with the shape of a response, but without the severity the server brings, is from the
    // network.
    expect(answeredByServer(toSourceError(networkError("57014", "no es del servidor")))).toBe(
      false,
    );
    expect(answeredByServer(new Error("otra cosa"))).toBe(false);
    expect(answeredByServer(null)).toBe(false);
  });
});
