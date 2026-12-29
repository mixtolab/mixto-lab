import { actorFromMember, isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { openValue } from "./manifest";
import { createToolRegistry, TOOL_REGISTRY_MAX, type ToolCaller } from "./registry";
import { draftNote, listNotebooks, type MemoryServices, readNotebook } from "./testing";

const filled = () => {
  const registry = createToolRegistry<MemoryServices>();
  for (const tool of [readNotebook, listNotebooks, draftNote]) registry.register(tool);
  return registry;
};

const caller = (role: string, scope: ToolCaller["scope"]): ToolCaller => ({
  actor: actorFromMember({ userId: "u", workspaceId: "w", role }),
  scope,
  grantId: null,
});

const reasonOf = (work: () => void): unknown => {
  try {
    work();
  } catch (error) {
    return isAppError(error) ? error.details.reason : error;
  }
  return null;
};

describe("el registro de herramientas", () => {
  it("lista siempre en el mismo orden, se anote como se anote", () => {
    const names = ["draft_note", "list_notebooks", "read_notebook"];
    expect(
      filled()
        .list()
        .map((t) => t.name),
    ).toEqual(names);
  });

  it("ofrece lo que el ámbito y los permisos de la persona alcanzan", () => {
    const offered = (role: string, scope: ToolCaller["scope"]) =>
      filled()
        .offered(caller(role, scope))
        .map((t) => t.name);
    expect(offered("editor", "drafts")).toEqual(["draft_note", "list_notebooks", "read_notebook"]);
    expect(offered("editor", "data")).toEqual(["list_notebooks", "read_notebook"]);
    expect(offered("editor", "structure")).toEqual(["list_notebooks"]);
    // Delivering the widest scope gives nobody what they do not have.
    expect(offered("viewer", "drafts")).toEqual(["list_notebooks", "read_notebook"]);
    expect(offered("desconocido", "drafts")).toEqual([]);
  });

  it("publica el esquema de entrada y el de la respuesta con su envoltura", () => {
    const tool = filled().get("read_notebook")?.description;
    expect(tool?.inputSchema).toMatchObject({
      type: "object",
      required: ["notebook"],
      additionalProperties: false,
      properties: { notebook: { type: "string", description: expect.stringContaining("id") } },
    });
    expect(tool?.outputSchema).toMatchObject({
      type: "object",
      required: ["ok", "notice", "data", "cut"],
      additionalProperties: false,
      properties: { data: { type: "object", required: ["rows"] } },
    });
  });

  it("la marca de un valor abierto no se publica, y su descripción sí", () => {
    const registry = createToolRegistry<MemoryServices>();
    const document = openValue("A page document.");
    registry.register({
      ...draftNote,
      input: draftNote.input.extend({ document }),
      output: draftNote.output.extend({ document }),
    });
    const { inputSchema, outputSchema } = registry.get("draft_note")?.description ?? {};
    expect(inputSchema).toMatchObject({
      properties: { document: { description: "A page document." } },
    });
    expect(JSON.stringify([inputSchema, outputSchema])).not.toContain("x-open-value");
  });

  it("no entra una que no cumple, una repetida ni una de más", () => {
    const registry = filled();
    expect(
      reasonOf(() =>
        registry.register({ ...draftNote, manifest: { ...draftNote.manifest, permissions: [] } }),
      ),
    ).toBe("invalid_tool");
    expect(reasonOf(() => registry.register(draftNote))).toBe("duplicate_tool");
    for (let i = registry.list().length; i < TOOL_REGISTRY_MAX; i += 1) {
      registry.register({ ...draftNote, manifest: { ...draftNote.manifest, name: `extra_${i}` } });
    }
    const last = { ...draftNote, manifest: { ...draftNote.manifest, name: "last" } };
    expect(reasonOf(() => registry.register(last))).toBe("registry_full");
    expect(registry.list()).toHaveLength(TOOL_REGISTRY_MAX);
  });

  it("lo que entrega no trae `run`: a una herramienta la ejecuta `runTool`", () => {
    const definition = filled().get("read_notebook")?.definition;
    expect(definition).toBeDefined();
    expect(definition && "run" in definition).toBe(false);
  });

  it("cambiar el original después de anotarlo no cambia lo anotado", () => {
    const manifest = structuredClone(draftNote.manifest);
    const registry = createToolRegistry<MemoryServices>();
    registry.register({ ...draftNote, manifest });
    Object.assign(manifest, { effect: "read_structure", permissions: ["page.view"] });
    expect(registry.offered(caller("viewer", "structure"))).toEqual([]);
    const kept = registry.get("draft_note")?.manifest;
    expect(kept?.effect).toBe("write_draft");
    expect(Object.isFrozen(kept?.permissions)).toBe(true);
    expect(Object.isFrozen(registry.get("draft_note")?.description.inputSchema)).toBe(true);
  });
});
