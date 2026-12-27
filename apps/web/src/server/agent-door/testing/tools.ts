/**
 * Dos herramientas inventadas para probar la puerta: una que lee estructura y otra que escribe un
 * borrador. Las usan las pruebas y los recorridos; la app no las carga.
 */
import { workspace } from "@mixto/db";
import { defineTool, type ToolManifest } from "@mixto/tools";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { InstalledTool } from "../registry";
import type { AgentToolServices } from "../services";

const LIMITS: ToolManifest["limits"] = {
  timeoutMs: 10_000,
  perMinute: 60,
  maxInputBytes: 10_000,
  maxReplyBytes: 10_000,
  maxItems: null,
};

/** Lo que `write_note` recibió, para saber si de verdad corrió. */
export const writtenNotes: string[] = [];

export const describeSpace = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "describe_space",
    title: { es: "Ver el espacio", en: "Describe the workspace" },
    description: "Returns the name of the workspace this key belongs to. It changes nothing.",
    effect: "read_structure",
    permissions: ["page.view"],
    limits: LIMITS,
    list: null,
  },
  input: z.strictObject({}),
  output: z.strictObject({ name: z.string() }),
  async run(_input, { actor, services }) {
    const [row] = await services.db
      .select({ name: workspace.name })
      .from(workspace)
      .where(eq(workspace.id, actor.workspaceId));
    return { output: { name: row?.name ?? "" } };
  },
});

export const writeNote = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "write_note",
    title: { es: "Escribir una nota", en: "Write a note" },
    description: "Saves a short note as a draft. A person reviews it before anything is published.",
    effect: "write_draft",
    permissions: ["page.edit"],
    limits: { ...LIMITS, perMinute: 2 },
    list: null,
  },
  input: z.strictObject({ text: z.string().max(200).describe("What the note says.") }),
  output: z.strictObject({ noteId: z.string() }),
  async run({ text }) {
    writtenNotes.push(text);
    return { output: { noteId: `note-${writtenNotes.length}` } };
  },
});

export const fakeTools: readonly InstalledTool[] = [
  { folder: "describe_space", definition: describeSpace },
  { folder: "write_note", definition: writeNote },
];
