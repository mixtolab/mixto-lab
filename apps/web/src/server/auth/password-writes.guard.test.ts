/**
 * Toda contraseña que se guarda sale de un solo punto, `hashPassword`, y cada lugar que la
 * transforma o la escribe se prueba con el costo de la app (ADR 0207). Estas pruebas leen el
 * código; la que exige haber pasado por cada lugar corre al final de `password-storage.test.ts`,
 * que es donde el hash tiene el costo de verdad.
 *
 * Por qué: desde el ADR 0207 las pruebas que crean cuentas o entran usan el costo chico. Un camino
 * nuevo que escribiera una contraseña nacería con una prueba de costo chico, y nada obligaría a
 * sumarlo a `password-storage`. Ahora la lista sale del código: el camino nuevo aparece solo, y
 * `password-storage` da rojo hasta que lo recorra.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appCallerIn,
  appSources,
  blankComments,
  forbiddenPasswordForms,
  hashCallSites,
  passwordWriteSites,
  type SourceFile,
  SRC,
} from "./testing/password-writers";
import { REAL_COST } from "./testing/real-cost";

const files = appSources();

/** Los archivos de prueba de `src`, sin comentarios. */
function walkTests(root: string): SourceFile[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.test\.tsx?$/.test(name))
    .map((name) => ({
      name: name.split("\\").join("/"),
      text: blankComments(readFileSync(join(root, name), "utf8")),
    }));
}
const only = (pattern: RegExp) =>
  files.filter((file) => pattern.test(file.text)).map((file) => file.name);

describe("el lector encuentra los lugares", () => {
  const sample = (text: string): SourceFile[] => [
    { name: "server/x.ts", text: blankComments(text) },
  ];

  it("cada llamada a hashPassword, pero no la de un comentario ni un método con el mismo nombre", () => {
    const text = [
      'import { hashPassword } from "./password-hash";', // 1
      "// antes: hashPassword(clave)", // 2
      "/* hashPassword(", // 3
      "   otra) */", // 4
      "const a = await hashPassword(input.password);", // 5
      "const b = await other.hashPassword(input.password);", // 6
      'const url = "http://x"; const c = hashPassword (x, { whenFull: "wait" });', // 7
    ].join("\n");
    expect(hashCallSites(sample(text))).toEqual(["server/x.ts:5", "server/x.ts:7"]);
  });

  it("cada escritura de la contraseña de account, también en varias líneas y abreviada", () => {
    const text = [
      "await tx.update(account).set({ password: passwordHash }).where(w);", // 1
      "const changed = await tx", // 2
      "  .update(account)", // 3
      "  .set({ password: upgraded })", // 4
      "  .where(w);", // 5
      "await executor.insert(account).values({", // 6
      "  userId,", // 7
      "  password,", // 8
      "});", // 9
      "await tx.insert(account).values({ userId, providerId, accountId });", // 10
      "await tx.update(user).set({ password: x });", // 11
      "await tx.update(account).set({ passwordHint: x });", // 12
    ].join("\n");
    expect(passwordWriteSites(sample(text))).toEqual([
      "server/x.ts:1",
      "server/x.ts:3",
      "server/x.ts:6",
    ]);
  });

  it("el lugar de una pila es el primero de la app, no la prueba ni la librería", () => {
    const stack = [
      "Error",
      `    at Object.hashPassword (${SRC}server/auth/password-storage.test.ts:40:21)`,
      `    at createUserWithPassword (${SRC}server/auth/users.ts:111:26)`,
      `    at async newPerson (${SRC}server/auth/password-storage.test.ts:80:3)`,
    ].join("\n");
    expect(appCallerIn(stack)).toBe("server/auth/users.ts:111");
    expect(appCallerIn("Error\n    at run (/x/node_modules/drizzle-orm/pg-core/db.js:1:1)")).toBe(
      null,
    );
  });

  it("cada forma que el lector no ve se prohíbe, y lo que sí ve pasa", () => {
    // Cada ejemplo, solo, tiene que dar al menos una prohibición: si alguna regla dejara de
    // atraparlo, esta prueba lo dice (ADR 0207).
    const forbidden: Record<string, string> = {
      "objeto con ...": "await tx.update(account).set({ ...changes }).where(w);",
      "objeto sin {": "await tx.update(account).set(changes).where(w);",
      "objeto por un ternario": "await tx.insert(account).values(ok ? { password } : {});",
      "lista en values": "await tx.insert(account).values([{ userId, password }]);",
      "clave entre comillas": 'await tx.update(account).set({ "password": x });',
      "clave entre comillas simples": "await tx.update(account).set({ note, 'password': x });",
      "clave calculada": "await tx.update(account).set({ [column]: x });",
      "cadena partida": "const q = tx.update(account);\nawait q.set({ password: x });",
      "insert seguido de otra cosa": "await tx.insert(account).select(query);",
      onConflictDoUpdate:
        "await tx.insert(account).values({ userId }).onConflictDoUpdate({ target, set: { password } });",
      "SQL con la columna de drizzle":
        // biome-ignore lint/suspicious/noTemplateCurlyInString: es código de ejemplo, no una plantilla.
        "await db.execute(sql`update ${account} set ${account.password} = ${x}`);",
      "SQL con el esquema":
        "await db.execute(sql.raw('insert into public.account (id) values (1)'));",
      "SQL con comillas": "await db.execute(sql.raw('update \"account\" set note = 1'));",
      "SQL con password en segundo lugar":
        "await client.query('update x set note = 1, password = $1');",
      "internalAdapter que escribe":
        "await ctx.context.internalAdapter.updatePassword(userId, hash);",
      "internalAdapter suelto": "const { internalAdapter } = ctx.context;",
      "password.hash de la librería": "const hash = await ctx.context.password.hash(x);",
      "password.hash desarmado": "const { password } = ctx.context;\nawait password.hash(x);",
      $context: "const context = await auth.$context;",
    };
    for (const [form, text] of Object.entries(forbidden)) {
      expect(forbiddenPasswordForms(sample(text)).length, form).toBeGreaterThan(0);
    }
    const allowed = [
      "await tx.update(account).set({ password: passwordHash, updatedAt: now }).where(w);",
      'await tx.insert(account).values({ userId, note: ok ? "a" : "b" }).onConflictDoNothing();',
      "await tx.delete(account).where(w);",
      "await tx.update(user).set({ ...changes });",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: es código de ejemplo, no una plantilla.
      "const rows = await db.execute(sql`select 1 from ${user}`);",
    ].join("\n");
    expect(forbiddenPasswordForms(sample(allowed))).toEqual([]);
    // El adaptador, solo con lo que tiene su archivo en la lista.
    const session = "await ctx.context.internalAdapter.findSession(token);";
    expect(forbiddenPasswordForms(sample(session))).not.toEqual([]);
    expect(
      forbiddenPasswordForms([{ name: "server/auth/start-session.ts", text: session }]),
    ).toEqual([]);
  });

  it("en la app hay lugares de los dos tipos", () => {
    // Si el lector dejara de encontrar, la prueba de password-storage pasaría sin exigir nada.
    expect(hashCallSites().length).toBeGreaterThanOrEqual(4);
    expect(passwordWriteSites().length).toBeGreaterThanOrEqual(5);
  });
});

describe("el hash que se guarda sale solo de hashPassword", () => {
  it("nadie más transforma: ni scrypt, ni createPasswordHasher, ni better-auth/crypto", () => {
    expect(only(/\bscrypt(Sync)?\b|createPasswordHasher\(/)).toEqual([
      "server/auth/password-hash.ts",
    ]);
    // De better-auth/crypto solo se usa lo que no toca contraseñas.
    for (const file of files) {
      for (const match of file.text.matchAll(
        /import\s*\{([^}]*)\}\s*from\s*["']better-auth\/crypto["']/g,
      )) {
        const names = (match[1] ?? "").split(",").map((name) => name.trim().split(/\s+/)[0]);
        expect(names, file.name).toEqual(["generateRandomString"]);
      }
    }
  });

  it("password-hash.ts no escribe en la base", () => {
    const text = files.find((file) => file.name === "server/auth/password-hash.ts")?.text;
    expect(text).toMatch(/export const hashPassword\b/);
    expect(text).not.toMatch(/@mixto\/db|drizzle-orm/);
  });

  it("no hay ninguna forma de escribir la contraseña que el lector no vea", () => {
    // Las formas que passwordWriteSites no sabe leer no se leen: se prohíben (ADR 0207). Entre
    // ellas, el SQL escrito a mano, el objeto que no está a la vista, la cadena partida,
    // onConflictDoUpdate y el internalAdapter de better-auth fuera de su lista.
    expect(forbiddenPasswordForms(files)).toEqual([]);
  });

  it("account se escribe por su nombre, que es lo que el lector ve", () => {
    // Con otro nombre (`account as cuentas`), una escritura de la contraseña no aparecería en
    // passwordWriteSites ni en forbiddenPasswordForms.
    expect(only(/\baccount\s+as\s+\w+/)).toEqual([]);
  });

  it("de better-auth se llama solo a lo que no escribe contraseñas, y su manejador no se expone", () => {
    // Cambiar, poner o restablecer la contraseña con la librería escribiría el hash por su cuenta
    // (con `password.hash` de auth.ts), sin pasar por las escrituras que se buscan aquí.
    const used = new Set(
      files.flatMap((file) => [...file.text.matchAll(/\.api\.(\w+)\(/g)].map((match) => match[1])),
    );
    expect([...used].sort()).toEqual(
      ["getSession", "sessionCookie", "signInEmail", "signOut", "startSession"].sort(),
    );
    expect(only(/toNextJsHandler|\bauth\.handler\b/)).toEqual([]);
  });

  it("ningún archivo de la app importa lo de testing/, donde vive el costo chico", () => {
    expect(only(/(?:from|import)\s*\(?\s*["'](?:\.{1,2}\/|@\/)(?:[^"']*\/)?testing\//)).toEqual([]);
  });

  it("los paquetes no escriben contraseñas ni las transforman", () => {
    // `apps/web` no se importa desde ningún paquete: un paquete no puede llamar a hashPassword.
    const root = join(SRC, "..", "..", "..", "packages");
    const packages = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(root, entry.name, "src"));
    const sources = packages.flatMap((dir) => {
      try {
        return readdirSync(dir, { recursive: true, encoding: "utf8" })
          .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
          .map((name) => ({
            name: `${dir}/${name}`,
            text: blankComments(readFileSync(join(dir, name), "utf8")),
          }));
      } catch {
        return [];
      }
    });
    expect(sources.length).toBeGreaterThan(100);
    expect(passwordWriteSites(sources)).toEqual([]);
    expect(forbiddenPasswordForms(sources)).toEqual([]);
    expect(
      sources.filter((file) => /\bscrypt(Sync)?\b/.test(file.text)).map((f) => f.name),
    ).toEqual([]);
  });
});

describe("el costo real va solo donde se prueba el costo", () => {
  const tests = walkTests(SRC);

  it("real-cost-watch corre antes de cada archivo de prueba de la app, primero en la lista", () => {
    // Primero, para que su afterAll corra al final: si lanza, la compuerta ya soltó su reserva.
    const config = readFileSync(join(SRC, "..", "vitest.config.ts"), "utf8");
    expect(config).toMatch(
      /setupFiles:\s*\[\s*"\.\/src\/server\/auth\/testing\/real-cost-watch\.ts",\s*\.\.\.gate\.setupFiles\s*\]/,
    );
  });

  it("los archivos con el costo real son los de su lista, y existen", () => {
    for (const name of Object.keys(REAL_COST)) {
      expect(
        tests.some((file) => file.name === name),
        name,
      ).toBe(true);
      const text = tests.find((file) => file.name === name)?.text ?? "";
      expect(text, name).not.toMatch(/withCheapCost\(/);
    }
  });
});

describe("password-storage.test.ts exige el costo de la app en cada lugar", () => {
  const storage = readFileSync(join(SRC, "server/auth/password-storage.test.ts"), "utf8");

  it("no usa el costo chico y mira el de la app en lo guardado", () => {
    expect(storage).not.toMatch(/cheap-password-hash|withCheapCost|CHEAP_COST/);
    expect(storage).toMatch(/\$scrypt\\\$ln=17,r=8,p=1/);
  });

  it("observa sin reemplazar: el hashPassword que corre es el de la app", () => {
    expect(storage).toMatch(/return real\.hashPassword\(/);
  });

  it("termina exigiendo haber pasado por cada lugar que encuentra el lector", () => {
    expect(storage).toMatch(/hashCallSites\(\)/);
    expect(storage).toMatch(/passwordWriteSites\(\)/);
  });
});
