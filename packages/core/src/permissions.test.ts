import { describe, expect, it } from "vitest";
import { isAppError } from "./errors";
import {
  type Actor,
  actorFromMember,
  assertCan,
  assignableRoles,
  BUILT_IN_ROLE_KEYS,
  BUILT_IN_ROLES,
  can,
  type Decision,
  decide,
  decideMemberChange,
  isPermission,
  type MemberChange,
  PERMISSION_KEYS,
  PERMISSIONS,
  type Permission,
  type Resource,
  type RoleDefinition,
  resolveRole,
} from "./permissions";

const HOME = "0193a000-0000-7000-8000-000000000001";
const ELSEWHERE = "0193a000-0000-7000-8000-000000000002";
const home: Resource = { type: "workspace", workspaceId: HOME };

let nextUser = 0;
const member = (role: string, workspaceId = HOME) => {
  nextUser += 1;
  return {
    userId: `0193a000-0000-7000-8000-${String(nextUser).padStart(12, "0")}`,
    workspaceId,
    role,
  };
};
const actorWith = (role: string, customRoles: readonly RoleDefinition[] = []): Actor =>
  actorFromMember(member(role), customRoles);

const NO = (reason: string): Decision => ({ allowed: false, reason }) as Decision;
const YES: Decision = { allowed: true };

describe("roles de fábrica", () => {
  it("el propietario tiene todos los permisos del catálogo", () => {
    expect([...BUILT_IN_ROLES.owner.permissions].sort()).toEqual([...PERMISSION_KEYS].sort());
  });

  it("el administrador tiene todos menos el de propietario", () => {
    expect([...BUILT_IN_ROLES.admin.permissions].sort()).toEqual(
      PERMISSION_KEYS.filter((p) => p !== "workspace.own").sort(),
    );
  });

  it("cada rol lista permisos que existen, sin repetir", () => {
    for (const key of BUILT_IN_ROLE_KEYS) {
      const { permissions } = BUILT_IN_ROLES[key];
      expect(permissions.every(isPermission)).toBe(true);
      expect(new Set(permissions).size).toBe(permissions.length);
    }
  });

  it("no se pueden modificar al correr", () => {
    const permissions: Permission[] = BUILT_IN_ROLES.viewer.permissions as Permission[];
    expect(() => permissions.push("workspace.own")).toThrow(TypeError);
    expect(() => {
      (BUILT_IN_ROLES as Record<string, RoleDefinition>).viewer = BUILT_IN_ROLES.owner;
    }).toThrow(TypeError);
    expect(can(actorWith("viewer"), "workspace.own", home)).toBe(false);
  });

  it("el catálogo tampoco: nadie le suma un permiso ni le cambia el recurso a uno", () => {
    const catalog = PERMISSIONS as Record<string, { on: string }>;
    expect(() => {
      catalog["everything.do"] = { on: "workspace" };
    }).toThrow(TypeError);
    expect(() => {
      catalog["page.view"] = { on: "workspace" };
    }).toThrow(TypeError);
    expect(() => {
      (PERMISSIONS["page.view"] as { on: string }).on = "workspace";
    }).toThrow(TypeError);
    expect(isPermission("everything.do")).toBe(false);
    expect(PERMISSIONS["page.view"].on).toBe("page");
  });

  it("cada permiso declara un tipo de recurso", () => {
    for (const key of PERMISSION_KEYS) {
      expect(["workspace", "page", "query", "connection"]).toContain(PERMISSIONS[key].on);
    }
  });
});

describe("cerrado por defecto", () => {
  it("un rol desconocido no puede nada", () => {
    const actor = actorWith("superadmin");
    expect(actor.permissions).toEqual([]);
    for (const permission of PERMISSION_KEYS) {
      const resource: Resource =
        PERMISSIONS[permission].on === "workspace"
          ? home
          : { type: PERMISSIONS[permission].on, workspaceId: HOME };
      expect(decide(actor, permission, resource)).toEqual(NO("missing_permission"));
    }
  });

  it("un permiso que no existe se niega, también al propietario", () => {
    const unknown = "data.export" as Permission;
    expect(decide(actorWith("owner"), unknown, home)).toEqual(NO("unknown_permission"));
    // Keys inherited from Object do not count as permissions.
    for (const inherited of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(isPermission(inherited)).toBe(false);
      expect(decide(actorWith("owner"), inherited as Permission, home)).toEqual(
        NO("unknown_permission"),
      );
    }
  });

  it("un recurso de otro tipo se niega aunque el rol traiga el permiso", () => {
    const owner = actorWith("owner");
    // @ts-expect-error: editing pages is asked about a page, not about the workspace.
    expect(decide(owner, "page.edit", home)).toEqual(NO("wrong_resource"));
    // @ts-expect-error: administering members is asked about the workspace.
    expect(decide(owner, "member.manage", { type: "page", workspaceId: HOME })).toEqual(
      NO("wrong_resource"),
    );
    expect(decide(owner, "page.edit", null as unknown as Resource & { type: "page" })).toEqual(
      NO("wrong_resource"),
    );
  });

  it("un recurso sin espacio, o con otro espacio, se niega", () => {
    const owner = actorWith("owner");
    for (const workspaceId of ["", undefined, null, 0, ELSEWHERE, HOME.toUpperCase()]) {
      const resource = { type: "workspace", workspaceId } as unknown as Resource & {
        type: "workspace";
      };
      expect(decide(owner, "workspace.configure", resource)).toEqual(NO("other_workspace"));
    }
  });

  it("sin actor, o con un actor incompleto, se niega", () => {
    expect(decide(null, "page.view", { type: "page", workspaceId: HOME })).toEqual(
      NO("not_member"),
    );
    expect(decide(undefined, "agent.use", home)).toEqual(NO("not_member"));
    const owner = actorWith("owner");
    const broken = [
      { ...owner, userId: "" },
      { ...owner, workspaceId: "" },
      { ...owner, workspaceId: undefined },
    ] as unknown as Actor[];
    for (const actor of broken) expect(decide(actor, "agent.use", home)).toEqual(NO("not_member"));
    const noList = { ...owner, permissions: undefined } as unknown as Actor;
    expect(decide(noList, "agent.use", home)).toEqual(NO("missing_permission"));
    // The role written in the actor gives nothing by itself: the permission list rules.
    const lying: Actor = { ...actorWith("viewer"), role: "owner" };
    expect(can(lying, "workspace.own", home)).toBe(false);
  });

  it("preguntar por el conjunto (sin id) sigue las mismas reglas", () => {
    expect(can(actorWith("editor"), "page.edit", { type: "page", workspaceId: HOME })).toBe(true);
    expect(can(actorWith("viewer"), "page.edit", { type: "page", workspaceId: HOME })).toBe(false);
    expect(can(actorWith("editor"), "page.edit", { type: "page", workspaceId: ELSEWHERE })).toBe(
      false,
    );
  });
});

describe("what one permission brings (ADR 0393)", () => {
  const query = { type: "query", workspaceId: HOME } as const;
  const custom = (permissions: RoleDefinition["permissions"]) =>
    actorWith("own", [{ key: "own", permissions }]);

  it("whoever changes the data can use it, and not the other way round", () => {
    expect(can(custom(["query.edit"]), "query.use", query)).toBe(true);
    expect(can(custom(["query.use"]), "query.edit", query)).toBe(false);
  });

  it("brings it only where it can be changed", () => {
    const elsewhere = { type: "query", workspaceId: ELSEWHERE } as const;
    expect(can(custom(["query.edit"]), "query.use", elsewhere)).toBe(false);
  });

  it("a role that brings it can be given by whoever has the one that brings it", () => {
    const customRoles: RoleDefinition[] = [
      { key: "own", permissions: ["member.manage", "query.edit"] },
      { key: "uses", permissions: ["query.use"] },
    ];
    const given = assignableRoles(actorWith("own", customRoles), HOME, customRoles);
    expect(given.map((one) => one.key)).toContain("uses");
  });

  it("a stored permission that this version does not know brings nothing", () => {
    const actor = { ...actorWith("viewer"), permissions: ["toString", "query.every"] };
    expect(can(actor as unknown as Actor, "query.use", query)).toBe(false);
  });
});

describe("assertCan", () => {
  it("no hace nada cuando se puede", () => {
    expect(() => assertCan(actorWith("admin"), "audit.view", home)).not.toThrow();
  });

  it("lanza forbidden con el permiso y el motivo", () => {
    try {
      assertCan(actorWith("editor"), "audit.view", home);
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) return;
      expect(error.code).toBe("forbidden");
      expect(error.status).toBe(403);
      expect(error.details).toEqual({ action: "audit.view", reason: "missing_permission" });
    }
  });
});

describe("roles a medida (llegan en F4; el contrato ya los recibe)", () => {
  const custom: RoleDefinition[] = [
    { key: "analyst", permissions: ["page.view", "query.edit"] },
    { key: "greedy", permissions: ["page.view", "member.manage", "workspace.own"] },
    { key: "future", permissions: ["page.view", "data.export" as Permission] },
    { key: "owner", permissions: ["page.view"] },
    { key: "broken", permissions: "page.view" as unknown as Permission[] },
  ];

  it("un rol a medida da exactamente su lista", () => {
    const actor = actorWith("analyst", custom);
    expect(can(actor, "query.edit", { type: "query", workspaceId: HOME })).toBe(true);
    expect(can(actor, "page.view", { type: "page", workspaceId: HOME })).toBe(true);
    expect(can(actor, "page.edit", { type: "page", workspaceId: HOME })).toBe(false);
    expect(can(actor, "agent.use", home)).toBe(false);
  });

  it("nunca tiene más que el administrador", () => {
    expect(resolveRole("greedy", custom)?.permissions).toEqual(["page.view", "member.manage"]);
    expect(can(actorWith("greedy", custom), "workspace.own", home)).toBe(false);
  });

  it("descarta permisos que esta versión no conoce", () => {
    expect(resolveRole("future", custom)?.permissions).toEqual(["page.view"]);
  });

  it("no puede reemplazar a un rol de fábrica", () => {
    expect(resolveRole("owner", custom)).toBe(BUILT_IN_ROLES.owner);
    expect(can(actorWith("owner", custom), "workspace.own", home)).toBe(true);
  });

  it("un rol mal guardado o inexistente no da nada", () => {
    expect(resolveRole("broken", custom)).toBeUndefined();
    expect(resolveRole("ghost", custom)).toBeUndefined();
    expect(resolveRole("analyst")).toBeUndefined();
    expect(actorWith("broken", custom).permissions).toEqual([]);
  });

  it("una lista de roles guardados con entradas rotas no da nada ni bota la decisión", () => {
    const rotten = [null, undefined, "analyst", { permissions: ["page.view"] }, ...custom];
    const saved = rotten as unknown as readonly RoleDefinition[];
    expect(resolveRole("ghost", saved)).toBeUndefined();
    expect(resolveRole("analyst", saved)?.permissions).toEqual(["page.view", "query.edit"]);
    expect(resolveRole("analyst", null as unknown as readonly RoleDefinition[])).toBeUndefined();
    expect(resolveRole(undefined as unknown as string, saved)).toBeUndefined();
    expect(assignableRoles(actorWith("owner"), HOME, saved).map((r) => r.key)).toEqual(
      expect.arrayContaining(["owner", "admin", "editor", "viewer", "analyst"]),
    );
  });
});

describe("cambios de miembros", () => {
  const change = (
    actorRole: string,
    c: MemberChange,
    options: { workspaceId?: string; customRoles?: readonly RoleDefinition[] } = {},
  ) =>
    decideMemberChange(
      actorWith(actorRole, options.customRoles),
      options.workspaceId ?? HOME,
      c,
      options.customRoles,
    );

  it("solo quien administra miembros puede invitar, cambiar o quitar", () => {
    for (const role of ["editor", "viewer", "ghost"]) {
      expect(change(role, { kind: "invite", role: "viewer" })).toEqual(NO("missing_permission"));
      expect(change(role, { kind: "remove", target: member("viewer"), ownerCount: 1 })).toEqual(
        NO("missing_permission"),
      );
    }
    expect(decideMemberChange(null, HOME, { kind: "invite", role: "viewer" })).toEqual(
      NO("not_member"),
    );
  });

  it("nadie administra miembros de otro espacio", () => {
    expect(change("owner", { kind: "invite", role: "viewer" }, { workspaceId: ELSEWHERE })).toEqual(
      NO("other_workspace"),
    );
    expect(
      change("owner", { kind: "remove", target: member("viewer", ELSEWHERE), ownerCount: 2 }),
    ).toEqual(NO("other_workspace"));
  });

  it("nadie da un permiso que no tiene: el administrador no puede nombrar propietarios", () => {
    expect(change("admin", { kind: "invite", role: "owner" })).toEqual(NO("role_exceeds_actor"));
    expect(
      change("admin", { kind: "setRole", target: member("editor"), role: "owner", ownerCount: 1 }),
    ).toEqual(NO("role_exceeds_actor"));
    for (const role of ["admin", "editor", "viewer"]) {
      expect(change("admin", { kind: "invite", role })).toEqual(YES);
    }
    for (const role of BUILT_IN_ROLE_KEYS) {
      expect(change("owner", { kind: "invite", role })).toEqual(YES);
    }
  });

  it("un rol que no existe no se puede dar", () => {
    expect(change("owner", { kind: "invite", role: "superadmin" })).toEqual(NO("unknown_role"));
    expect(
      change("owner", { kind: "setRole", target: member("viewer"), role: "", ownerCount: 1 }),
    ).toEqual(NO("unknown_role"));
  });

  it("el administrador no cambia ni quita a un propietario", () => {
    expect(
      change("admin", { kind: "setRole", target: member("owner"), role: "viewer", ownerCount: 2 }),
    ).toEqual(NO("target_exceeds_actor"));
    expect(change("admin", { kind: "remove", target: member("owner"), ownerCount: 2 })).toEqual(
      NO("target_exceeds_actor"),
    );
  });

  it("el administrador sí cambia y quita a administradores, editores y lectores", () => {
    for (const role of ["admin", "editor", "viewer", "ghost"]) {
      expect(
        change("admin", { kind: "setRole", target: member(role), role: "viewer", ownerCount: 1 }),
      ).toEqual(YES);
      expect(change("admin", { kind: "remove", target: member(role), ownerCount: 1 })).toEqual(YES);
    }
  });

  it("quitar o degradar al último propietario se rechaza", () => {
    for (const ownerCount of [1, 0, -1, Number.NaN, 1.5]) {
      expect(change("owner", { kind: "remove", target: member("owner"), ownerCount })).toEqual(
        NO("last_owner"),
      );
      expect(
        change("owner", { kind: "setRole", target: member("owner"), role: "admin", ownerCount }),
      ).toEqual(NO("last_owner"));
    }
  });

  it("con otro propietario en el espacio, un propietario puede salir o bajar de rol", () => {
    expect(change("owner", { kind: "remove", target: member("owner"), ownerCount: 2 })).toEqual(
      YES,
    );
    expect(
      change("owner", { kind: "setRole", target: member("owner"), role: "viewer", ownerCount: 2 }),
    ).toEqual(YES);
  });

  it("dejar a un propietario como propietario no cuenta como degradarlo", () => {
    expect(
      change("owner", { kind: "setRole", target: member("owner"), role: "owner", ownerCount: 1 }),
    ).toEqual(YES);
  });

  it("transferir la propiedad: solo un propietario nombra a otro", () => {
    expect(
      change("owner", { kind: "setRole", target: member("admin"), role: "owner", ownerCount: 1 }),
    ).toEqual(YES);
  });

  it("reponer el acceso pide lo mismo que cambiar a esa persona, y nunca a uno mismo", () => {
    for (const role of ["editor", "viewer", "ghost"]) {
      expect(change(role, { kind: "resetAccess", target: member("viewer") })).toEqual(
        NO("missing_permission"),
      );
    }
    for (const role of ["admin", "editor", "viewer", "ghost"]) {
      expect(change("admin", { kind: "resetAccess", target: member(role) })).toEqual(YES);
    }
    expect(change("admin", { kind: "resetAccess", target: member("owner") })).toEqual(
      NO("target_exceeds_actor"),
    );
    expect(change("owner", { kind: "resetAccess", target: member("owner") })).toEqual(YES);
    expect(change("owner", { kind: "resetAccess", target: member("viewer", ELSEWHERE) })).toEqual(
      NO("other_workspace"),
    );
    const noRole = { kind: "resetAccess", target: { userId: "x", workspaceId: HOME } };
    expect(change("owner", noRole as unknown as MemberChange)).toEqual(NO("unknown_change"));

    const self = actorWith("owner");
    const target = { userId: self.userId, workspaceId: HOME, role: "owner" };
    expect(decideMemberChange(self, HOME, { kind: "resetAccess", target })).toEqual(
      NO("self_target"),
    );
  });

  it("un cambio que no se conoce, o mal armado, se rechaza", () => {
    const odd = { kind: "promote", role: "viewer" } as unknown as MemberChange;
    expect(change("owner", odd)).toEqual(NO("unknown_change"));
    expect(change("owner", null as unknown as MemberChange)).toEqual(NO("unknown_change"));
    const noTarget = { kind: "remove", ownerCount: 2 } as unknown as MemberChange;
    expect(change("owner", noTarget)).toEqual(NO("unknown_change"));
  });

  it("sin saber quién es la persona o qué rol tiene hoy, no se cambia ni se quita", () => {
    // If today's role did not come, an administrator could remove an owner without any rule
    // noticing. Missing value, answer no.
    const owner = member("owner");
    for (const target of [
      { userId: owner.userId, workspaceId: HOME },
      { userId: owner.userId, workspaceId: HOME, role: "" },
      { userId: owner.userId, workspaceId: HOME, role: 7 },
      { workspaceId: HOME, role: "viewer" },
      "owner",
    ]) {
      const remove = { kind: "remove", target, ownerCount: 2 } as unknown as MemberChange;
      const setRole = { kind: "setRole", target, role: "viewer", ownerCount: 2 };
      expect(change("admin", remove)).toEqual(NO("unknown_change"));
      expect(change("owner", setRole as unknown as MemberChange)).toEqual(NO("unknown_change"));
    }
  });

  it("con roles a medida vale lo mismo: no se da ni se toca lo que excede al actor", () => {
    const customRoles: RoleDefinition[] = [
      { key: "people", permissions: ["page.view", "member.manage"] },
      { key: "reader-plus", permissions: ["page.view"] },
    ];
    const options = { customRoles };
    expect(change("people", { kind: "invite", role: "reader-plus" }, options)).toEqual(YES);
    expect(change("people", { kind: "invite", role: "people" }, options)).toEqual(YES);
    expect(change("people", { kind: "invite", role: "viewer" }, options)).toEqual(
      NO("role_exceeds_actor"),
    );
    expect(
      change("people", { kind: "remove", target: member("editor"), ownerCount: 1 }, options),
    ).toEqual(NO("target_exceeds_actor"));
    expect(
      change("people", { kind: "remove", target: member("reader-plus"), ownerCount: 1 }, options),
    ).toEqual(YES);
  });
});

describe("roles que se pueden entregar", () => {
  const keys = (roles: RoleDefinition[]) => roles.map((r) => r.key);

  it("el propietario entrega los cinco; el administrador, todos menos propietario", () => {
    expect(keys(assignableRoles(actorWith("owner"), HOME))).toEqual([
      "owner",
      "admin",
      "editor",
      "page_editor",
      "viewer",
    ]);
    expect(keys(assignableRoles(actorWith("admin"), HOME))).toEqual([
      "admin",
      "editor",
      "page_editor",
      "viewer",
    ]);
  });

  it("quien no administra miembros no entrega ninguno, ni nadie en otro espacio", () => {
    expect(assignableRoles(actorWith("editor"), HOME)).toEqual([]);
    expect(assignableRoles(null, HOME)).toEqual([]);
    expect(assignableRoles(actorWith("owner"), ELSEWHERE)).toEqual([]);
  });

  it("suma los roles a medida que no exceden al actor", () => {
    const customRoles: RoleDefinition[] = [
      { key: "analyst", permissions: ["page.view", "query.edit"] },
      { key: "admin", permissions: ["page.view"] },
    ];
    expect(keys(assignableRoles(actorWith("admin", customRoles), HOME, customRoles))).toEqual([
      "admin",
      "editor",
      "page_editor",
      "viewer",
      "analyst",
    ]);
  });
});
