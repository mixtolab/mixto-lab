/**
 * Contrato de permisos. Una sola pregunta decide todo acceso: `can(actor, permiso, recurso)`.
 * La usan igual las rutas, la interfaz, las tareas programadas y el agente (ADR 0006).
 *
 * Reglas que no cambian:
 * - Cerrado por defecto: lo que no se reconoce (rol, permiso, recurso, espacio) se niega.
 * - Un rol es una lista de permisos sueltos. Nadie pregunta por el rol: se pregunta con `can`.
 * - No existe un actor del sistema que lo ve todo. Todo corre con los permisos de una persona.
 * - Nadie da un permiso que no tiene.
 *
 * Este archivo no lee la base: recibe los hechos (miembro, rol, recurso) y decide.
 */
import { AppError } from "./errors";

// ── Recursos ───────────────────────────────────────────────────────────────────────────

/** Tipos de recurso sobre los que se pregunta. Cada permiso declara el suyo. */
export const RESOURCE_TYPES = ["workspace", "page", "query", "connection"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** El espacio de trabajo completo: ajustes, miembros, auditoría, agente, apariencia. */
export interface WorkspaceResource {
  readonly type: "workspace";
  readonly workspaceId: string;
}

/**
 * Un objeto dentro de un espacio. `workspaceId` es el espacio del objeto guardado, nunca el que
 * dice la petición. Sin `id` se pregunta por el conjunto: crear uno nuevo o listar.
 *
 * Cuando una fase sume un dato que restringe el acceso (por ejemplo, quién entra a una página),
 * lo agrega aquí como obligatorio: así el compilador obliga a cada llamada a entregarlo.
 */
export interface ObjectResource<T extends Exclude<ResourceType, "workspace">> {
  readonly type: T;
  readonly workspaceId: string;
  readonly id?: string;
}

export type Resource =
  | WorkspaceResource
  | ObjectResource<"page">
  | ObjectResource<"query">
  | ObjectResource<"connection">;

// ── Permisos ───────────────────────────────────────────────────────────────────────────

/** Deja el catálogo fijo: al correr, nadie le suma un permiso ni le cambia el recurso a uno. */
function defineCatalog<const T extends Record<string, { readonly on: ResourceType }>>(
  catalog: T,
): Readonly<T> {
  for (const entry of Object.values(catalog)) Object.freeze(entry);
  return Object.freeze(catalog);
}

/**
 * Catálogo de permisos. Cada función nueva del producto declara aquí los suyos, y la pantalla
 * de roles los muestra sin más cambios. Una clave no se renombra ni se reutiliza desde que haya
 * roles guardados con ella (F4).
 */
export const PERMISSIONS = defineCatalog({
  /** Ver páginas publicadas a las que tiene acceso. */
  "page.view": { on: "page" },
  /** Usar el agente. */
  "agent.use": { on: "workspace" },
  /** Crear y editar páginas. */
  "page.edit": { on: "page" },
  /** Crear y editar consultas guardadas. */
  "query.edit": { on: "query" },
  /** Crear y editar conexiones, incluida su credencial. */
  "connection.manage": { on: "connection" },
  /** Editar tema y navegación. */
  "appearance.edit": { on: "workspace" },
  /** Configurar el agente. */
  "agent.configure": { on: "workspace" },
  /** Invitar, cambiar roles y quitar miembros. */
  "member.manage": { on: "workspace" },
  /** Ver auditoría y uso. */
  "audit.view": { on: "workspace" },
  /** Cambiar ajustes del espacio de trabajo. */
  "workspace.configure": { on: "workspace" },
  /** Transferir la propiedad o borrar el espacio. */
  "workspace.own": { on: "workspace" },
  /** Definir atributos de usuario, darles valor y fijar políticas de fila y clases de columna. */
  "data_access.manage": { on: "workspace" },
  /** Ver el valor de las columnas marcadas como sensibles (ADR 0032). */
  "sensitive_data.view": { on: "query" },
  /** Marcar algo como verificado y quitar la marca (ADR 0239). */
  "content.verify": { on: "workspace" },
});

export type Permission = keyof typeof PERMISSIONS;

export const PERMISSION_KEYS = Object.freeze(Object.keys(PERMISSIONS)) as readonly Permission[];

/** El recurso que corresponde a cada permiso. */
export type ResourceFor<P extends Permission> = Extract<
  Resource,
  { readonly type: (typeof PERMISSIONS)[P]["on"] }
>;

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && Object.hasOwn(PERMISSIONS, value);
}

const isId = (value: unknown): value is string => typeof value === "string" && value !== "";

// ── Roles ──────────────────────────────────────────────────────────────────────────────

/** Un rol: una clave y su lista de permisos. En `member.role` se guarda solo la clave. */
export interface RoleDefinition {
  readonly key: string;
  readonly permissions: readonly Permission[];
}

export const BUILT_IN_ROLE_KEYS = ["owner", "admin", "editor", "viewer"] as const;
export type BuiltInRoleKey = (typeof BUILT_IN_ROLE_KEYS)[number];

/** Rol del propietario. Todo espacio conserva al menos una persona con este rol. */
export const OWNER_ROLE = "owner" satisfies BuiltInRoleKey;

const defineRole = (key: string, permissions: readonly Permission[]): RoleDefinition =>
  Object.freeze({ key, permissions: Object.freeze([...permissions]) });

/**
 * Los cuatro roles de fábrica. Son listas escritas completas, no una escalera: sumar un permiso
 * a un rol no lo suma a los demás. No se editan; los roles a medida llegan en F4.
 */
export const BUILT_IN_ROLES: Readonly<Record<BuiltInRoleKey, RoleDefinition>> = Object.freeze({
  owner: defineRole("owner", [
    "page.view",
    "agent.use",
    "page.edit",
    "query.edit",
    "connection.manage",
    "appearance.edit",
    "agent.configure",
    "member.manage",
    "audit.view",
    "workspace.configure",
    "workspace.own",
    "data_access.manage",
    "sensitive_data.view",
    "content.verify",
  ]),
  admin: defineRole("admin", [
    "page.view",
    "agent.use",
    "page.edit",
    "query.edit",
    "connection.manage",
    "appearance.edit",
    "agent.configure",
    "member.manage",
    "audit.view",
    "workspace.configure",
    "data_access.manage",
    "sensitive_data.view",
    "content.verify",
  ]),
  editor: defineRole("editor", ["page.view", "agent.use", "page.edit", "query.edit"]),
  viewer: defineRole("viewer", ["page.view", "agent.use"]),
});

export function isBuiltInRole(key: unknown): key is BuiltInRoleKey {
  return typeof key === "string" && Object.hasOwn(BUILT_IN_ROLES, key);
}

/**
 * Busca un rol por su clave: primero los de fábrica, después los a medida del espacio.
 * Un rol a medida no puede usar la clave de uno de fábrica ni tener más que el administrador:
 * lo que sobre se descarta, igual que un permiso que esta versión no conoce.
 * Si la clave no existe devuelve `undefined`, y quien lo tenga no puede nada.
 */
export function resolveRole(
  key: string,
  customRoles: readonly RoleDefinition[] = [],
): RoleDefinition | undefined {
  if (isBuiltInRole(key)) return BUILT_IN_ROLES[key];
  if (!isId(key) || !Array.isArray(customRoles)) return undefined;
  // La lista viene de datos guardados: una entrada rota no da nada, y tampoco bota la decisión.
  const custom = customRoles.find((r: RoleDefinition | null | undefined) => r?.key === key);
  if (!custom || !Array.isArray(custom.permissions)) return undefined;
  const ceiling = BUILT_IN_ROLES.admin.permissions;
  const permissions = PERMISSION_KEYS.filter(
    (p) => custom.permissions.includes(p) && ceiling.includes(p),
  );
  return defineRole(custom.key, permissions);
}

// ── Actor ──────────────────────────────────────────────────────────────────────────────

/**
 * Quien pregunta: una persona dentro de un espacio. Se crea solo con `actorFromMember`, a partir
 * de su fila de miembro. Es un objeto plano, para que el servidor se lo pueda pasar a la interfaz.
 *
 * `permissions` es para `can`. El resto del código no lee esa lista ni compara `role`: pregunta
 * con `can`, para que el alcance de un permiso pueda afinarse después sin tocar a quien pregunta.
 */
export interface Actor {
  readonly userId: string;
  readonly workspaceId: string;
  readonly role: string;
  readonly permissions: readonly Permission[];
}

export interface MemberRef {
  readonly userId: string;
  readonly workspaceId: string;
  readonly role: string;
}

/** Arma el actor de un miembro. Un rol desconocido deja un actor sin ningún permiso. */
export function actorFromMember(
  member: MemberRef,
  customRoles: readonly RoleDefinition[] = [],
): Actor {
  const definition = resolveRole(member.role, customRoles);
  return Object.freeze({
    userId: member.userId,
    workspaceId: member.workspaceId,
    role: member.role,
    permissions: definition ? definition.permissions : Object.freeze([]),
  });
}

// ── Decisión ───────────────────────────────────────────────────────────────────────────

export const DENY_REASONS = [
  /** No hay actor: la persona no es miembro del espacio (o no hay sesión). */
  "not_member",
  /** El permiso no existe en esta versión. */
  "unknown_permission",
  /** El recurso no es del tipo que el permiso espera. */
  "wrong_resource",
  /** El recurso es de otro espacio de trabajo. */
  "other_workspace",
  /** El rol del actor no trae ese permiso. */
  "missing_permission",
  /** El rol que se quiere dar no existe. */
  "unknown_role",
  /** El rol que se quiere dar trae permisos que el actor no tiene. */
  "role_exceeds_actor",
  /** La persona sobre la que se actúa tiene permisos que el actor no tiene. */
  "target_exceeds_actor",
  /** El espacio se quedaría sin propietario. */
  "last_owner",
  /** El cambio pedido no es invitar, cambiar un rol, quitar ni reponer el acceso, o viene mal armado. */
  "unknown_change",
  /** El actor quiere reponer su propio acceso: eso no se hace desde su sesión. */
  "self_target",
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];

export type Decision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: DenyReason };

const ALLOW: Decision = Object.freeze({ allowed: true });
const deny = (reason: DenyReason): Decision => Object.freeze({ allowed: false, reason });

/**
 * Decide y dice por qué. Las entradas se revisan también al correr, no solo con los tipos:
 * cualquier dato que falte o no calce termina en "no".
 */
export function decide<P extends Permission>(
  actor: Actor | null | undefined,
  permission: P,
  resource: ResourceFor<P>,
): Decision {
  if (!actor || !isId(actor.userId) || !isId(actor.workspaceId)) return deny("not_member");
  if (!isPermission(permission)) return deny("unknown_permission");
  const target: Resource | null | undefined = resource;
  if (!target || target.type !== PERMISSIONS[permission].on) return deny("wrong_resource");
  if (!isId(target.workspaceId) || target.workspaceId !== actor.workspaceId) {
    return deny("other_workspace");
  }
  if (!Array.isArray(actor.permissions) || !actor.permissions.includes(permission)) {
    return deny("missing_permission");
  }
  return ALLOW;
}

/** ¿Puede este actor hacer esto sobre este recurso? */
export function can<P extends Permission>(
  actor: Actor | null | undefined,
  permission: P,
  resource: ResourceFor<P>,
): boolean {
  return decide(actor, permission, resource).allowed;
}

/** Lanza `forbidden` si la decisión es "no". El motivo viaja en `details.reason`. */
export function assertAllowed(decision: Decision, action: string): void {
  if (decision.allowed) return;
  throw new AppError("forbidden", `Not allowed: ${action} (${decision.reason})`, {
    details: { action, reason: decision.reason },
  });
}

/** Igual que `can`, pero lanza `forbidden` en vez de devolver falso. Para las rutas. */
export function assertCan<P extends Permission>(
  actor: Actor | null | undefined,
  permission: P,
  resource: ResourceFor<P>,
): void {
  assertAllowed(decide(actor, permission, resource), permission);
}

// ── Miembros: dar roles y cuidar al último propietario ─────────────────────────────────

/** Cambio sobre los miembros de un espacio. `ownerCount` es cuántos propietarios hay hoy. */
export type MemberChange =
  | { readonly kind: "invite"; readonly role: string }
  | {
      readonly kind: "setRole";
      readonly target: MemberRef;
      readonly role: string;
      readonly ownerCount: number;
    }
  | { readonly kind: "remove"; readonly target: MemberRef; readonly ownerCount: number }
  /** Reponer el acceso de alguien: generarle un enlace para que elija otra contraseña. */
  | { readonly kind: "resetAccess"; readonly target: MemberRef };

const MEMBER_CHANGE_KINDS: readonly string[] = ["invite", "setRole", "remove", "resetAccess"];

const isMemberRef = (value: unknown): value is MemberRef => {
  if (typeof value !== "object" || value === null) return false;
  const ref = value as Partial<Record<keyof MemberRef, unknown>>;
  return isId(ref.userId) && isId(ref.workspaceId) && isId(ref.role);
};

const within = (permissions: readonly Permission[], actor: Actor): boolean =>
  permissions.every((p) => actor.permissions.includes(p));

/**
 * Decide un cambio de miembros: invitar con un rol, cambiar el rol de alguien o quitarlo.
 *
 * - Hace falta el permiso de administrar miembros en ese espacio.
 * - Nadie da un permiso que no tiene: el rol que se entrega no puede traer más que el del actor.
 * - Nadie cambia ni quita a quien tiene permisos que el actor no tiene, ni le repone el acceso.
 * - Nadie se repone el acceso a sí mismo: quien tenga una sesión ajena no la vuelve permanente.
 * - El espacio conserva al menos un propietario: quitar o degradar al último se rechaza.
 *   La base lo vuelve a comprobar (migración 0004), por si dos cambios llegan a la vez.
 */
export function decideMemberChange(
  actor: Actor | null | undefined,
  workspaceId: string,
  change: MemberChange,
  customRoles: readonly RoleDefinition[] = [],
): Decision {
  const base = decide(actor, "member.manage", { type: "workspace", workspaceId });
  if (!base.allowed || !actor) return base;
  if (!change || !MEMBER_CHANGE_KINDS.includes(change.kind)) return deny("unknown_change");

  if (change.kind !== "invite") {
    // Sin saber a quién se cambia ni qué rol tiene hoy no se puede cuidar a nadie: se niega.
    if (!isMemberRef(change.target)) return deny("unknown_change");
    if (change.target.workspaceId !== workspaceId) return deny("other_workspace");
    const current = resolveRole(change.target.role, customRoles);
    if (current && !within(current.permissions, actor)) return deny("target_exceeds_actor");
  }
  if (change.kind === "resetAccess") {
    return change.target.userId === actor.userId ? deny("self_target") : ALLOW;
  }
  if (change.kind !== "remove") {
    const next = resolveRole(change.role, customRoles);
    if (!next) return deny("unknown_role");
    if (!within(next.permissions, actor)) return deny("role_exceeds_actor");
  }
  if (change.kind !== "invite" && change.target.role === OWNER_ROLE) {
    const keepsOwner = change.kind === "setRole" && change.role === OWNER_ROLE;
    const others = Number.isInteger(change.ownerCount) ? change.ownerCount - 1 : 0;
    if (!keepsOwner && others < 1) return deny("last_owner");
  }
  return ALLOW;
}

/** Roles que este actor puede entregar en este espacio, para armar el selector de la interfaz. */
export function assignableRoles(
  actor: Actor | null | undefined,
  workspaceId: string,
  customRoles: readonly RoleDefinition[] = [],
): RoleDefinition[] {
  const candidates = [
    ...BUILT_IN_ROLE_KEYS.map((key) => BUILT_IN_ROLES[key]),
    ...(Array.isArray(customRoles) ? customRoles : []).flatMap(
      (r: RoleDefinition | null | undefined) =>
        !isId(r?.key) || isBuiltInRole(r.key) ? [] : (resolveRole(r.key, customRoles) ?? []),
    ),
  ];
  return candidates.filter(
    (r) =>
      decideMemberChange(actor, workspaceId, { kind: "invite", role: r.key }, customRoles).allowed,
  );
}
