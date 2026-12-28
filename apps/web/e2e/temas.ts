/** Lo que comparten los recorridos del tema: escribirlo en la base como lo hará el editor (F3). */
import { customTheme, type ThemeOverrides, themeDocument } from "@mixto/core";
import { withDatabase } from "./db";

/** Cambia el tema guardado de un espacio, solo en la base: esos cambios sobre el de fábrica de hoy. */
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

/** `#rrggbb` como lo entrega el navegador en un estilo calculado. */
export function rgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}
