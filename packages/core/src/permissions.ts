/**
 * Permission contract. A single question decides all access: `can(actor, permiso, recurso)`.
 * Routes, the interface, scheduled tasks and the agent use it the same way (ADR 0006).
 *
 * Rules that do not change:
 * - Closed by default: what is not recognized (role, permission, resource, workspace) is denied.
 * - A role is a list of individual permissions. Nobody asks about the role: they ask with `can`.
 * - There is no system actor that sees everything. Everything runs with a person's permissions.
 * - Nobody grants a permission they do not have.
 *
 * This file does not read the database: it receives the facts (member, role, resource) and decides.
 */
import { AppError } from "./errors";

// ── Resources ──────────────────────────────────────────────────────────────────────────

/** Types of resource that are asked about. Each permission declares its own. */
export const RESOURCE_TYPES = ["workspace", "page", "query", "connection"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** The whole workspace: settings, members, audit, agent, appearance. */
export interface WorkspaceResource {
  readonly type: "workspace";
  readonly workspaceId: string;
}

/**
 * An object inside a workspace. `workspaceId` is the workspace of the stored object, never the one
 * the request says. Without `id` the question is about the set: creating a new one or listing.
 *
 * When a phase adds a piece of data that restricts access (for example, who gets into a page), it
 * adds it here as mandatory: that way the compiler forces every call to provide it.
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

// ── Permissions ────────────────────────────────────────────────────────────────────────

/**
 * Leaves the catalog fixed: at run time, nobody adds a permission to it or changes the resource of
 * one.
 */
function defineCatalog<
  const T extends Record<
    string,
    { readonly on: ResourceType; readonly brings?: readonly (keyof T & string)[] }
  >,
>(catalog: T): Readonly<T> {
  for (const entry of Object.values(catalog)) {
    Object.freeze(entry.brings);
    Object.freeze(entry);
  }
  return Object.freeze(catalog);
}

/**
 * Permission catalog. Each new feature of the product declares its own here, and the roles screen
 * shows them with no further changes. A key is not renamed or reused once there are roles saved
 * with it (F4).
 *
 * `brings` is what whoever has it can do as well: nobody changes the data without seeing it (ADR
 * 0393). It is said here once, and `decide` is the only one that reads it.
 */
export const PERMISSIONS = defineCatalog({
  /** View published pages one has access to. */
  "page.view": { on: "page" },
  /** Use the agent. */
  "agent.use": { on: "workspace" },
  /** Create and edit pages. */
  "page.edit": { on: "page" },
  /** See the published tables and models, with their figures, and put them in pages (ADR 0393). */
  "query.use": { on: "query" },
  /** Create and edit saved queries. */
  "query.edit": { on: "query", brings: ["query.use"] },
  /** Create and edit connections, including their credential. */
  "connection.manage": { on: "connection" },
  /** Edit theme and navigation. */
  "appearance.edit": { on: "workspace" },
  /** Configure the agent. */
  "agent.configure": { on: "workspace" },
  /** Invite, change roles and remove members. */
  "member.manage": { on: "workspace" },
  /** View audit and usage. */
  "audit.view": { on: "workspace" },
  /** Change workspace settings. */
  "workspace.configure": { on: "workspace" },
  /** Transfer ownership or delete the workspace. */
  "workspace.own": { on: "workspace" },
  /** Define user attributes, give them values and set row policies and column classes. */
  "data_access.manage": { on: "workspace" },
  /** View the value of columns marked as sensitive (ADR 0032). */
  "sensitive_data.view": { on: "query" },
  /** Mark something as verified and remove the mark (ADR 0239). */
  "content.verify": { on: "workspace" },
});

export type Permission = keyof typeof PERMISSIONS;

export const PERMISSION_KEYS = Object.freeze(Object.keys(PERMISSIONS)) as readonly Permission[];

/** The resource that corresponds to each permission. */
export type ResourceFor<P extends Permission> = Extract<
  Resource,
  { readonly type: (typeof PERMISSIONS)[P]["on"] }
>;

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && Object.hasOwn(PERMISSIONS, value);
}

const isId = (value: unknown): value is string => typeof value === "string" && value !== "";

// ── Roles ──────────────────────────────────────────────────────────────────────────────

/** A role: a key and its list of permissions. In `member.role` only the key is stored. */
export interface RoleDefinition {
  readonly key: string;
  readonly permissions: readonly Permission[];
}

export const BUILT_IN_ROLE_KEYS = ["owner", "admin", "editor", "page_editor", "viewer"] as const;
export type BuiltInRoleKey = (typeof BUILT_IN_ROLE_KEYS)[number];

/** The owner role. Every workspace keeps at least one person with this role. */
export const OWNER_ROLE = "owner" satisfies BuiltInRoleKey;

const defineRole = (key: string, permissions: readonly Permission[]): RoleDefinition =>
  Object.freeze({ key, permissions: Object.freeze([...permissions]) });

/**
 * The five built-in roles. They are lists written out in full, not a ladder: adding a permission to
 * one role does not add it to the others. They are not edited; custom roles arrive in F4.
 */
export const BUILT_IN_ROLES: Readonly<Record<BuiltInRoleKey, RoleDefinition>> = Object.freeze({
  owner: defineRole("owner", [
    "page.view",
    "agent.use",
    "page.edit",
    "query.use",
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
    "query.use",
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
  editor: defineRole("editor", ["page.view", "agent.use", "page.edit", "query.use", "query.edit"]),
  // Builds pages over data that others look after (ADR 0393).
  page_editor: defineRole("page_editor", ["page.view", "agent.use", "page.edit", "query.use"]),
  viewer: defineRole("viewer", ["page.view", "agent.use"]),
});

export function isBuiltInRole(key: unknown): key is BuiltInRoleKey {
  return typeof key === "string" && Object.hasOwn(BUILT_IN_ROLES, key);
}

/**
 * Looks up a role by its key: first the built-in ones, then the workspace's custom ones. A custom
 * role cannot use the key of a built-in one or have more than the administrator: whatever is extra
 * is discarded, as is a permission that this version does not know. If the key does not exist it
 * returns `undefined`, and whoever has it can do nothing.
 */
export function resolveRole(
  key: string,
  customRoles: readonly RoleDefinition[] = [],
): RoleDefinition | undefined {
  if (isBuiltInRole(key)) return BUILT_IN_ROLES[key];
  if (!isId(key) || !Array.isArray(customRoles)) return undefined;
  // The list comes from stored data: a broken entry gives nothing, and does not bring down the
  // decision either.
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
 * Whoever asks: a person inside a workspace. It is only created with `actorFromMember`, from their
 * member row. It is a flat object, so that the server can pass it to the interface.
 *
 * `permissions` is for `can`. The rest of the code does not read that list or compare `role`: it
 * asks with `can`, so that the reach of a permission can be refined later without touching whoever
 * asks.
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

/** Builds a member's actor. An unknown role leaves an actor without any permission. */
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

// ── Decision ───────────────────────────────────────────────────────────────────────────

export const DENY_REASONS = [
  /** There is no actor: the person is not a member of the workspace (or there is no session). */
  "not_member",
  /** The permission does not exist in this version. */
  "unknown_permission",
  /** The resource is not of the type the permission expects. */
  "wrong_resource",
  /** The resource belongs to another workspace. */
  "other_workspace",
  /** The actor's role does not carry that permission. */
  "missing_permission",
  /** The role to be given does not exist. */
  "unknown_role",
  /** The role to be given carries permissions that the actor does not have. */
  "role_exceeds_actor",
  /** The person being acted on has permissions that the actor does not have. */
  "target_exceeds_actor",
  /** The workspace would be left without an owner. */
  "last_owner",
  /**
   * The requested change is not inviting, changing a role, removing or restoring access, or it comes
   * badly formed.
   */
  "unknown_change",
  /** The actor wants to restore their own access: that is not done from their session. */
  "self_target",
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];

export type Decision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: DenyReason };

const ALLOW: Decision = Object.freeze({ allowed: true });
const deny = (reason: DenyReason): Decision => Object.freeze({ allowed: false, reason });

/** Whether whoever has the first one can do what the second one allows. */
export function brings(one: string, wanted: string): boolean {
  if (one === wanted) return true;
  if (!isPermission(one)) return false;
  const entry: { readonly on: ResourceType; readonly brings?: readonly string[] } =
    PERMISSIONS[one];
  return entry.brings?.includes(wanted) === true;
}

/** Whether a list of permissions has one, on its own or because another brings it. */
const holds = (held: readonly Permission[], wanted: Permission): boolean =>
  held.some((one) => brings(one, wanted));

/**
 * Decides and says why. The inputs are also checked at run time, not only with types: any data that
 * is missing or does not fit ends in "no".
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
  if (!Array.isArray(actor.permissions) || !holds(actor.permissions, permission)) {
    return deny("missing_permission");
  }
  return ALLOW;
}

/** Can this actor do this on this resource? */
export function can<P extends Permission>(
  actor: Actor | null | undefined,
  permission: P,
  resource: ResourceFor<P>,
): boolean {
  return decide(actor, permission, resource).allowed;
}

/** Throws `forbidden` if the decision is "no". The reason travels in `details.reason`. */
export function assertAllowed(decision: Decision, action: string): void {
  if (decision.allowed) return;
  throw new AppError("forbidden", `Not allowed: ${action} (${decision.reason})`, {
    details: { action, reason: decision.reason },
  });
}

/** Like `can`, but throws `forbidden` instead of returning false. For routes. */
export function assertCan<P extends Permission>(
  actor: Actor | null | undefined,
  permission: P,
  resource: ResourceFor<P>,
): void {
  assertAllowed(decide(actor, permission, resource), permission);
}

// ── Members: giving roles and looking after the last owner ─────────────────────────────

/** A change to the members of a workspace. `ownerCount` is how many owners there are today. */
export type MemberChange =
  | { readonly kind: "invite"; readonly role: string }
  | {
      readonly kind: "setRole";
      readonly target: MemberRef;
      readonly role: string;
      readonly ownerCount: number;
    }
  | { readonly kind: "remove"; readonly target: MemberRef; readonly ownerCount: number }
  /** Restoring someone's access: generating a link for them to choose another password. */
  | { readonly kind: "resetAccess"; readonly target: MemberRef };

const MEMBER_CHANGE_KINDS: readonly string[] = ["invite", "setRole", "remove", "resetAccess"];

const isMemberRef = (value: unknown): value is MemberRef => {
  if (typeof value !== "object" || value === null) return false;
  const ref = value as Partial<Record<keyof MemberRef, unknown>>;
  return isId(ref.userId) && isId(ref.workspaceId) && isId(ref.role);
};

const within = (permissions: readonly Permission[], actor: Actor): boolean =>
  permissions.every((p) => holds(actor.permissions, p));

/**
 * Decides a change of members: inviting with a role, changing someone's role or removing them.
 *
 * - The permission to manage members in that workspace is needed.
 * - Nobody grants a permission they do not have: the role being given cannot carry more than the
 *   actor's.
 * - Nobody changes or removes someone who has permissions the actor does not have, or restores
 *   their access.
 * - Nobody restores access to themselves: whoever has someone else's session does not make it
 *   permanent.
 * - The workspace keeps at least one owner: removing or demoting the last one is rejected. The
 *   database checks it again (migration 0004), in case two changes arrive at once.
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
    // Without knowing who is being changed or what role they have today, nobody can be looked
    // after: it is denied.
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

/** Roles that this actor can give in this workspace, to build the interface's selector. */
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
