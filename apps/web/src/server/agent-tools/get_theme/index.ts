import { defineTool, openValue } from "@mixto/tools";
import { z } from "zod";
import { READ_LIMITS } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { workspaceTheme } from "../../theme";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "get_theme",
    title: { es: "Ver el tema", en: "Read the theme" },
    description:
      "Returns the colors, fonts and other design tokens of the theme that pages of this workspace are drawn with, for light and dark mode. Pages take their colors from the theme, so do not write color values into them.",
    effect: "read_structure",
    permissions: ["page.view"],
    limits: READ_LIMITS,
    list: null,
  },
  input: z.strictObject({}),
  output: z.strictObject({ tokens: openValue("The design tokens of the active theme.") }),
  async run(_input, { actor, services }) {
    return { output: { tokens: await workspaceTheme(services.db, actor.workspaceId) } };
  },
});
