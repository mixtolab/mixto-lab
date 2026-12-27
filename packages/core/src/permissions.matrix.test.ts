/**
 * Matriz de permisos: las 11 acciones de F0, las 2 del contrato de acceso a datos (ADR 0032) y la
 * de verificar (ADR 0239), por 4 roles: 56 celdas. Cada celda es una prueba.
 *
 * La matriz está escrita a mano, aparte de las listas de roles del código: es la copia de la
 * tabla aprobada en el plan. Si alguien cambia un rol sin cambiar la matriz, falla la celda.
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

/** Permiso, acción en palabras, y si puede: propietario, administrador, editor, lector. */
const MATRIX: readonly (readonly [Permission, string, boolean, boolean, boolean, boolean])[] = [
  ["page.view", "ver páginas publicadas a las que tiene acceso", S, S, S, S],
  ["agent.use", "usar el agente", S, S, S, S],
  ["page.edit", "crear y editar páginas", S, S, S, N],
  ["query.edit", "crear y editar consultas guardadas", S, S, S, N],
  ["connection.manage", "crear y editar conexiones", S, S, N, N],
  ["appearance.edit", "editar tema y navegación", S, S, N, N],
  ["agent.configure", "configurar el agente", S, S, N, N],
  ["member.manage", "invitar, cambiar roles y quitar miembros", S, S, N, N],
  ["audit.view", "ver auditoría y uso", S, S, N, N],
  ["workspace.configure", "cambiar ajustes del espacio de trabajo", S, S, N, N],
  ["workspace.own", "transferir la propiedad o borrar el espacio", S, N, N, N],
  ["data_access.manage", "definir atributos, sus valores y las políticas de acceso", S, S, N, N],
  ["sensitive_data.view", "ver el valor de las columnas sensibles", S, S, N, N],
  ["content.verify", "marcar algo como verificado y quitar la marca", S, S, N, N],
];

const ROLE_NAMES: Record<BuiltInRoleKey, string> = {
  owner: "propietario",
  admin: "administrador",
  editor: "editor",
  viewer: "lector",
};

const HOME = "0193a000-0000-7000-8000-000000000001";
const ELSEWHERE = "0193a000-0000-7000-8000-000000000002";

const actorWith = (role: string, workspaceId = HOME): Actor =>
  actorFromMember({ userId: "0193a000-0000-7000-8000-0000000000aa", workspaceId, role });

/** Un recurso del tipo que el permiso espera, en el espacio pedido. */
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
  it("cubre todos los permisos del catálogo y los cuatro roles: 56 celdas", () => {
    expect(MATRIX.map(([permission]) => permission)).toEqual(PERMISSION_KEYS);
    expect(BUILT_IN_ROLE_KEYS).toEqual(["owner", "admin", "editor", "viewer"]);
    expect(CELLS).toHaveLength(56);
    expect(new Set(CELLS.map((c) => `${c.permission}/${c.role}`)).size).toBe(56);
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
