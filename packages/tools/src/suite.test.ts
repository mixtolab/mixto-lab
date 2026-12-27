import { AppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool, openValue, type ToolDefinition } from "./manifest";
import { toolError } from "./reply";
import { checkToolContract, type ToolHarness } from "./suite";
import {
  draftNote,
  draftNoteHarness,
  listNotebooks,
  listNotebooksHarness,
  type MemoryServices,
  memoryHarness,
  NOTEBOOK_ID,
  readNotebook,
  readNotebookHarness,
} from "./testing";

/** Qué comprobación falló y por qué, sin repetidos. */
async function failures<I extends z.ZodType, O extends z.ZodType>(
  tool: ToolDefinition<I, O, MemoryServices>,
  harness: ToolHarness<MemoryServices>,
): Promise<string[]> {
  const problems = await checkToolContract(tool, harness);
  return [...new Set(problems.map((p) => `${p.check}: ${p.reason}`))];
}

describe("la suite de contrato de una herramienta", () => {
  it("deja pasar una herramienta de cada clase de efecto", async () => {
    expect(await checkToolContract(listNotebooks, listNotebooksHarness)).toEqual([]);
    expect(await checkToolContract(readNotebook, readNotebookHarness)).toEqual([]);
    expect(await checkToolContract(draftNote, draftNoteHarness)).toEqual([]);
  });

  it("un valor marcado como abierto no se prueba con entradas malas, tampoco si admite nulo", async () => {
    const document = openValue("A document with its own review.").nullable().optional();
    const tool = defineTool<MemoryServices>()({
      ...draftNote,
      input: draftNote.input.extend({ document }),
      run: ({ notebook, text }, context) => draftNote.run({ notebook, text }, context),
    });
    expect(await checkToolContract(tool, draftNoteHarness)).toEqual([]);
  });

  it("no sigue si la definición no cumple el contrato", async () => {
    const tool = { ...draftNote, manifest: { ...draftNote.manifest, permissions: [] } };
    const problems = await checkToolContract(tool, draftNoteHarness);
    expect(problems.map((p) => [p.check, p.path])).toEqual([
      ["definition", "/manifest/permissions"],
    ]);
  });
});

describe("una herramienta rota falla donde debe", () => {
  it("la que publica", async () => {
    const tool: typeof draftNote = {
      ...draftNote,
      async run(input, context) {
        context.services.publish(context.actor, input.text);
        return draftNote.run(input, context);
      },
    };
    expect(await failures(tool, draftNoteHarness)).toEqual([
      "other_workspace: changed_from_other_workspace",
      "effect: changed_more_than_drafts",
    ]);
  });

  it("la que dice que lee y escribe un borrador", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      async run(input, context) {
        const result = await readNotebook.run(input, context);
        context.services.saveDraft(context.actor, input.notebook, "de paso");
        return result;
      },
    };
    expect(await failures(tool, readNotebookHarness)).toEqual(["effect: read_tool_wrote"]);
  });

  it("la que escribe y después rechaza", async () => {
    const tool: typeof draftNote = {
      ...draftNote,
      async run(input, context) {
        if (input.text === "repetida") {
          context.services.saveDraft(context.actor, input.notebook, input.text);
          throw toolError("conflict", "Already there", { reason: "repeated", hint: "Read it." });
        }
        return draftNote.run(input, context);
      },
    };
    const harness = memoryHarness(
      { short: { input: { notebook: NOTEBOOK_ID, text: "Una nota" } } },
      {
        repeated: {
          input: { notebook: NOTEBOOK_ID, text: "repetida" },
          code: "conflict",
          reason: "repeated",
        },
      },
    );
    expect(await failures(tool, harness)).toEqual(["effect: rejected_but_wrote"]);
  });

  it("la que pide escribir y nunca escribe", async () => {
    const tool: typeof draftNote = {
      ...draftNote,
      async run({ notebook }, { actor, services }) {
        const found = services.notebooks(actor).some((n) => n.id === notebook);
        if (!found) {
          throw toolError("not_found", "No", { reason: "unknown_notebook", hint: "List them." });
        }
        return { output: { draft: "draft-0" } };
      },
    };
    expect(await failures(tool, draftNoteHarness)).toEqual(["effect: never_wrote"]);
  });

  it("la que no enmascara una columna sensible", async () => {
    const output = z.strictObject({
      rows: z.array(z.strictObject({ label: z.string(), phone: z.string() })),
    });
    const tool = defineTool<MemoryServices>()({
      manifest: readNotebook.manifest,
      input: readNotebook.input,
      output,
      async run(input, context) {
        const masked = await readNotebook.run(input, context);
        const { rows } = context.services.notebook(context.actor, input.notebook);
        const { screen: _screen, ...rest } = masked;
        return { ...rest, output: { rows: rows.map((row) => ({ ...row })) } };
      },
    });
    expect(await failures(tool, readNotebookHarness)).toEqual(["leaks: masked_shown"]);
  });

  it("la que lee estructura y deja salir datos", async () => {
    const tool: typeof listNotebooks = {
      ...listNotebooks,
      async run(input, context) {
        const result = await listNotebooks.run(input, context);
        const notebooks = result.output.notebooks.map(({ id, name }) => {
          const first = context.services.notebook(context.actor, id).rows[0];
          return { id, name: first ? `${name} (${first.label})` : name };
        });
        return { ...result, output: { notebooks } };
      },
    };
    expect(await failures(tool, listNotebooksHarness)).toEqual(["leaks: data_in_structure_tool"]);
  });

  it("la que dice en un error que algo que no se ve existe", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      async run(input, context) {
        if (input.notebook === "notebook-3") {
          throw toolError("not_found", "There is no notebook with that id", {
            reason: "unknown_notebook",
            suggestions: ["cuaderno-reservado"],
          });
        }
        return readNotebook.run(input, context);
      },
    };
    expect(await failures(tool, readNotebookHarness)).toEqual(["leaks: hidden_shown"]);
  });

  it("la que no mira el espacio de quien pregunta", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      // Un actor escrito a mano, en vez del de la llamada.
      run: (input, context) =>
        readNotebook.run(input, {
          ...context,
          actor: { ...context.actor, workspaceId: "space-1" },
        }),
    };
    expect(await failures(tool, readNotebookHarness)).toEqual([
      "other_workspace: shown_to_other_workspace",
    ]);
  });

  it("la que escribe en el espacio de otro", async () => {
    const tool: typeof draftNote = {
      ...draftNote,
      run: (input, context) =>
        draftNote.run(input, { ...context, actor: { ...context.actor, workspaceId: "space-1" } }),
    };
    expect(await failures(tool, draftNoteHarness)).toEqual([
      "other_workspace: changed_from_other_workspace",
    ]);
  });

  it("la que corta por su cuenta y no lo dice", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      async run(input, context) {
        const result = await readNotebook.run(input, context);
        const rows = result.output.rows.slice(0, context.maxItems ?? 1);
        return { ...result, output: { rows }, total: rows.length };
      },
    };
    expect(await failures(tool, readNotebookHarness)).toEqual(["limits: silent_cut"]);
  });

  it("la que rechaza sin decir cómo corregirlo", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      async run(input, context) {
        try {
          return await readNotebook.run(input, context);
        } catch {
          throw new AppError("not_found", "Not found", { details: { reason: "unknown_notebook" } });
        }
      },
    };
    const found = await failures(tool, readNotebookHarness);
    expect(found).toEqual(["examples: error_without_hint"]);
  });

  it("la que se cae", async () => {
    const tool: typeof listNotebooks = {
      ...listNotebooks,
      run: () => Promise.reject(new Error("no")),
    };
    expect(await failures(tool, listNotebooksHarness)).toEqual([
      "examples: example_failed",
      "limits: example_failed",
    ]);
  });

  it("la que cuenta la falla de un servicio", async () => {
    const tool: typeof listNotebooks = {
      ...listNotebooks,
      async run(input, context) {
        try {
          return await listNotebooks.run(input, context);
        } catch (error) {
          throw toolError("source_error", String(error), { reason: "down", hint: "Wait." });
        }
      },
    };
    expect(await failures(tool, listNotebooksHarness)).toEqual(["leaks: failure_shown"]);
  });

  it("la que no corta lo que le pidió a la fuente", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      run: (input, context) =>
        readNotebook.run(input, { ...context, signal: new AbortController().signal }),
    };
    expect(await failures(tool, readNotebookHarness)).toEqual(["stop: work_not_stopped"]);
  });

  it("la que dibuja en la pantalla lo que la persona no puede ver", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      async run(input, context) {
        const result = await readNotebook.run(input, context);
        return { ...result, screen: [["cuaderno-reservado", ""]] };
      },
    };
    expect(await failures(tool, readNotebookHarness)).toEqual(["leaks: hidden_shown"]);
  });

  it("la que anota un valor en el lugar de un identificador", async () => {
    const tool: typeof readNotebook = {
      ...readNotebook,
      async run(input, context) {
        const result = await readNotebook.run(input, context);
        return { ...result, sources: [{ kind: "dataset", id: "fila-almendra" }] };
      },
    };
    expect(await failures(tool, readNotebookHarness)).toEqual(["journal: value_recorded"]);
  });
});

describe("un arnés que no deja comprobar nada también falla", () => {
  const harness = (
    change: (world: Awaited<ReturnType<typeof readNotebookHarness.world>>) => object,
  ) => ({
    async world() {
      const world = await readNotebookHarness.world();
      return { ...world, ...change(world) };
    },
  });

  it("sin ejemplos", async () => {
    expect(await failures(readNotebook, memoryHarness({}, {}))).toEqual([
      "examples: missing_example",
      "limits: missing_long_example",
      "stop: missing_held_call",
      "leaks: data_not_seen",
    ]);
  });

  it("con una llamada retenida que termina sola", async () => {
    const quick = harness(({ held, services }) => ({ held: held && { ...held, services } }));
    expect(await failures(readNotebook, quick)).toEqual(["stop: held_call_ended"]);
  });

  it("sin textos que buscar, o con textos que no están en los datos", async () => {
    const empty = harness(({ marks }) => ({ marks: { ...marks, hidden: [], data: ["otra"] } }));
    expect(await failures(readNotebook, empty)).toEqual([
      "leaks: missing_marks",
      "leaks: data_not_seen",
    ]);
  });

  it("con alguien de afuera que no es de afuera, o que no puede nada", async () => {
    const same = harness(({ person }) => ({ outsider: person }));
    expect(await failures(readNotebook, same)).toEqual(["other_workspace: same_workspace"]);
    const powerless = harness(({ outsider }) => ({ outsider: { ...outsider, permissions: [] } }));
    expect(await failures(readNotebook, powerless)).toEqual([
      "other_workspace: outsider_without_permission",
    ]);
  });
});
