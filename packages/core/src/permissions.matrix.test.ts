/**
 * Permission matrix: the 11 actions of F0, the 2 of the data access contract (ADR 0032), that of
 * verifying (ADR 0239) and that of using the data (ADR 0393), by 5 roles: 75 cells. Each cell is a
 * test.
 *
 * The matrix is written by hand, apart from the role lists of the code: it is the copy of the table
 * approved in the plan. If someone changes a role without changing the matrix, the cell fails.
 */
import { describe, expect, it } from "vitest";
import {
  type Actor,
  actorFromMember,
  BUILT_IN_ROLE_KEYS,
  type BuiltInRoleKey,
  can,
  decide,
  PERMISSION_KEYS,
  PERMISSIONS,
  type Permission,
  type Resource,
} from "./permissions";

const S = true;
const N = false;

/** Permission, action in words, and whether it can: owner, administrator, editor, page editor, reader. */
const MATRIX: readonly (readonly [
  Permission,
  string,
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
])[] = [
  ["page.view", "ver páginas publicadas a las que tiene acceso", S, S, S, S, S],
  ["agent.use", "usar el agente", S, S, S, S, S],
  ["page.edit", "crear y editar páginas", S, S, S, S, N],
  ["query.use", "ver los datos publicados y usarlos en páginas", S, S, S, S, N],
  ["query.edit", "crear y editar consultas guardadas", S, S, S, N, N],
  ["connection.manage", "crear y editar conexiones", S, S, N, N, N],
  ["appearance.edit", "editar tema y navegación", S, S, N, N, N],
  ["agent.configure", "configurar el agente", S, S, N, N, N],
  ["member.manage", "invitar, cambiar roles y quitar miembros", S, S, N, N, N],
  ["audit.view", "ver auditoría y uso", S, S, N, N, N],
  ["workspace.configure", "cambiar ajustes del espacio de trabajo", S, S, N, N, N],
  ["workspace.own", "transferir la propiedad o borrar el espacio", S, N, N, N, N],
  ["data_access.manage", "definir atributos, sus valores y las políticas de acceso", S, S, N, N, N],
  ["sensitive_data.view", "ver el valor de las columnas sensibles", S, S, N, N, N],
  ["content.verify", "marcar algo como verificado y quitar la marca", S, S, N, N, N],
];

const ROLE_NAMES: Record<BuiltInRoleKey, string> = {
  owner: "propietario",
  admin: "administrador",
  editor: "editor",
  page_editor: "editor de páginas",
  viewer: "lector",
};

const HOME = "0193a000-0000-7000-8000-000000000001";
const ELSEWHERE = "0193a000-0000-7000-8000-000000000002";

const actorWith = (role: string, workspaceId = HOME): Actor =>
  actorFromMember({ userId: "0193a000-0000-7000-8000-0000000000aa", workspaceId, role });

/** A resource of the type the permission expects, in the asked workspace. */
function resourceFor(permission: Permission, workspaceId: string): Resource {
  const type = PERMISSIONS[permission].on;
  return type === "workspace"
    ? { type, workspaceId }
    : { type, workspaceId, id: "0193a000-0000-7000-8000-0000000000bb" };
}

const CELLS = MATRIX.flatMap(([permission, action, ...allowed]) =>
  BUILT_IN_ROLE_KEYS.map((role, column) => ({
    permission,
    action,
    role,
    roleName: ROLE_NAMES[role],
    expected: allowed[column] === true,
  })),
);

describe("matriz de permisos", () => {
  it("cubre todos los permisos del catálogo y los cinco roles: 75 celdas", () => {
    expect(MATRIX.map(([permission]) => permission)).toEqual(PERMISSION_KEYS);
    expect(BUILT_IN_ROLE_KEYS).toEqual(["owner", "admin", "editor", "page_editor", "viewer"]);
    expect(CELLS).toHaveLength(75);
    expect(new Set(CELLS.map((c) => `${c.permission}/${c.role}`)).size).toBe(75);
  });

  describe.each(CELLS)("$roleName: $action", ({ permission, role, expected }) => {
    it(expected ? "puede" : "no puede", () => {
      const decision = decide(actorWith(role), permission, resourceFor(permission, HOME));
      expect(can(actorWith(role), permission, resourceFor(permission, HOME))).toBe(expected);
      expect(decision).toEqual(
        expected ? { allowed: true } : { allowed: false, reason: "missing_permission" },
      );
    });

    it("nunca puede en otro espacio de trabajo", () => {
      expect(decide(actorWith(role), permission, resourceFor(permission, ELSEWHERE))).toEqual({
        allowed: false,
        reason: "other_workspace",
      });
      expect(decide(actorWith(role, ELSEWHERE), permission, resourceFor(permission, HOME))).toEqual(
        { allowed: false, reason: "other_workspace" },
      );
    });

    it("nunca puede quien no es miembro", () => {
      expect(decide(null, permission, resourceFor(permission, HOME))).toEqual({
        allowed: false,
        reason: "not_member",
      });
    });
  });
});
