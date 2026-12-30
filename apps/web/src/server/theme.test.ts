/**
 * Condition of task 8: changing a theme color in the database changes the interface without
 * recompiling. The theme is read on each request, so reading it again is enough.
 */
import {
  type Actor,
  CURRENT_FACTORY_THEME,
  customTheme,
  defaultThemeTokensV1,
  factoryTheme,
  factoryThemeV2,
  isAppError,
  resolveTheme,
  themeDocument,
  uuidv7,
} from "@mixto/core";
import { auditLog, ensureDefaultTheme, theme, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { themeVersion } from "@/lib/compiled-theme";
import { themeCss } from "@/lib/theme-css";
import { addMember, insertUser } from "./test-helpers";
import {
  acceptFactoryTheme,
  factoryThemeOffer,
  installationTheme,
  workspaceCompiledTheme,
  workspaceTheme,
} from "./theme";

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
      .set({ tokens: themeDocument.serialize(customTheme(changed)) })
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
    // It changed a color, so it keeps the look it had: its own over Tinta, which was the factory
    // theme when it was saved, and not the new base (ADR 0213).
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
    // Without touching `updated_at`: the version is the content.
    await t.db.execute(
      sql`update theme set tokens = '{"schemaVersion": 2, "radius": 3}' where workspace_id = ${id}`,
    );
    expect((await workspaceCompiledTheme(t.db, id)).css).toContain("--mx-radius:3px;");
  });
});

describe("aceptar un tema de fábrica nuevo", () => {
  /** A change that over Tinta reads and over today's theme does not. */
  const OWN = { light: { primaryForeground: "#a8a29a" } };

  async function spaceWith(slug: string, tokens: Record<string, unknown>) {
    const workspaceId = await newWorkspace(slug);
    await ensureDefaultTheme(t.db, workspaceId);
    await t.db.update(theme).set({ tokens }).where(eq(theme.workspaceId, workspaceId));
    return workspaceId;
  }
  async function person(workspaceId: string, role: string): Promise<Actor> {
    const who = await insertUser(t.db, `${role}-${uuidv7()}@ejemplo.test`);
    return addMember(t.db, workspaceId, who.id, role);
  }
  const savedIn = async (workspaceId: string) =>
    (await t.db.select().from(theme).where(eq(theme.workspaceId, workspaceId)))[0]?.tokens;
  const offerIn = async (workspaceId: string) => {
    const offer = await factoryThemeOffer(t.db, workspaceId);
    if (!offer) throw new Error("expected an offer");
    return offer;
  };
  const failsWith = (code: string, reason?: string) => (error: unknown) =>
    isAppError(error) &&
    error.code === code &&
    (reason === undefined || error.details.reason === reason);

  it("el espacio se ve igual hasta que alguien lo acepta, y mirar la oferta no guarda nada", async () => {
    const raw = { schemaVersion: 2, ...OWN };
    const id = await spaceWith("oferta-uno", raw);
    const offer = await offerIn(id);
    expect(offer.now).toEqual(resolveTheme(OWN, 2));
    expect(offer.next).toEqual(resolveTheme(OWN));
    expect(await workspaceTheme(t.db, id)).toEqual(offer.now);
    expect(await savedIn(id)).toEqual(raw);
  });

  it("al aceptar toma el nuevo con lo suyo, deja su fila de auditoría y no queda oferta", async () => {
    const raw = { schemaVersion: 2, ...OWN };
    const id = await spaceWith("oferta-dos", raw);
    const owner = await person(id, "owner");
    const { version, target } = await offerIn(id);
    await acceptFactoryTheme(t.db, owner, { workspaceId: id, version, target });

    const saved = themeDocument.serialize(customTheme(OWN));
    expect(await savedIn(id)).toEqual(saved);
    expect(await workspaceTheme(t.db, id)).toEqual(resolveTheme(OWN));
    expect(await factoryThemeOffer(t.db, id)).toBeNull();
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.workspaceId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "theme.factory_accepted",
      actorId: owner.userId,
      before: { theme: raw },
      after: { theme: saved },
    });
  });

  it.each([
    ["sin cambios", { schemaVersion: 2 }],
    ["ya sobre el de hoy", themeDocument.serialize(customTheme({ radius: 12 }))],
    ["que no se lee entero", { schemaVersion: 2, radius: 12, light: { sparkle: "#ffffff" } }],
  ])("a un tema %s no se le ofrece nada, y tampoco se puede aceptar", async (name, raw) => {
    const id = await spaceWith(`oferta-${name.replaceAll(/[^a-z]+/g, "-")}`, raw);
    expect(await factoryThemeOffer(t.db, id)).toBeNull();
    const request = { workspaceId: id, version: themeVersion(raw), target: CURRENT_FACTORY_THEME };
    await expect(acceptFactoryTheme(t.db, await person(id, "owner"), request)).rejects.toSatisfy(
      failsWith("conflict", "theme_changed"),
    );
    expect(await savedIn(id)).toEqual(raw);
  });

  it("no acepta lo que la persona no miró: otro tema guardado u otro de fábrica", async () => {
    const id = await spaceWith("oferta-tres", { schemaVersion: 2, ...OWN });
    const owner = await person(id, "owner");
    const seen = await offerIn(id);
    const changed = { schemaVersion: 2, radius: 12 };
    await expect(
      acceptFactoryTheme(t.db, owner, { workspaceId: id, ...seen, target: seen.target + 1 }),
    ).rejects.toSatisfy(failsWith("conflict", "theme_changed"));
    await t.db.update(theme).set({ tokens: changed }).where(eq(theme.workspaceId, id));
    await expect(acceptFactoryTheme(t.db, owner, { workspaceId: id, ...seen })).rejects.toSatisfy(
      failsWith("conflict", "theme_changed"),
    );
    expect(await savedIn(id)).toEqual(changed);
  });

  it("dos personas que aceptan a la vez: una queda y la otra se entera", async () => {
    const id = await spaceWith("oferta-cuatro", { schemaVersion: 3, ...OWN });
    const people = [await person(id, "owner"), await person(id, "admin")];
    const { version, target } = await offerIn(id);
    const done = await Promise.allSettled(
      people.map((actor) => acceptFactoryTheme(t.db, actor, { workspaceId: id, version, target })),
    );
    expect(done.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.workspaceId, id));
    expect(rows).toHaveLength(1);
  });

  it("sin permiso, o desde otro espacio, no se puede", async () => {
    const raw = { schemaVersion: 2, ...OWN };
    const id = await spaceWith("oferta-cinco", raw);
    const other = await newWorkspace("oferta-seis");
    const { version, target } = await offerIn(id);
    for (const actor of [
      await person(id, "editor"),
      await person(id, "viewer"),
      await person(other, "owner"),
    ]) {
      await expect(
        acceptFactoryTheme(t.db, actor, { workspaceId: id, version, target }),
      ).rejects.toSatisfy(failsWith("forbidden"));
    }
    expect(await savedIn(id)).toEqual(raw);
  });
});
