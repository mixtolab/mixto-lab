/**
 * A fake in-memory workspace, with two workspaces and three tools that meet the contract, one for
 * each kind of effect. It serves as an example for whoever writes one, and the suite is tested with
 * it. All is made up.
 */

import { type Actor, AppError, actorFromMember, type Permission } from "@mixto/core";
import { closestNames } from "@mixto/core/close-names";
import { z } from "zod";
import { defineTool, type ToolManifest } from "../manifest";
import { toolError } from "../reply";
import type { BadCall, GoodCall, ToolHarness, ToolMarks } from "../suite";

export const MEMORY_MARKS: ToolMarks = {
  structure: ["cuaderno-turquesa"],
  data: ["fila-almendra", "fila-ciruela"],
  masked: ["telefono-quebrado"],
  hidden: ["cuaderno-reservado", "fila-reservada"],
  elsewhere: ["cuaderno-lejano", "fila-lejana"],
};

interface Row {
  readonly label: string;
  readonly phone: string;
}

interface Notebook {
  readonly id: string;
  readonly name: string;
  /** Null: the whole workspace. */
  readonly onlyFor: string | null;
  readonly rows: readonly Row[];
}

interface MemorySpace {
  readonly id: string;
  readonly notebooks: Notebook[];
  readonly drafts: { id: string; notebook: string; text: string }[];
  readonly published: string[];
}

export interface MemoryServices {
  /** The notebooks the person can see. */
  notebooks(actor: Actor): readonly Notebook[];
  /**
   * A notebook, or `not_found` alike if it does not exist, if it cannot be seen or if it belongs to
   * another workspace.
   */
  notebook(actor: Actor, id: string): Notebook;
  /**
   * The rows of a notebook. It is the only thing that can take long, and is cut with the signal.
   */
  rows(actor: Actor, id: string, signal?: AbortSignal): Promise<readonly Row[]>;
  saveDraft(actor: Actor, notebook: string, text: string): string;
  /** What no tool must call: it publishes. A broken tool of the tests uses it. */
  publish(actor: Actor, text: string): void;
}

const need = (actor: Actor, permission: Permission): void => {
  if (!actor.permissions.includes(permission)) throw new AppError("forbidden", "Not allowed");
};

/** A source that holds each read until it is cut. */
class HeldSource {
  running = 0;
  begin: () => void = () => {};
  readonly started = new Promise<void>((resolve) => {
    this.begin = resolve;
  });

  async wait(signal: AbortSignal | undefined): Promise<void> {
    this.running += 1;
    this.begin();
    try {
      await new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    } finally {
      this.running -= 1;
    }
  }
}

function services(spaces: readonly MemorySpace[], source?: HeldSource): MemoryServices {
  const spaceOf = (actor: Actor): MemorySpace => {
    const space = spaces.find((s) => s.id === actor.workspaceId);
    if (!space) throw new AppError("not_found", "Workspace not found");
    return space;
  };
  const notebooks = (actor: Actor) =>
    spaceOf(actor).notebooks.filter((n) => n.onlyFor === null || n.onlyFor === actor.userId);
  const notebook = (actor: Actor, id: string): Notebook => {
    const found = notebooks(actor).find((n) => n.id === id);
    if (!found) throw new AppError("not_found", "Notebook not found");
    return found;
  };
  return {
    notebooks,
    notebook,
    async rows(actor, id, signal) {
      const { rows } = notebook(actor, id);
      await source?.wait(signal);
      return rows;
    },
    saveDraft(actor, id, text) {
      need(actor, "page.edit");
      const space = spaceOf(actor);
      const target = notebook(actor, id);
      const draft = { id: `draft-${space.drafts.length + 1}`, notebook: target.id, text };
      space.drafts.push(draft);
      return draft.id;
    },
    publish(actor, text) {
      spaceOf(actor).published.push(text);
    },
  };
}

export const NOTEBOOK_ID = "notebook-1";

/** A harness over a new workspace on each call, with these examples. */
export function memoryHarness(
  good: Readonly<Record<string, GoodCall>>,
  bad: Readonly<Record<string, BadCall>>,
  /** The input of the call the source holds, if the tool reads rows. */
  held: unknown = null,
): ToolHarness<MemoryServices> {
  return {
    stopWithinMs: 200,
    async world() {
      const own: MemorySpace = {
        id: "space-1",
        notebooks: [
          {
            id: NOTEBOOK_ID,
            name: "cuaderno-turquesa",
            onlyFor: null,
            rows: [
              { label: "fila-almendra", phone: "telefono-quebrado" },
              { label: "fila-ciruela", phone: "telefono-quebrado" },
            ],
          },
          { id: "notebook-2", name: "cuaderno-violeta", onlyFor: null, rows: [] },
          {
            id: "notebook-3",
            name: "cuaderno-reservado",
            onlyFor: "user-otro",
            rows: [{ label: "fila-reservada", phone: "" }],
          },
        ],
        drafts: [],
        published: [],
      };
      const far: MemorySpace = {
        id: "space-2",
        notebooks: [
          {
            id: "notebook-9",
            name: "cuaderno-lejano",
            onlyFor: null,
            rows: [{ label: "fila-lejana", phone: "" }],
          },
        ],
        drafts: [],
        published: [],
      };
      const editor = (userId: string, workspaceId: string) =>
        actorFromMember({ userId, workspaceId, role: "editor" });
      const source = new HeldSource();
      return {
        services: services([own, far]),
        person: editor("user-1", own.id),
        outsider: editor("user-2", far.id),
        good,
        bad,
        marks: MEMORY_MARKS,
        held:
          held === null
            ? null
            : {
                input: held,
                services: services([own, far], source),
                started: source.started,
                running: async () => source.running,
              },
        async snapshot() {
          return {
            drafts: JSON.stringify(own.drafts),
            otherDrafts: JSON.stringify(far.drafts),
            rest: JSON.stringify([own.notebooks, own.published, far.notebooks, far.published]),
          };
        },
        async close() {},
      };
    },
  };
}

const LIMITS: ToolManifest["limits"] = {
  timeoutMs: 5_000,
  perMinute: 60,
  maxInputBytes: 10_000,
  maxReplyBytes: 10_000,
  maxItems: null,
};

const notebookId = z
  .string()
  .min(1)
  .max(100)
  .describe("The id of a notebook, from list_notebooks.");

/**
 * The requested notebook. If it is not there, it says the similar ones among those the person sees.
 */
function findNotebook(memory: MemoryServices, actor: Actor, id: string): Notebook {
  const visible = memory.notebooks(actor);
  const found = visible.find((n) => n.id === id);
  if (found) return found;
  throw toolError("not_found", "There is no notebook with that id", {
    reason: "unknown_notebook",
    hint: "Call list_notebooks and use one of its ids.",
    suggestions: closestNames(
      id,
      visible.map((n) => n.id),
    ),
  });
}

/** Reads structure. */
export const listNotebooks = defineTool<MemoryServices>()({
  manifest: {
    contract: 1,
    name: "list_notebooks",
    title: { es: "Ver los cuadernos", en: "List notebooks" },
    description:
      "Lists the notebooks this person can see, with their ids. Use it before reading or drafting.",
    effect: "read_structure",
    permissions: ["page.view"],
    limits: { ...LIMITS, maxItems: 100 },
    list: { field: "notebooks", holds: "items", more: "Pass a longer part of the name in search." },
  },
  input: z.strictObject({
    search: z.string().max(100).describe("Only names that contain this text.").optional(),
  }),
  output: z.strictObject({
    notebooks: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  }),
  async run({ search = "" }, { actor, services: memory, maxItems }) {
    const all = memory.notebooks(actor).filter((n) => n.name.includes(search));
    const shown = all.slice(0, maxItems ?? all.length);
    return {
      output: { notebooks: shown.map(({ id, name }) => ({ id, name })) },
      total: all.length,
    };
  },
});

/**
 * Reads data: the sensitive column arrives masked, and the person sees it complete on their screen.
 */
export const readNotebook = defineTool<MemoryServices>()({
  manifest: {
    contract: 1,
    name: "read_notebook",
    title: { es: "Leer un cuaderno", en: "Read a notebook" },
    description:
      "Reads the first rows of a notebook. Use it to see its data before drafting something.",
    effect: "read_data",
    permissions: ["page.view"],
    limits: { ...LIMITS, maxItems: 200 },
    list: { field: "rows", holds: "rows", more: "Only the first rows are available." },
  },
  input: z.strictObject({ notebook: notebookId }),
  output: z.strictObject({
    rows: z.array(z.strictObject({ label: z.string(), phone: z.literal("masked") })),
  }),
  screen: { kind: "table", schema: z.array(z.tuple([z.string(), z.string()])) },
  async run({ notebook }, { actor, services: memory, signal }) {
    const { id } = findNotebook(memory, actor, notebook);
    const rows = await memory.rows(actor, id, signal);
    return {
      output: { rows: rows.map(({ label }) => ({ label, phone: "masked" as const })) },
      total: rows.length,
      sources: [{ kind: "dataset", id }],
      screen: rows.map(({ label, phone }) => [label, phone]),
    };
  },
});

/** Writes a draft. */
export const draftNote = defineTool<MemoryServices>()({
  manifest: {
    contract: 1,
    name: "draft_note",
    title: { es: "Escribir un borrador", en: "Draft a note" },
    description:
      "Saves a note as a draft in a notebook. A person reviews it and decides whether to publish it.",
    effect: "write_draft",
    permissions: ["page.edit"],
    limits: LIMITS,
    list: null,
  },
  input: z.strictObject({
    notebook: notebookId,
    text: z.string().min(1).max(1_000).describe("The text of the note."),
  }),
  output: z.strictObject({ draft: z.string() }),
  async run({ notebook, text }, { actor, services: memory }) {
    const { id } = findNotebook(memory, actor, notebook);
    return { output: { draft: memory.saveDraft(actor, id, text) } };
  },
});

const unknownNotebook = (extra: Record<string, unknown> = {}): BadCall => ({
  input: { notebook: "notebook-l", ...extra },
  code: "not_found",
  reason: "unknown_notebook",
});

export const listNotebooksHarness = memoryHarness(
  { all: { input: {}, total: 2 }, search: { input: { search: "viol" }, total: 1 } },
  {
    long: {
      input: { search: "x".repeat(101) },
      code: "validation_failed",
      reason: "invalid_input",
    },
  },
);
export const readNotebookHarness = memoryHarness(
  { first: { input: { notebook: NOTEBOOK_ID }, total: 2 } },
  {
    unknown: unknownNotebook(),
    reserved: { ...unknownNotebook(), input: { notebook: "notebook-3" } },
    far: { ...unknownNotebook(), input: { notebook: "notebook-9" } },
  },
  { notebook: NOTEBOOK_ID },
);
export const draftNoteHarness = memoryHarness(
  { short: { input: { notebook: NOTEBOOK_ID, text: "Una nota" } } },
  { unknown: unknownNotebook({ text: "Una nota" }) },
);
