import { uuidv7 } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { auditHref, parseAuditQuery } from "./audit-query";

const cursor = { at: "2026-03-01T10:00:00.123456Z", id: uuidv7() };
const cursorText = `${cursor.at}_${cursor.id}`;

describe("filtros de auditoría", () => {
  it("acepta una acción conocida, un identificador válido y un cursor completo", () => {
    const id = uuidv7();
    expect(parseAuditQuery({ action: "member.removed", actor: id, after: cursorText })).toEqual({
      action: "member.removed",
      actorId: id,
      after: cursor,
    });
  });

  it("ignora lo inválido, vacío o repetido en la acción y la persona", () => {
    expect(parseAuditQuery({ action: "inventada", actor: "no-es-uuid" })).toEqual({});
    expect(parseAuditQuery({ action: "", actor: undefined, after: "" })).toEqual({});
  });

  it("un cursor de antes (solo el id), cortado, inventado o repetido vuelve al principio y se avisa", () => {
    for (const after of [
      uuidv7(),
      cursor.at,
      `${cursor.at}_no-es-uuid`,
      `2026-02-30T10:00:00.123456Z_${cursor.id}`,
      ["x", "y"],
    ]) {
      expect(parseAuditQuery({ after }), String(after)).toEqual({ staleCursor: true });
    }
  });

  it("arma la dirección solo con lo que hay, y el cursor se lee de vuelta", () => {
    expect(auditHref("/w/x/settings/audit", {})).toBe("/w/x/settings/audit");
    expect(auditHref("/w/x/settings/audit", { action: "member.removed" })).toBe(
      "/w/x/settings/audit?action=member.removed",
    );
    const href = auditHref("/w/x/settings/audit", { after: cursor, staleCursor: true });
    expect(href).not.toContain("staleCursor");
    const params = Object.fromEntries(new URL(href, "http://x").searchParams);
    expect(parseAuditQuery(params)).toEqual({ after: cursor });
  });
});
