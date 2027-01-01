/**
 * Each event of the security log is born at a single point, and no 403 or "no permission" screen
 * escapes it (SR-07, ADR 0122). These tests read the app code: if someone adds a route, an action
 * or a screen that shows a denied permission without going through `registerDenied` / `Forbidden`,
 * or writes a security line by hand, they fail.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SECURITY_LOG_LIMITS } from "./policy";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "..");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = walk(src).map((path) => ({
  path,
  name: relative(src, path),
  text: readFileSync(path, "utf8"),
}));
const only = (pattern: RegExp) => files.filter((file) => pattern.test(file.text));

describe("cada evento nace en un solo punto", () => {
  it("los nombres de los eventos de seguridad solo se escriben en security-log.ts y en su política", () => {
    for (const event of Object.keys(SECURITY_LOG_LIMITS)) {
      const where = only(new RegExp(`["'\`]${event.replace(".", "\\.")}["'\`]`)).map(
        (file) => file.name,
      );
      expect(where.sort(), event).toEqual(
        ["server/auth/policy.ts", "server/auth/security-log.ts"].sort(),
      );
    }
  });
});

describe("ninguna acción del servidor traga un 403 sin anotarlo", () => {
  /**
   * Each "use server" file of the app. Those that can receive a `403` from what they call note with
   * `registerActionDenied`. The others say why not: they call nothing that throws `forbidden`. A
   * new file is in no list and the test fails until it is decided.
   */
  const REGISTERING = [
    "app/(public)/invite/[token]/actions.ts",
    "app/w/[slug]/settings/actions.ts",
  ];
  const WITHOUT_PERMISSION_CHECKS: Record<string, string> = {
    "app/actions/preferences.ts":
      "guarda las preferencias de quien tiene sesión; no decide permisos",
    "app/(public)/setup/actions.ts":
      "primer arranque: sin sesión ni permisos; su rechazo es un 404",
    "app/(public)/forgot-password/actions.ts": "pide un enlace sin sesión; no decide permisos",
    "app/(public)/reset-password/[token]/actions.ts":
      "usa un enlace de un solo uso; no decide permisos",
    "app/account/actions.ts":
      "actúa solo sobre la cuenta de quien tiene sesión; no decide permisos",
    "server/auth/actions.ts": "entrar y confirmar un enlace; sus rechazos son fallos de entrada",
  };

  const actions = files.filter((file) => /^\s*["']use server["']/.test(file.text));

  it("cada archivo de acciones está en una de las dos listas", () => {
    expect(actions.map((file) => file.name).sort()).toEqual(
      [...REGISTERING, ...Object.keys(WITHOUT_PERMISSION_CHECKS)].sort(),
    );
  });

  it("los que reciben un 403 llaman a registerActionDenied", () => {
    for (const name of REGISTERING) {
      expect(actions.find((file) => file.name === name)?.text, name).toMatch(
        /registerActionDenied\(/,
      );
    }
  });

  it("en esos archivos, ningún catch devuelve un resultado sin anotar el 403 antes", () => {
    for (const name of REGISTERING) {
      const text = actions.find((file) => file.name === name)?.text ?? "";
      const blocks = text.split("catch (error) {").slice(1);
      expect(blocks.length, name).toBeGreaterThan(0);
      for (const block of blocks) {
        expect(block.slice(0, 400), name).toMatch(/errorKey\(|registerActionDenied\(|noteDenied\(/);
      }
    }
    const settings = actions.find((file) => file.name === REGISTERING[1])?.text ?? "";
    expect(settings).toMatch(/async function errorKey\([^)]*\)[^{]*\{\s*await noteDenied\(/);
  });

  it("los demás no llaman a nada que decida permisos ni lancen forbidden", () => {
    for (const name of Object.keys(WITHOUT_PERMISSION_CHECKS)) {
      const text = actions.find((file) => file.name === name)?.text ?? "";
      expect(text, name).not.toMatch(
        /assertCan|assertAllowed|getWorkspaceContext|createInvitation|acceptInvitation|setMemberRole|removeMember|"forbidden"/,
      );
    }
  });
});

describe("ningún 403 se escapa", () => {
  it("quien convierte un `forbidden` en respuesta o en aviso pasa por registerDenied", () => {
    // Whoever compares a code with "forbidden" is handling it: they note it or are the point
    // itself.
    const treating = only(/(?:===|!==|==|case)\s*"forbidden"/).filter(
      (file) => !file.name.startsWith("components/") && !file.name.startsWith("lib/"),
    );
    expect(treating.length).toBeGreaterThan(0);
    for (const file of treating) {
      expect(file.text, file.name).toMatch(/registerActionDenied|registerDenied/);
    }
  });

  it("toda ruta de la API de un espacio corre dentro de handleApi, que anota el 403", () => {
    const routes = files.filter(
      (file) => file.name.startsWith("app/api/w/") && file.name.endsWith("route.ts"),
    );
    expect(routes.length).toBeGreaterThan(20);
    for (const route of routes) expect(route.text, route.name).toMatch(/handleApi\(/);
    const api = files.find((file) => file.name === "server/api.ts");
    expect(api?.text).toMatch(/getSecurityLog\(\)\.registerDenied\(/);
  });

  it("las rutas que no usan handleApi no devuelven un 403 por su cuenta", () => {
    const outside = files.filter(
      (file) =>
        file.name.startsWith("app/api/") &&
        file.name.endsWith("route.ts") &&
        !file.name.startsWith("app/api/w/"),
    );
    expect(outside.map((file) => file.name).sort()).toEqual([
      "app/api/auth/oidc/callback/[provider]/route.ts",
      "app/api/auth/oidc/callback/route.ts",
      "app/api/auth/oidc/start/route.ts",
      "app/api/auth/oidc/wait/route.ts",
      "app/api/auth/sign-out/route.ts",
      "app/api/health/route.ts",
      "app/api/internal/tick/route.ts",
      // The agents' door. Its only 403 is the cross-site one, which the pre-step already notes; a
      // permission denied to a tool is noted by `server/agent-door/door.ts`.
      "app/api/mcp/route.ts",
    ]);
    for (const route of outside) {
      expect(route.text, route.name).not.toMatch(/forbidden|status:\s*403|errorResponse/);
    }
  });

  it("errorResponse solo se llama desde api.ts, junto a handleApi", () => {
    const callers = only(/\berrorResponse\(/).map((file) => file.name);
    expect(callers).toEqual(["server/api.ts"]);
  });

  it("el único lugar donde se dibuja 'sin permiso' es Forbidden, y anota antes de dibujar", () => {
    const keys = only(/forbiddenTitle|forbiddenBody|states\.forbidden/).map((file) => file.name);
    expect(keys).toEqual(["components/forbidden.tsx"]);
    const forbidden = files.find((file) => file.name === "components/forbidden.tsx");
    expect(forbidden?.text).toMatch(/await registerPageDenied\([\s\S]*getTranslations/);
  });

  it("cada página que muestra Forbidden dice quién pide y qué permiso le faltó", () => {
    const uses = files.flatMap((file) =>
      [...file.text.matchAll(/<Forbidden\b[^>]*\/>/g)].map((match) => ({
        name: file.name,
        tag: match[0],
      })),
    );
    expect(uses.length).toBeGreaterThanOrEqual(11);
    for (const use of uses) {
      expect(use.tag, use.name).toMatch(/\bctx=\{ctx\}/);
      expect(use.tag, use.name).toMatch(/\bpermission="[a-z]+\.[a-z]+"/);
    }
    // And there is no other way to import it and draw it without those properties.
    const bare = only(/<Forbidden\s*\/>/).map((file) => file.name);
    expect(bare).toEqual([]);
  });
});
