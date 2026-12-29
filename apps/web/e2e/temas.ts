/** What the theme walkthroughs share: writing it to the database as the editor (F3) will. */
import { customTheme, type ThemeOverrides, themeDocument } from "@mixto/core";
import { withDatabase } from "./db";

/**
 * Changes the saved theme of a workspace, only in the database: those changes over today's factory
 * one.
 */
export async function guardarTema(slug: string, overrides: ThemeOverrides): Promise<void> {
  await withDatabase(async (db) => {
    const done = await db.$client.query(
      `update theme set tokens = $1::jsonb
       where is_default and workspace_id = (select id from workspace where slug = $2)`,
      [JSON.stringify(themeDocument.serialize(customTheme(overrides))), slug],
    );
    if (done.rowCount !== 1) throw new Error(`no default theme for ${slug}`);
  });
}

/** `#rrggbb` as the browser delivers it in a computed style. */
export function rgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}
