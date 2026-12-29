/**
 * Can the account write? This server does not open read-only sessions: what guarantees that nothing
 * is written are the account's permissions, so with one that can write no query runs (proposal, ADR
 * 0253). The one that enforces it is the server.
 *
 * What the account can do is looked at, whatever role it comes from: on the server and in each
 * database it gets into, also the system ones. Every permission that is not in the list of read-only
 * ones counts as writing, and owning something: the owner can at least delete it, and that is not
 * noted as a permission.
 *
 * The check does not walk the database objects: it reads the granted permissions and the roles, and
 * asks the catalog about owners. It only walks each object if the account is in a fixed role that
 * writes.
 *
 * The server hides from an account its own permissions, or what is its own, if whoever administers
 * denied it, and answers as if there were nothing. That is why the check also verifies that it gets
 * to see everything; if not, it does not take it as good (ADR 0285).
 *
 * Permissions are not enough for one case: a linked server can take the account to another server
 * with another password, and the account does not see all its links. That is why, with links, no
 * query is made unless whoever administers the connection allows it.
 */
import { SourceError } from "@mixto/connectors";
import { type OwnedKind, PLACED_BY_HAND } from "./owned";

/**
 * The permissions, besides those starting with `VIEW`, that do not let anything stored be changed.
 */
const READ_PERMISSIONS = new Set([
  "CONNECT",
  "CONNECT SQL",
  "CONNECT ANY DATABASE",
  "SELECT",
  "SELECT ALL USER SECURABLES",
  "REFERENCES",
  "SHOWPLAN",
  "UNMASK",
]);

export function isReadPermission(permission: string): boolean {
  const name = permission.trim().toUpperCase();
  return name.startsWith("VIEW ") || READ_PERMISSIONS.has(name);
}

/** What the objects query answers when there is one the account writes to. */
export const WRITABLE_OBJECT = "WRITABLE OBJECT";

/**
 * What was granted to the account or to any of its roles, on whatever it is. An execute permission
 * on a T-SQL function does not count: those cannot change anything stored. Neither does what the
 * server gives to everyone (`public`, whose number is 0) on what it brings itself, which has a
 * negative number or comes marked as its own: that checks on its own who calls it.
 *
 * The objects are looked at with `EXISTS`, one per permission: joined with a `join`, the server
 * sometimes walks all of them.
 */
const DATABASE_GRANTS_SQL = `
SELECT p.permission_name COLLATE DATABASE_DEFAULT
FROM sys.database_permissions p
JOIN sys.user_token t ON t.principal_id = p.grantee_principal_id
WHERE p.state IN ('G', 'W')
  AND NOT (t.principal_id = 0 AND p.class = 1 AND (p.major_id < 0 OR EXISTS (
    SELECT 1 FROM sys.all_objects a WHERE a.object_id = p.major_id AND a.is_ms_shipped = 1)))
  AND NOT (p.class = 1 AND p.permission_name = 'EXECUTE' AND EXISTS (
    SELECT 1 FROM sys.all_objects a WHERE a.object_id = p.major_id AND a.type IN ('FN', 'IF', 'TF')))`;

/**
 * What the query answers when the account owns something: the mark, the view that notes it, its
 * schema, its name and to whom to pass it, if it has to be said.
 */
export const OWNS = "OWNS";

/**
 * What the query answers when something of the check is hidden from the account: the mark and, if
 * it is through a denial it gets to see, which permission was denied, on what kind of thing and to
 * whom.
 */
export const HIDDEN = "HIDDEN";

/**
 * The session identities (the account and its roles) whose record the server does not let be seen.
 * The `token` identities cannot be hidden; the record is hidden along with the permissions, so if
 * one is missing, its permissions are missing (measured in SQL Server 2019 and 2022, ADR 0285).
 *
 * Number 0 belongs to no one with hidden permissions: it is `public`, or a group without a record.
 */
const unseenIn = (token: string, principals: string) => `FROM ${token} t
  WHERE t.principal_id > 0
    AND NOT EXISTS (SELECT 1 FROM ${principals} r WHERE r.principal_id = t.principal_id)`;

/** Does the database hide from the account its own permissions, or those of one of its roles? */
export const HIDDEN_PERMISSIONS = `EXISTS (
  SELECT 1 ${unseenIn("sys.user_token", "sys.database_principals")})`;

/**
 * Does the account see everything the check needs? They are two questions, the same on the server and
 * in each database (ADR 0285):
 *
 * - If it was denied seeing its permissions on the whole database or server, its record is missing
 *   (`unseenIn`).
 * - If it was denied on a single thing (a schema, a table, a role), the denial is visible but the
 *   thing is not, so whether it is its own is not visible either. Denying `CONTROL` denies that too.
 */
const hiddenRows = (unseen: string, token: string, permissions: string) => `
SELECT TOP (1) N'${HIDDEN}' ${unseen};
SELECT TOP (${NAMED}) N'${HIDDEN}', p.permission_name, p.class_desc, t.name
  FROM ${permissions} p JOIN ${token} t ON t.principal_id = p.grantee_principal_id
  WHERE p.state = 'D' AND p.permission_name IN (
    'VIEW DEFINITION', 'VIEW SECURITY DEFINITION', 'CONTROL',
    'VIEW ANY DEFINITION', 'VIEW ANY SECURITY DEFINITION', 'CONTROL SERVER')`;

/**
 * The session's identities whose record the server does not show, asked in separate steps on purpose.
 *
 * Keep it in steps: do not join both lists in one statement to look for the missing ones.
 *
 * Between steps the account may lose a role. That is why the last one keeps only the identities the
 * session still has: a role that is gone hides nothing.
 */
const UNSEEN_LOGIN_IDENTITIES = `
DECLARE @unseen TABLE (principal_id int NOT NULL);
INSERT @unseen SELECT principal_id FROM sys.login_token WHERE principal_id > 0;
DELETE @unseen WHERE principal_id IN (SELECT principal_id FROM sys.server_principals)`;
const STILL_UNSEEN = "FROM @unseen u JOIN sys.login_token t ON t.principal_id = u.principal_id";

/** On the whole database or server: what is hidden are the permissions, not a thing. */
const EVERYTHING = new Set(["DATABASE", "SERVER"]);

/**
 * Without this permission the account does not see the other databases in the list, even if it can
 * get into some and write in it. The server gives it to everyone. What is asked is what really holds:
 * that it was given to everyone does not prevent it having been denied to this one.
 *
 * An account that lives only in the database, without a login on the server, does not have it and
 * cannot be given it; and it gets all the same into the databases open to guests.
 */
const SEE_DATABASES = "VIEW ANY DATABASE";
const HIDDEN_DATABASES_SQL = `
SELECT N'${HIDDEN}', N'${SEE_DATABASES}', IIF(SUSER_ID() IS NULL, 'USER', 'LOGIN') WHERE NOT EXISTS (
  SELECT 1 FROM sys.fn_my_permissions(NULL, 'SERVER') WHERE permission_name = '${SEE_DATABASES}')`;

/** How many things of each kind are named in the warning. */
const NAMED = 10;

/** The name of the `sa` account, even if it was given another. */
const ADMINISTRATOR = "SUSER_SNAME(0x01)";

const ownedRows = (view: string, name: string, from: string, owner = "NULL", schema = "NULL") =>
  `SELECT TOP (${NAMED}) N'${OWNS}', N'${view}', ${schema}, ${name}, ${owner} ${from}`;

/**
 * The account's permissions on the server and those it granted; and apart, the roles, endpoints,
 * databases, availability groups and event notifications that are its own.
 */
export const SERVER_PERMISSIONS_SQL = `
SELECT permission_name COLLATE DATABASE_DEFAULT FROM sys.fn_my_permissions(NULL, 'SERVER')
UNION ALL
SELECT p.permission_name COLLATE DATABASE_DEFAULT
FROM sys.server_permissions p
JOIN sys.login_token t ON t.principal_id = p.grantee_principal_id
WHERE p.state IN ('G', 'W');
${ownedRows(
  "server_principals",
  "r.name",
  "FROM sys.server_principals r JOIN sys.login_token t ON t.principal_id = r.owning_principal_id WHERE r.type = 'R'",
  ADMINISTRATOR,
)};
${ownedRows(
  "endpoints",
  "e.name",
  "FROM sys.endpoints e JOIN sys.login_token t ON t.principal_id = e.principal_id",
  ADMINISTRATOR,
)};
${ownedRows(
  "databases",
  "d.name",
  "FROM sys.databases d JOIN sys.login_token t ON t.sid = d.owner_sid",
  ADMINISTRATOR,
)};
${ownedRows(
  "availability_replicas",
  "g.name",
  "FROM sys.availability_replicas r JOIN sys.availability_groups g ON g.group_id = r.group_id JOIN sys.login_token t ON t.sid = r.owner_sid",
  ADMINISTRATOR,
)};
${ownedRows(
  "server_event_notifications",
  "n.name",
  "FROM sys.server_event_notifications n JOIN sys.login_token t ON t.principal_id = n.principal_id",
)};
${UNSEEN_LOGIN_IDENTITIES};
${hiddenRows(STILL_UNSEEN, "sys.login_token", "sys.server_permissions")};
${HIDDEN_DATABASES_SQL};`;

/**
 * With this instead of the view, a schema that comes with the database and has something inside
 * answers.
 */
const BUILT_IN = "BUILT IN SCHEMA";

/**
 * The schemas that come with the database and cannot be deleted: those of the fixed roles and
 * `guest`.
 */
const BUILT_IN_SCHEMA = `(s.name = N'guest' OR s.name IN (
  SELECT name FROM sys.database_principals WHERE is_fixed_role = 1))`;

/**
 * What lives inside a schema. The objects the server marks as its own do not count, as in the
 * object-by-object check.
 */
const SCHEMA_CONTENTS = [
  "sys.objects WHERE is_ms_shipped = 0 AND",
  "sys.types WHERE",
  "sys.xml_schema_collections WHERE",
] as const;

const OWN_SCHEMAS =
  "FROM sys.schemas s JOIN sys.user_token t ON t.principal_id = s.principal_id WHERE";

/**
 * Does the account, or one of its roles, own something it can change or delete? It goes in separate
 * statements: joined in one, the server walks the database objects and takes as long as there are.
 *
 * A schema of its own counts even if empty, because it can be deleted; one of those that come with
 * the database, only if it has something inside. A catalog view that does not exist in that version
 * is skipped: there is nothing to own there.
 */
const OWNERSHIP_SQL = `
${ownedRows("schemas", "s.name", `${OWN_SCHEMAS} NOT ${BUILT_IN_SCHEMA}`)};
DECLARE @esquema int = 0;
WHILE @esquema IS NOT NULL
BEGIN
  SET @esquema = (
    SELECT MIN(s.schema_id) ${OWN_SCHEMAS} s.schema_id > @esquema AND ${BUILT_IN_SCHEMA});
${SCHEMA_CONTENTS.map(
  (from) =>
    `  IF EXISTS (SELECT 1 FROM ${from} schema_id = @esquema) SELECT N'${OWNS}', N'${BUILT_IN}', NULL, SCHEMA_NAME(@esquema), NULL;`,
).join("\n")}
END;
${ownedRows(
  "database_principals",
  "r.name",
  "FROM sys.database_principals r JOIN sys.user_token t ON t.principal_id = r.owning_principal_id WHERE r.type = 'R'",
)};
${Object.entries<OwnedKind>(PLACED_BY_HAND)
  .map(([view, kind]) => {
    const owned = ownedRows(
      view,
      kind.column ?? "name",
      `FROM sys.${view} WHERE principal_id IN (SELECT principal_id FROM sys.user_token)`,
      "NULL",
      kind.inSchema ? "SCHEMA_NAME(schema_id)" : "NULL",
    );
    return `IF COL_LENGTH(N'sys.${view}', N'principal_id') IS NOT NULL EXEC (N'${owned.replaceAll("'", "''")}');`;
  })
  .join("\n")}`;

/** What the query answers when it also has to be looked at object by object. */
export const CHECK_OBJECTS = "CHECK OBJECTS";

/**
 * The permissions on the database where it runs, those granted in it and what is the account's. And
 * one more row if it is in a fixed role that is not read-only: that gives it permissions that are
 * not noted.
 */
export const DATABASE_PERMISSIONS_SQL = `
SELECT permission_name COLLATE DATABASE_DEFAULT FROM sys.fn_my_permissions(NULL, 'DATABASE')
UNION ALL
${DATABASE_GRANTS_SQL}
UNION ALL
SELECT N'${CHECK_OBJECTS}' WHERE EXISTS (
  SELECT 1 FROM sys.database_principals r
  JOIN sys.user_token t ON t.principal_id = r.principal_id
  WHERE r.is_fixed_role = 1 AND r.name NOT IN (N'db_datareader', N'db_denydatareader', N'db_denydatawriter'));
${hiddenRows(unseenIn("sys.user_token", "sys.database_principals"), "sys.user_token", "sys.database_permissions")};
${OWNERSHIP_SQL}`;

const can = (permission: string) => `HAS_PERMS_BY_NAME(n.name, 'OBJECT', '${permission}') = 1`;

/**
 * Names an object the account can change, if there is one: a table or view (whole or a column), a
 * sequence, a message queue it can take from, or a procedure it can run (it can write what the
 * account cannot).
 */
export const WRITABLE_OBJECTS_SQL = `
SELECT TOP (1) N'${WRITABLE_OBJECT}', s.name, o.name
  FROM sys.objects o
  JOIN sys.schemas s ON s.schema_id = o.schema_id
  CROSS APPLY (SELECT QUOTENAME(s.name) + N'.' + QUOTENAME(o.name) AS name) n
  WHERE o.is_ms_shipped = 0 AND (
    (o.type IN ('U', 'V') AND (
      ${can("INSERT")} OR ${can("UPDATE")} OR ${can("DELETE")} OR ${can("ALTER")}
      OR EXISTS (
        SELECT 1 FROM sys.columns c
        WHERE c.object_id = o.object_id
          -- Sin citarlo, un nombre con punto, corchete o comilla se lee como otra cosa.
          AND HAS_PERMS_BY_NAME(n.name, 'OBJECT', 'UPDATE', QUOTENAME(c.name), 'COLUMN') = 1)))
    OR (o.type = 'SO' AND (${can("UPDATE")} OR ${can("ALTER")}))
    OR (o.type = 'SQ' AND ${can("RECEIVE")})
    OR (o.type IN ('P', 'PC', 'X') AND ${can("EXECUTE")}))`;

/** The other databases the account can get into, also the system ones. */
export const OTHER_DATABASES_SQL = `
SELECT name FROM sys.databases
WHERE name <> DB_NAME() AND state = 0 AND HAS_DBACCESS(name) = 1`;

/**
 * The other servers this one reaches. Any account sees them; with which password it would take each
 * one, not: the default link stays hidden from it.
 */
export const LINKED_SERVERS_SQL = `
SELECT COUNT(*) FROM sys.servers
WHERE server_id <> 0 AND (is_data_access_enabled = 1 OR is_rpc_out_enabled = 1)`;

/** Runs the permissions query inside another database. */
export function inDatabase(database: string, sql: string): string {
  const name = `[${database.replaceAll("]", "]]")}]`;
  return `EXEC ${name}.sys.sp_executesql N'${sql.replaceAll("'", "''")}'`;
}

/** How to ask: a query of the connector's own, with its rows as lists. */
export type Ask = (sql: string) => Promise<readonly (readonly unknown[])[]>;

/** The engine is the single-database managed service, which has no server permissions. */
export const SINGLE_DATABASE_ENGINE = 5;

/** One of the things through which an account can write. */
export type Reason =
  | { readonly permission: string }
  | { readonly writable: string }
  | {
      readonly owned: string;
      readonly schema: string | null;
      readonly name: string;
      readonly newOwner: string | null;
      /**
       * It is a schema of those that come with the database: it counts only because it has
       * something inside.
       */
      readonly builtIn?: true;
    };

/** What was found, and where: in a database, or on the server (`null`). */
export interface Writing {
  readonly database: string | null;
  readonly reasons: readonly Reason[];
}

/** Something the account does not get to see, so it is not known whether it writes. */
export type Unseen =
  /** Its permissions: it does not even see its own record. */
  | { readonly what: "permissions" }
  /** A thing: it was denied seeing it. */
  | {
      readonly what: "thing";
      readonly permission: string;
      readonly kind: string;
      readonly denied: string;
    }
  /**
   * The other databases of the server, which it could get into: it lacks the permission, or lives only
   * in the database and cannot be given it.
   */
  | { readonly what: "databases" | "databasesWithoutLogin" };

/** The check cannot know whether the account writes: what it does not get to see, and where. */
export interface Unverified {
  readonly database: string | null;
  readonly unseen: readonly Unseen[];
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function reasonsOf(rows: readonly (readonly unknown[])[]): Reason[] {
  return rows.flatMap((row): Reason[] => {
    const value = String(row[0]);
    if (value === OWNS) {
      const [, view, schema, name, newOwner] = row;
      return [
        {
          ...(view === BUILT_IN ? { owned: "schemas", builtIn: true } : { owned: String(view) }),
          schema: text(schema),
          name: String(name),
          newOwner: text(newOwner),
        },
      ];
    }
    if (value === WRITABLE_OBJECT) return [{ writable: `${String(row[1])}.${String(row[2])}` }];
    if (value === CHECK_OBJECTS || value === HIDDEN || isReadPermission(value)) return [];
    return [{ permission: value }];
  });
}

function unseenOf(rows: readonly (readonly unknown[])[]): Unseen[] {
  return rows
    .filter((row) => row[0] === HIDDEN)
    .map(([, permission, kind, denied]): Unseen => {
      if (permission === SEE_DATABASES) {
        return { what: kind === "LOGIN" ? "databases" : "databasesWithoutLogin" };
      }
      if (permission === undefined || EVERYTHING.has(String(kind))) return { what: "permissions" };
      return {
        what: "thing",
        permission: String(permission),
        kind: String(kind),
        denied: String(denied),
      };
    });
}

/**
 * Why the account can write, in the first place where it is found: the server, the connection's
 * database or the others it gets into. If nothing is found but in some of those places not
 * everything could be seen, what was missing. `null` only if everything was seen and the account
 * only reads.
 */
export async function findWriting(
  ask: Ask,
  engineEdition: number,
  database: string,
): Promise<Writing | Unverified | null> {
  let unverified: Unverified | null = null;
  const notSeen = (where: string | null, unseen: readonly Unseen[]): void => {
    if (unseen.length > 0) unverified ??= { database: where, unseen };
  };

  if (engineEdition !== SINGLE_DATABASE_ENGINE) {
    const rows = await ask(SERVER_PERMISSIONS_SQL);
    const reasons = reasonsOf(rows);
    if (reasons.length > 0) return { database: null, reasons };
    notSeen(null, unseenOf(rows));
  }
  const writesIn = async (
    where: string,
    inside: (sql: string) => string,
  ): Promise<Writing | null> => {
    const rows = await ask(inside(DATABASE_PERMISSIONS_SQL));
    let reasons = reasonsOf(rows);
    if (reasons.length === 0 && rows.some((row) => row[0] === CHECK_OBJECTS)) {
      reasons = reasonsOf(await ask(inside(WRITABLE_OBJECTS_SQL)));
    }
    if (reasons.length > 0) return { database: where, reasons };
    notSeen(where, unseenOf(rows));
    return null;
  };
  const here = await writesIn(database, (sql) => sql);
  if (here) return here;
  for (const [other] of await ask(OTHER_DATABASES_SQL)) {
    const there = await writesIn(String(other), (sql) => inDatabase(String(other), sql));
    if (there) return there;
  }
  return unverified;
}

/** Does the server reach others? The single-database service has no links. */
export async function reachesOtherServers(ask: Ask, engineEdition: number): Promise<boolean> {
  if (engineEdition === SINGLE_DATABASE_ENGINE) return false;
  const [row] = await ask(LINKED_SERVERS_SQL);
  // Without a clear zero, as if there were.
  return row?.[0] !== 0;
}

const LINKS_TEXT = {
  es: "Este servidor tiene enlaces a otros servidores. Un enlace puede llevar a esta cuenta, con otra clave, a escribir allá, y la cuenta no ve todos sus enlaces, así que no se puede saber. Por eso no se consulta. Si quien administra la base confirma que ningún enlace deja escribir, enciende en la conexión «Usar aunque el servidor tenga enlaces a otros servidores».",
  en: "This server has links to other servers. A link can take this account, with another credential, to write there, and the account does not see all its links, so there is no way to know. That is why no query runs. If whoever administers the database confirms that no link allows writing, turn on “Use even if the server has links to other servers” in the connection.",
} as const;

export function linkedServersError(): SourceError {
  return new SourceError("permission", "The server has links to other servers, so no query runs", {
    sourceMessage: "The server has linked servers, and this account cannot tell what they allow",
    help: { text: LINKS_TEXT },
  });
}
