/**
 * Condición de la tarea 8: cambiar un color del tema en la base cambia la interfaz sin
 * recompilar. El tema se lee en cada petición, así que basta con leerlo otra vez.
 */
import {
  defaultThemeTokensV1,
  factoryTheme,
  factoryThemeV2,
  themeDocument,
  uuidv7,
} from "@mixto/core";
import { ensureDefaultTheme, theme, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { themeCss } from "@/lib/theme-css";
import { installationTheme, workspaceCompiledTheme, workspaceTheme } from "./theme";

let t: TestDatabase;

async function newWorkspace(slug: string): Promise<string> {
  const id = uuidv7();
  await t.db.insert(workspace).values({
    id,
    slug,
    name: slug,
    timezone: "Etc/UTC",
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
  return id;
}

beforeAll(async () => {
  t = await createTestDatabase();
});

afterAll(async () => {
  await t?.drop();
});

describe("tema leído desde la base", () => {
  it("sin espacios, las pantallas de afuera usan el tema de fábrica", async () => {
    expect(await installationTheme(t.db)).toEqual(factoryTheme);
  });

  it("un color cambiado en la base aparece en la hoja de la petición siguiente", async () => {
    const id = await newWorkspace("tema-uno");
    await ensureDefaultTheme(t.db, id);
    const before = themeCss(await workspaceTheme(t.db, id));
    expect(before).toContain(`--mx-primary:${factoryTheme.light.primary};`);

    const changed = structuredClone(factoryTheme);
    changed.light.primary = "#0f766e";
    await t.db
      .update(theme)
      .set({ tokens: themeDocument.serialize(changed) })
      .where(eq(theme.workspaceId, id));

    const after = themeCss(await workspaceTheme(t.db, id));
    expect(after).toContain("--mx-primary:#0f766e;");
    expect(after).not.toContain(`--mx-primary:${factoryTheme.light.primary};`);
  });

  it("las pantallas de afuera usan el tema del primer espacio", async () => {
    const tokens = await installationTheme(t.db);
    expect(tokens.light.primary).toBe("#0f766e");
  });

  it("un espacio sin tema guardado usa el de fábrica", async () => {
    const id = await newWorkspace("tema-dos");
    expect(await workspaceTheme(t.db, id)).toEqual(factoryTheme);
  });

  it("un tema dañado en la base no deja la pantalla sin colores", async () => {
    const id = await newWorkspace("tema-tres");
    await ensureDefaultTheme(t.db, id);
    await t.db.execute(
      sql`update theme set tokens = '{"schemaVersion": 1, "light": "roto"}' where workspace_id = ${id}`,
    );
    expect(await workspaceTheme(t.db, id)).toEqual(factoryTheme);
  });

  it("un tema guardado con la versión 1 se sigue leyendo", async () => {
    const id = await newWorkspace("tema-cuatro");
    await ensureDefaultTheme(t.db, id);
    const v1 = structuredClone(defaultThemeTokensV1);
    v1.dark.primary = "#14b8a6";
    await t.db
      .update(theme)
      .set({ tokens: { schemaVersion: 1, ...v1 } })
      .where(eq(theme.workspaceId, id));
    const compiled = await workspaceCompiledTheme(t.db, id);
    expect(compiled.ignored).toEqual([]);
    // Cambió un color, así que conserva el aspecto que tenía: lo suyo sobre Tinta, que era el tema
    // de fábrica cuando se guardó, y no la base nueva (ADR 0213).
    expect(compiled.tokens.dark).toMatchObject({ ...factoryThemeV2.dark, primary: "#14b8a6" });
    expect(compiled.tokens.light).toMatchObject(factoryThemeV2.light);
    expect(compiled.tokens.light.background).not.toBe(factoryTheme.light.background);
  });

  it("un tema de la versión 1 que nadie tocó pasa al de fábrica de hoy", async () => {
    const id = await newWorkspace("tema-cuatro-b");
    await ensureDefaultTheme(t.db, id);
    await t.db
      .update(theme)
      .set({ tokens: { schemaVersion: 1, ...defaultThemeTokensV1 } })
      .where(eq(theme.workspaceId, id));
    const compiled = await workspaceCompiledTheme(t.db, id);
    expect(compiled.ignored).toEqual([]);
    expect(compiled.tokens).toEqual(factoryTheme);
  });

  it("un token desconocido en la base deja fuera solo ese token", async () => {
    const id = await newWorkspace("tema-cinco");
    await ensureDefaultTheme(t.db, id);
    await t.db.execute(
      sql`update theme set tokens = '{"schemaVersion": 2, "light": {"primary": "#0f766e", "sparkle": "#ffffff"}}' where workspace_id = ${id}`,
    );
    const compiled = await workspaceCompiledTheme(t.db, id);
    expect(compiled.ignored).toEqual(["light.sparkle"]);
    expect(compiled.tokens.light.primary).toBe("#0f766e");
    expect(compiled.css).not.toContain("sparkle");
  });

  it("un cambio escrito directo en la base se ve en la petición siguiente, con la caché puesta", async () => {
    const id = await newWorkspace("tema-seis");
    await ensureDefaultTheme(t.db, id);
    const first = await workspaceCompiledTheme(t.db, id);
    expect(await workspaceCompiledTheme(t.db, id)).toBe(first);
    // Sin tocar `updated_at`: la versión es el contenido.
    await t.db.execute(
      sql`update theme set tokens = '{"schemaVersion": 2, "radius": 3}' where workspace_id = ${id}`,
    );
    expect((await workspaceCompiledTheme(t.db, id)).css).toContain("--mx-radius:3px;");
  });
});
