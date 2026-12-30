/**
 * Tests of the console command `reset-link` against a real database. They show that it generates a
 * single-use link that expires in 30 minutes, that it does not show or keep passwords, that it
 * leaves its audit and that the file built for the image runs alone, far from the code. The people,
 * the emails and the keys are made up.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { account, auditLog, type Database, member, passwordReset, session, user } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  completePasswordReset,
  createResetLinkAsAdmin,
  findPasswordReset,
} from "../server/auth/password-reset";
import { PASSWORD_RESET_TTL_MS } from "../server/auth/policy";
import { CREDENTIAL_PROVIDER, createUserWithPassword } from "../server/auth/users";
import { addMember, insertWorkspace, openSession } from "../server/test-helpers";
import { type CommandIo, runResetLinkCommand } from "./reset-link";

// The people of these tests are created and change their password here, in the test process: with
// the small cost (see `../server/auth/testing/cheap-password-hash`). The command, in its child
// process, does not transform passwords. The app cost on reset is tested by
// `password-storage.test.ts` (ADR 0207).
vi.mock("../server/auth/password-hash", async (importOriginal) =>
  (await import("../server/auth/testing/cheap-password-hash")).withCheapCost(
    await importOriginal(),
  ),
);

const run = promisify(execFile);

let t: TestDatabase;
let db: Database;

const APP_URL = "https://bi.example.test";
const OLD_PASSWORD = "la clave de antes 0001";
const NEW_PASSWORD = "una clave nueva y larga 2";
const CURRENCY = "XTS";
const START = new Date("2031-03-04T10:00:00Z");
const MINUTE = 60_000;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  await db.delete(passwordReset);
});

let counter = 0;
async function newPerson(options: { emailVerified?: boolean } = {}) {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona${counter}@example.test`,
    name: `Persona ${counter}`,
    password: OLD_PASSWORD,
    ...options,
  });
}

async function newWorkspace(): Promise<string> {
  counter += 1;
  return insertWorkspace(db, `espacio-${counter}`, CURRENCY);
}

/**
 * Runs the command as whoever operates would, keeping what it writes on each output. With
 * `clock: "database"` it runs without a test clock, as outside the tests.
 */
async function command(
  argv: string[],
  env: Record<string, string | undefined> = {},
  options: { clock?: "test" | "database" } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CommandIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await runResetLinkCommand(
    argv,
    { DATABASE_URL: t.url, APP_URL, ...env },
    io,
    options.clock === "database" ? undefined : () => START,
  );
  return { code, out, err, events: err.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

async function databaseNow(): Promise<Date> {
  const result = await db.execute<{ ms: number }>(
    sql`select (extract(epoch from now()) * 1000)::float8 as ms`,
  );
  return new Date(Number(result.rows[0]?.ms));
}

const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

async function passwordHashOf(userId: string) {
  const [row] = await db
    .select({ password: account.password })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER)));
  return row?.password ?? null;
}

describe("comando reset-link", () => {
  it("escribe solo el enlace, de APP_URL, y en la base queda solo su hash con 30 minutos de vida", async () => {
    const person = await newPerson();
    const before = await passwordHashOf(person.id);
    const result = await command([person.email]);

    expect(result.code).toBe(0);
    expect(result.out).toHaveLength(1);
    const link = result.out[0] ?? "";
    expect(link).toMatch(/^https:\/\/bi\.example\.test\/reset-password\/[A-Za-z0-9_-]{43}$/);
    const token = tokenOf(link);

    const rows = await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(sha256(token));
    expect(rows[0]?.origin).toBe("operator");
    expect(rows[0]?.createdBy).toBeNull();
    expect(rows[0]?.expiresAt.getTime()).toBe(START.getTime() + PASSWORD_RESET_TTL_MS);
    // It does not touch the password: the person chooses theirs on opening the link.
    expect(await passwordHashOf(person.id)).toBe(before);

    // The token only goes to standard output; the log says whose it is and until when.
    expect(result.err.join("\n")).not.toContain(token);
    expect(result.err.join("\n")).not.toContain(sha256(token));
    expect(result.events).toHaveLength(1);
    expect(result.events.at(-1)).toMatchObject({
      level: "info",
      msg: "ops.reset_link.created",
      userId: person.id,
      email: person.email,
      expiresAt: new Date(START.getTime() + PASSWORD_RESET_TTL_MS).toISOString(),
    });
  });

  it("no distingue mayúsculas ni espacios en el correo", async () => {
    const person = await newPerson();
    const result = await command([`  ${person.email.toUpperCase()} `]);
    expect(result.code).toBe(0);
    expect(await findPasswordReset(db, tokenOf(result.out[0] ?? ""), START)).toEqual({
      email: person.email,
    });
  });

  it("deja una fila de auditoría sin autor en cada espacio de la persona, sin el token", async () => {
    const person = await newPerson();
    const first = await newWorkspace();
    const second = await newWorkspace();
    await addMember(db, first, person.id, "owner");
    await addMember(db, second, person.id, "viewer");

    const result = await command([person.email]);
    const token = tokenOf(result.out[0] ?? "");
    const rows = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "password_reset.operator_link_created"));
    const mine = rows.filter((row) => row.entityId === person.id);
    expect(mine.map((row) => row.workspaceId).sort()).toEqual([first, second].sort());
    for (const row of mine) {
      expect(row.actorId).toBeNull();
      expect(row.after).toMatchObject({ email: person.email, origin: "operator" });
      expect(JSON.stringify(row)).not.toContain(token);
      expect(JSON.stringify(row)).not.toContain(sha256(token));
    }
    expect(result.events.at(-1)).toMatchObject({ auditedWorkspaces: 2 });
  });

  it("el enlace cambia la contraseña una sola vez, cierra las sesiones y queda auditado", async () => {
    const person = await newPerson();
    const workspaceId = await newWorkspace();
    await addMember(db, workspaceId, person.id, "owner");
    await openSession(db, person.id);
    const token = tokenOf((await command([person.email])).out[0] ?? "");

    const done = await completePasswordReset(
      db,
      { token, password: NEW_PASSWORD },
      new Date(START.getTime() + 5 * MINUTE),
    );
    expect(done).toMatchObject({ userId: person.id, origin: "operator", sessionsClosed: 1 });
    expect(await db.select().from(session).where(eq(session.userId, person.id))).toEqual([]);
    expect(await findPasswordReset(db, token, START)).toBeNull();
    await expect(
      completePasswordReset(db, { token, password: "otra clave distinta 33" }, START),
    ).rejects.toMatchObject({ code: "not_found" });

    const [completed] = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.action, "password_reset.completed"), eq(auditLog.entityId, person.id)),
      );
    expect(completed?.after).toMatchObject({ origin: "operator", linkCreatedBy: null });
    // A link that did not arrive by email does not count the email as checked.
    const [owner] = await db.select().from(user).where(eq(user.id, person.id));
    expect(owner?.emailVerified).toBe(false);
  });

  it("vence a los 30 minutos", async () => {
    const person = await newPerson();
    const token = tokenOf((await command([person.email])).out[0] ?? "");
    const almost = new Date(START.getTime() + PASSWORD_RESET_TTL_MS - 1000);
    const expired = new Date(START.getTime() + PASSWORD_RESET_TTL_MS);
    expect(await findPasswordReset(db, token, almost)).not.toBeNull();
    expect(await findPasswordReset(db, token, expired)).toBeNull();
    await expect(
      completePasswordReset(db, { token, password: NEW_PASSWORD }, expired),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("cuenta los 30 minutos con el reloj de la base, no con el de la máquina donde corre", async () => {
    const person = await newPerson();
    // The operator's machine believes it is another century.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2001-01-01T00:00:00Z") });
    let result: Awaited<ReturnType<typeof command>>;
    try {
      result = await command([person.email], {}, { clock: "database" });
    } finally {
      vi.useRealTimers();
    }
    expect(result.code).toBe(0);
    const [row] = await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id));
    const expected = (await databaseNow()).getTime() + PASSWORD_RESET_TTL_MS;
    const expiresAt = row?.expiresAt.getTime() ?? 0;
    expect(expiresAt).toBeLessThanOrEqual(expected);
    expect(expiresAt).toBeGreaterThan(expected - MINUTE);
    expect(result.events.at(-1)).toMatchObject({ expiresAt: row?.expiresAt.toISOString() });
    // For the app, which looks at its own clock, the link is valid.
    expect(await findPasswordReset(db, tokenOf(result.out[0] ?? ""))).toEqual({
      email: person.email,
    });
  });

  it("vale hasta que vence aunque la persona ya no esté en ningún espacio", async () => {
    // Nobody with a permission that can be lost generated it: there is nothing to check again.
    const person = await newPerson();
    const workspaceId = await newWorkspace();
    await addMember(db, workspaceId, person.id, "viewer");
    const token = tokenOf((await command([person.email])).out[0] ?? "");
    await db.delete(member).where(eq(member.userId, person.id));
    const almost = new Date(START.getTime() + PASSWORD_RESET_TTL_MS - 1000);
    expect(await findPasswordReset(db, token, almost)).toEqual({ email: person.email });
    const done = await completePasswordReset(db, { token, password: NEW_PASSWORD }, almost);
    expect(done).toMatchObject({ userId: person.id, origin: "operator" });
  });

  it("reemplaza el enlace anterior de la persona: solo sirve el último", async () => {
    const workspaceId = await newWorkspace();
    const owner = await newPerson();
    const person = await newPerson();
    const ownerActor = await addMember(db, workspaceId, owner.id, "owner");
    await addMember(db, workspaceId, person.id, "viewer");
    const fromAdmin = await createResetLinkAsAdmin(
      db,
      ownerActor,
      { workspaceId, userId: person.id },
      { mailConfigured: false, providerConfigured: false, now: START },
    );
    const first = tokenOf((await command([person.email])).out[0] ?? "");
    const second = tokenOf((await command([person.email])).out[0] ?? "");

    expect(await findPasswordReset(db, fromAdmin.token, START)).toBeNull();
    expect(await findPasswordReset(db, first, START)).toBeNull();
    expect(await findPasswordReset(db, second, START)).not.toBeNull();
  });

  it("sirve también para quien puede entrar con el proveedor de identidad", async () => {
    // Whoever operates already has the database: the administrators' rules do not limit them.
    const person = await newPerson({ emailVerified: true });
    const token = tokenOf((await command([person.email])).out[0] ?? "");
    expect(await findPasswordReset(db, token, START, { providerConfigured: true })).not.toBeNull();
  });

  it("avisa a quien opera si la persona entra con el proveedor, y genera el enlace igual", async () => {
    // That person would not notice a new password: whoever operates has to know it before
    // delivering.
    const person = await newPerson();
    await db
      .insert(account)
      .values({ userId: person.id, providerId: "oidc", accountId: `sub-${person.id}` });
    const result = await command([person.email]);

    expect(result.code).toBe(0);
    expect(result.out).toHaveLength(1);
    const token = tokenOf(result.out[0] ?? "");
    expect(await findPasswordReset(db, token, START, { providerConfigured: true })).not.toBeNull();
    expect(result.events).toMatchObject([
      { level: "info", msg: "ops.reset_link.created", userId: person.id },
      { level: "warn", msg: "ops.reset_link.signs_in_with_provider", userId: person.id },
    ]);
    expect(result.err.join("\n")).not.toContain(token);
  });

  it("un correo sin cuenta: termina con 1, no escribe enlace ni guarda nada", async () => {
    const result = await command(["nadie@example.test"]);
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.events).toMatchObject([{ level: "error", msg: "ops.reset_link.no_account" }]);
    expect(await db.select().from(passwordReset)).toEqual([]);
  });

  it("llamado sin correo, con dos o con una opción: termina con 2 y dice cómo se usa", async () => {
    for (const argv of [[], ["a@example.test", "b@example.test"], ["--help"], ["persona"]]) {
      const result = await command(argv);
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.out).toEqual([]);
      expect(result.events).toMatchObject([{ msg: "ops.reset_link.usage" }]);
    }
  });

  it("sin DATABASE_URL o APP_URL válidos no se conecta, y nombra cada variable", async () => {
    const result = await command(["persona@example.test"], {
      DATABASE_URL: "",
      APP_URL: "bi.example.test",
    });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.events).toMatchObject([
      {
        msg: "ops.reset_link.config_invalid",
        problems: expect.arrayContaining([
          { variable: "DATABASE_URL", problem: "is missing" },
          expect.objectContaining({ variable: "APP_URL" }),
        ]),
      },
    ]);
  });

  it("con la base en otra máquina sin cifrar no se conecta", async () => {
    const result = await command(["persona@example.test"], {
      DATABASE_URL: "postgres://mixto:clave-de-la-base-0042@base.example.test:5432/mixto",
    });
    expect(result.code).toBe(1);
    expect(result.events).toMatchObject([
      {
        msg: "ops.reset_link.config_invalid",
        problems: [expect.objectContaining({ variable: "DATABASE_URL" })],
      },
    ]);
    expect(result.err.join("\n")).not.toContain("clave-de-la-base-0042");
  });

  it("si la base no responde, el registro no muestra la clave de la base", async () => {
    const result = await command(["persona@example.test"], {
      DATABASE_URL: "postgres://mixto:clave-de-la-base-0042@127.0.0.1:1/mixto",
    });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.events.at(-1)).toMatchObject({ msg: "ops.reset_link.failed" });
    expect(result.err.join("\n")).not.toContain("clave-de-la-base-0042");
  });
});

describe("el archivo armado para la imagen", () => {
  it("corre solo con Node, lejos del código y sus dependencias", { timeout: 60_000 }, async () => {
    const person = await newPerson();
    const here = fileURLToPath(new URL("../..", import.meta.url));
    const built = await mkdtemp(join(tmpdir(), "mixto-ops-build-"));
    const alone = await mkdtemp(join(tmpdir(), "mixto-ops-run-"));
    try {
      await run(process.execPath, [join(here, "build-ops.mjs"), built]);
      await copyFile(join(built, "reset-link.mjs"), join(alone, "reset-link.mjs"));
      const { stdout, stderr } = await run(process.execPath, ["reset-link.mjs", person.email], {
        cwd: alone,
        // As in the image: only the installation variables.
        env: { NODE_ENV: "production", PATH: process.env.PATH, DATABASE_URL: t.url, APP_URL },
      });
      const lines = stdout.trim().split("\n");
      expect(lines).toHaveLength(1);
      const token = tokenOf(lines[0] ?? "");
      expect(lines[0]).toBe(`${APP_URL}/reset-password/${token}`);
      expect(stderr).not.toContain(token);
      expect(await findPasswordReset(db, token)).toEqual({ email: person.email });
    } finally {
      await rm(built, { recursive: true, force: true });
      await rm(alone, { recursive: true, force: true });
    }
  });
});
