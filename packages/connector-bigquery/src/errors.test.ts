import { describe, expect, it } from "vitest";
import { answeredBySource, classify, sourceErrorOf } from "./errors";

const failure = (status: number, reason: string, message = "") => ({ status, reason, message });

describe("clases de error", () => {
  it("cada motivo de la fuente va a su clase", () => {
    const table: [number, string, string, "query" | "catalog" | "token"][] = [
      [400, "invalidQuery", "syntax", "query"],
      [400, "invalid", "syntax", "query"],
      [404, "notFound", "syntax", "query"],
      [403, "accessDenied", "permission", "query"],
      [403, "forbidden", "permission", "catalog"],
      [401, "authError", "authentication", "query"],
      [403, "quotaExceeded", "limit_exceeded", "query"],
      [403, "bytesBilledLimitExceeded", "limit_exceeded", "query"],
      [400, "bytesBilledLimitExceeded", "limit_exceeded", "query"],
      [403, "rateLimitExceeded", "limit_exceeded", "query"],
      [400, "timeout", "timeout", "query"],
      [400, "jobTimeoutExceeded", "timeout", "query"],
      [500, "backendError", "unavailable", "query"],
      [503, "", "unavailable", "query"],
      [400, "stopped", "unavailable", "query"],
      [403, "billingNotEnabled", "configuration", "query"],
    ];
    for (const [status, reason, expected, kind] of table) {
      expect(classify(failure(status, reason), kind), `${status} ${reason}`).toBe(expected);
    }
  });

  it("sin motivo conocido, manda el estado", () => {
    expect(classify(failure(401, ""), "query")).toBe("authentication");
    expect(classify(failure(403, "otra"), "query")).toBe("permission");
    expect(classify(failure(408, ""), "query")).toBe("timeout");
    expect(classify(failure(504, ""), "query")).toBe("timeout");
    expect(classify(failure(429, ""), "query")).toBe("limit_exceeded");
    expect(classify(failure(502, ""), "query")).toBe("unavailable");
    expect(classify(failure(400, ""), "query")).toBe("syntax");
  });

  it("lo que no existe es de la consulta o de la conexión según qué se pedía", () => {
    expect(classify(failure(404, "notFound", "Not found: Table p:d.t"), "query")).toBe("syntax");
    expect(classify(failure(404, "notFound", "Not found: Project p"), "query")).toBe(
      "configuration",
    );
    expect(classify(failure(404, "notFound", "Not found: Dataset p:d"), "catalog")).toBe(
      "configuration",
    );
    // Una tabla o un conjunto de datos que se llama `Project` sigue siendo de la consulta.
    expect(
      classify(failure(404, "notFound", "Not found: Table p:d.Project was not found"), "query"),
    ).toBe("syntax");
    expect(classify(failure(404, "notFound", "Not found: Dataset p:Project"), "query")).toBe(
      "syntax",
    );
  });

  it("pedir la ficha: un 400 es que la credencial no vale", () => {
    expect(classify(failure(400, "invalid_grant"), "token")).toBe("authentication");
    expect(classify(failure(401, "invalid_client"), "token")).toBe("authentication");
  });

  it("el mensaje fijo no repite lo que dijo la fuente, que va aparte y limpio", () => {
    const error = sourceErrorOf(
      failure(400, "invalidQuery", "Syntax error: SELECT secreto-123 FROM tabla"),
      "query",
      (text) => text.replaceAll("secreto-123", "[redacted]"),
    );
    expect(error.message).not.toMatch(/secreto|tabla|SELECT/);
    expect(error.sourceMessage).toContain("[redacted]");
    expect(error.sourceMessage).not.toContain("secreto-123");
    expect(error.cause).toBeUndefined();
    expect(answeredBySource(error)).toBe(true);
    expect(answeredBySource(new Error("x"))).toBe(false);
  });
});
