/**
 * The warning that an account can write: it says what was found, where and how it is fixed. With
 * what is its own, it proposes passing it to another owner; if not, creating a read-only account.
 */
import { SourceError, type SourceErrorHelp } from "@mixto/connectors";
import type { Reason, Unseen, Unverified, Writing } from "./access";
import { OWNED_KINDS } from "./owned";

const bracket = (name: string) => `[${name.replaceAll("]", "]]")}]`;

/** The commands that create a read-only account in the connection's database. */
export function readerAccountCommands(database: string): string {
  return [
    // The server rejects this password as too simple: it forces writing one's own.
    "create login mixto_reader with password = '<new-password>';",
    `use ${bracket(database)};`,
    "create user mixto_reader for login mixto_reader;",
    "alter role db_datareader add member mixto_reader;",
  ].join("\n");
}

/** How many found things are named. */
const NAMED = 10;

const TEXT = {
  es: {
    why: "Esta cuenta puede escribir, y este servidor no tiene una sesión de solo lectura, así que no se usa para consultar.",
    server: "En el servidor",
    database: (name: string) => `En la base «${name}»`,
    permission: (name: string) => `tiene el permiso ${name}`,
    writable: (name: string) => `puede cambiar «${name}»`,
    owns: (kind: string, name: string) => `tiene a su nombre ${kind} «${name}»`,
    more: "y más",
    schema:
      "Un esquema propio cuenta aunque esté vacío, porque se puede borrar. Los procedimientos antiguos sp_adduser y sp_grantdbaccess le crean uno a cada cuenta.",
    builtIn: "Un esquema de los que vienen con la base cuenta solo si tiene algo dentro.",
    give: "Para usar esta misma cuenta, quien administra la base puede pasar lo que es suyo a otra dueña, con estas órdenes.",
    stuck:
      "Algo de lo que es suyo no admite cambiar de dueña: hay que borrarlo y crearlo de nuevo con otra cuenta.",
    writes:
      "Cambiar de dueña lo que es suyo no basta: también hay que quitarle lo que le deja escribir.",
    another:
      "Lo más simple es usar otra cuenta que solo lea. Estas órdenes crean una (cambia la contraseña).",
    reader:
      "Pide a quien administra la base que cree una cuenta que solo lea, con estas órdenes (cambia la contraseña), y pon esa cuenta en la conexión.",
  },
  en: {
    why: "This account can write, and this server has no read-only session, so it is not used to query.",
    server: "On the server",
    database: (name: string) => `In database “${name}”`,
    permission: (name: string) => `it has the ${name} permission`,
    writable: (name: string) => `it can change “${name}”`,
    owns: (kind: string, name: string) => `it owns ${kind} “${name}”`,
    more: "and more",
    schema:
      "A schema of its own counts even if it is empty, because it can be dropped. The old procedures sp_adduser and sp_grantdbaccess create one for every account.",
    builtIn: "A schema that comes with the database counts only if it has something inside.",
    give: "To use this same account, whoever administers the database can give what it owns to another owner, with these commands.",
    stuck:
      "Some of what it owns cannot change owner: it has to be dropped and created again with another account.",
    writes:
      "Changing the owner of what it owns is not enough: what lets it write also has to be taken away.",
    another:
      "The simplest way is to use another read-only account. These commands create one (change the password).",
    reader:
      "Ask whoever administers the database to create a read-only account with these commands (change the password), and use that account in the connection.",
  },
} as const;

/**
 * The warning that it cannot be known whether the account writes, because it was denied seeing its
 * permissions, something that could be its own or the other databases.
 */
const UNSEEN_TEXT = {
  es: {
    why: "No se puede comprobar si esta cuenta solo lee, así que no se usa para consultar.",
    server: "En el servidor",
    database: (name: string) => `En la base «${name}»`,
    permissions: "se le negó ver sus propios permisos (VIEW DEFINITION o VIEW SECURITY DEFINITION)",
    thing: (permission: string, kind: string, denied: string) =>
      `se le negó ${permission} sobre algo de la clase ${kind} (a «${denied}»), y podría ser suyo`,
    databases: "no ve las otras bases (le falta VIEW ANY DATABASE), y podría escribir en alguna",
    databasesWithoutLogin:
      "no ve las otras bases, porque vive solo en la suya y no tiene entrada en el servidor, y podría escribir en alguna abierta a invitados",
    allow:
      "Quien administra el servidor puede dejarla verlas con esta orden, que no le da acceso a ninguna. Si se le negó a uno de sus roles, hay que quitar también esa negación.",
    login:
      "Pide a quien administra el servidor que cree una cuenta que solo lea, con entrada en el servidor, con estas órdenes (cambia la contraseña), y pon esa cuenta en la conexión.",
    remove:
      "Quien administra la base puede quitar esa negación (a la cuenta, a uno de sus roles o a public), o crear otra cuenta que solo lea, sin negarle eso, con estas órdenes (cambia la contraseña).",
  },
  en: {
    why: "There is no way to check that this account only reads, so it is not used to query.",
    server: "On the server",
    database: (name: string) => `In database “${name}”`,
    permissions:
      "it was denied seeing its own permissions (VIEW DEFINITION or VIEW SECURITY DEFINITION)",
    thing: (permission: string, kind: string, denied: string) =>
      `${permission} was denied on something of class ${kind} (to “${denied}”), and it could own it`,
    databases:
      "it does not see the other databases (it lacks VIEW ANY DATABASE), and it could write in one",
    databasesWithoutLogin:
      "it does not see the other databases, because it lives only in its own and has no login on the server, and it could write in one open to guests",
    allow:
      "Whoever administers the server can let it see them with this command, which gives it access to none. If it was denied to one of its roles, that denial also has to be removed.",
    login:
      "Ask whoever administers the server to create a read-only account that has a login on the server, with these commands (change the password), and use that account in the connection.",
    remove:
      "Whoever administers the database can remove that denial (to the account, to one of its roles or to public), or create another read-only account, without denying it that, with these commands (change the password).",
  },
} as const;

export function unverifiedHelp(
  connection: string,
  user: string,
  { database, unseen }: Unverified,
): SourceErrorHelp {
  const only = (what: Unseen["what"]) => unseen.every((one) => one.what === what);
  const fix = only("databases") ? "allow" : only("databasesWithoutLogin") ? "login" : "remove";
  const say = (language: keyof typeof UNSEEN_TEXT) => {
    const words = UNSEEN_TEXT[language];
    const name = (one: Unseen) =>
      one.what === "thing" ? words.thing(one.permission, one.kind, one.denied) : words[one.what];
    const place = database === null ? words.server : words.database(database);
    return [words.why, `${place}: ${[...new Set(unseen.map(name))].join("; ")}.`, words[fix]].join(
      " ",
    );
  };
  const code =
    fix === "allow"
      ? `use master;\ngrant view any database to ${bracket(user)};`
      : readerAccountCommands(connection);
  return { text: { es: say("es"), en: say("en") }, code };
}

/** The command that takes away the ownership, or `null` if there is none. */
function handOver(reason: Reason): string | null {
  if (!("owned" in reason)) return null;
  const kind = OWNED_KINDS[reason.owned];
  if (kind?.securable === undefined) return null;
  const name = [reason.schema, reason.name]
    .filter((part) => part !== null)
    .map(bracket)
    .join(".");
  // What lives in a schema goes back to the schema owner; the rest, to the database owner.
  const owner =
    reason.newOwner !== null ? bracket(reason.newOwner) : kind.inSchema ? "schema owner" : "[dbo]";
  return `alter authorization on ${kind.securable}::${name} to ${owner};`;
}

export function writerHelp(connection: string, writing: Writing): SourceErrorHelp {
  const orders = writing.reasons.map(handOver);
  const give = orders.every((order) => order !== null);
  const owned = writing.reasons.flatMap((reason) => ("owned" in reason ? [reason] : []));
  const writes = owned.length < writing.reasons.length;
  const stuck = owned.some((reason) => handOver(reason) === null);
  const schemas = owned.filter((reason) => reason.owned === "schemas");
  const where = writing.database === null ? [] : [`use ${bracket(writing.database)};`];
  const code = give
    ? [...where, ...new Set(orders.filter((order) => order !== null))].join("\n")
    : readerAccountCommands(connection);

  const say = (language: keyof typeof TEXT) => {
    const words = TEXT[language];
    const found = new Set(
      writing.reasons.map((reason) => {
        if ("permission" in reason) return words.permission(reason.permission);
        if ("writable" in reason) return words.writable(reason.writable);
        const name = [reason.schema, reason.name].filter((part) => part !== null).join(".");
        return words.owns(OWNED_KINDS[reason.owned]?.[language] ?? reason.owned, name);
      }),
    );
    const list = [...found].slice(0, NAMED);
    if (found.size > NAMED) list.push(words.more);
    const place = writing.database === null ? words.server : words.database(writing.database);
    const fix = (): readonly string[] => {
      if (give) return [words.give];
      if (owned.length === 0) return [words.reader];
      return [...(stuck ? [words.stuck] : []), ...(writes ? [words.writes] : []), words.another];
    };
    return [
      words.why,
      `${place}: ${list.join("; ")}.`,
      ...(schemas.some((reason) => !reason.builtIn) ? [words.schema] : []),
      ...(schemas.some((reason) => reason.builtIn) ? [words.builtIn] : []),
      ...fix(),
    ].join(" ");
  };
  return { text: { es: say("es"), en: say("en") }, code };
}

/** Why this account is not queried with: it can write, or it cannot be known whether it writes. */
export function accountError(
  connection: string,
  user: string,
  found: Writing | Unverified,
): SourceError {
  if ("unseen" in found) {
    return new SourceError("permission", "There is no way to check that the account only reads", {
      sourceMessage: "The account cannot see everything it may write or own",
      help: unverifiedHelp(connection, user, found),
    });
  }
  return new SourceError("permission", "The account can write, so no query runs with it", {
    sourceMessage: "The account has permissions that are not only for reading",
    help: writerHelp(connection, found),
  });
}
