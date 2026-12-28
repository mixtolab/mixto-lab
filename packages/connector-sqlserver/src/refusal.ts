/**
 * El aviso de que una cuenta puede escribir: dice qué se encontró, dónde y cómo se arregla. Con lo
 * que es suyo, propone pasarlo a otra dueña; si no, crear una cuenta que solo lea.
 */
import { SourceError, type SourceErrorHelp } from "@mixto/connectors";
import type { Reason, Writing } from "./access";
import { OWNED_KINDS } from "./owned";

const bracket = (name: string) => `[${name.replaceAll("]", "]]")}]`;

/** Las órdenes que crean una cuenta de solo lectura en la base de la conexión. */
export function readerAccountCommands(database: string): string {
  return [
    // El servidor rechaza esta clave por simple: obliga a escribir una propia.
    "create login mixto_reader with password = '<new-password>';",
    `use ${bracket(database)};`,
    "create user mixto_reader for login mixto_reader;",
    "alter role db_datareader add member mixto_reader;",
  ].join("\n");
}

/** Cuántas cosas encontradas se nombran. */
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
    give: "Para usar esta misma cuenta, quien administra la base puede pasar lo que es suyo a otra dueña, con estas órdenes.",
    recreate:
      "Algo de eso no admite cambiar de dueña: hay que borrarlo y crearlo de nuevo con otra cuenta, o usar otra cuenta que solo lea. Estas órdenes crean una (cambia la contraseña).",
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
    give: "To use this same account, whoever administers the database can give what it owns to another owner, with these commands.",
    recreate:
      "Some of it cannot change owner: it has to be dropped and created again with another account, or use another read-only account. These commands create one (change the password).",
    reader:
      "Ask whoever administers the database to create a read-only account with these commands (change the password), and use that account in the connection.",
  },
} as const;

/** La orden que le quita la dueña, o `null` si no la hay. */
function handOver(reason: Reason): string | null {
  if (!("owned" in reason)) return null;
  const kind = OWNED_KINDS[reason.owned];
  if (kind?.securable === undefined) return null;
  const name = [reason.schema, reason.name]
    .filter((part) => part !== null)
    .map(bracket)
    .join(".");
  // Lo que vive en un esquema vuelve a la dueña del esquema; lo demás, a la dueña de la base.
  const owner =
    reason.newOwner !== null ? bracket(reason.newOwner) : kind.inSchema ? "schema owner" : "[dbo]";
  return `alter authorization on ${kind.securable}::${name} to ${owner};`;
}

export function writerHelp(connection: string, writing: Writing): SourceErrorHelp {
  const orders = writing.reasons.map(handOver);
  const give = orders.every((order) => order !== null);
  const owned = writing.reasons.some((reason) => "owned" in reason);
  const ownSchema = writing.reasons.some((r) => "owned" in r && r.owned === "schemas");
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
    const fix = give ? words.give : owned ? words.recreate : words.reader;
    return [
      words.why,
      `${place}: ${list.join("; ")}.`,
      ...(ownSchema ? [words.schema] : []),
      fix,
    ].join(" ");
  };
  return { text: { es: say("es"), en: say("en") }, code };
}

export function writerError(connection: string, writing: Writing): SourceError {
  return new SourceError("permission", "The account can write, so no query runs with it", {
    sourceMessage: "The account has permissions that are not only for reading",
    help: writerHelp(connection, writing),
  });
}
