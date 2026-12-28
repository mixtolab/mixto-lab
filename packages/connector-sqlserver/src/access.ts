/**
 * ¿Puede escribir la cuenta? Este servidor no abre sesiones de solo lectura: lo que garantiza que
 * no se escribe son los permisos de la cuenta, así que con una que pueda escribir no corre ninguna
 * consulta (propuesta, ADR 0253). Quien lo hace cumplir es el servidor.
 *
 * Se mira lo que la cuenta puede hacer, venga del rol que venga: en el servidor y en cada base a la
 * que entra, también las del sistema. Cuenta como escritura todo permiso que no esté en la lista de
 * los que solo leen, y ser dueña de algo: quien es dueña puede al menos borrarlo, y eso no queda
 * anotado como permiso.
 *
 * El examen no recorre los objetos de la base: lee los permisos concedidos y los roles, y pregunta
 * por los dueños en el catálogo. Solo recorre cada objeto si la cuenta está en un rol fijo que
 * escribe.
 *
 * Los permisos no alcanzan para un caso: un servidor enlazado puede llevar a la cuenta a otro
 * servidor con otra clave, y la cuenta no ve todos sus enlaces. Por eso, habiendo enlaces, no se
 * consulta salvo que quien administra la conexión lo permita.
 */
import { SourceError } from "@mixto/connectors";
import { type OwnedKind, PLACED_BY_HAND } from "./owned";

/** Los permisos, además de los que empiezan con `VIEW`, que no dejan cambiar nada guardado. */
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

/** Lo que contesta la consulta de objetos cuando hay uno en que la cuenta escribe. */
export const WRITABLE_OBJECT = "WRITABLE OBJECT";

/**
 * Lo concedido a la cuenta o a alguno de sus roles, sea sobre lo que sea. Un permiso de ejecutar
 * sobre una función de T-SQL no cuenta: esas no pueden cambiar nada guardado. Tampoco lo que el
 * servidor le da a todos (`public`, cuyo número es 0) sobre lo que él mismo trae, que tiene número
 * negativo o viene marcado como suyo: eso revisa por su cuenta quién lo llama.
 *
 * Los objetos se miran con `EXISTS`, uno por permiso: unidos con un `join`, el servidor a veces
 * los recorre todos.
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
 * Lo que contesta la consulta cuando la cuenta es dueña de algo: la marca, la vista que lo anota,
 * su esquema, su nombre y a quién pasarlo, si hay que decirlo.
 */
export const OWNS = "OWNS";

/** Cuántas cosas de cada clase se nombran en el aviso. */
const NAMED = 10;

/** El nombre de la cuenta `sa`, aunque le hayan puesto otro. */
const ADMINISTRATOR = "SUSER_SNAME(0x01)";

const ownedRows = (view: string, name: string, from: string, owner = "NULL", schema = "NULL") =>
  `SELECT TOP (${NAMED}) N'${OWNS}', N'${view}', ${schema}, ${name}, ${owner} ${from}`;

/**
 * Los permisos de la cuenta sobre el servidor y los que le concedieron; y aparte, los roles, puntos
 * de entrada, bases, grupos de disponibilidad y avisos de eventos que son suyos.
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
)};`;

/** Los esquemas que vienen con la base y no se pueden borrar: los de los roles fijos y `guest`. */
const BUILT_IN_SCHEMA = `(s.name = N'guest' OR s.name IN (
  SELECT name FROM sys.database_principals WHERE is_fixed_role = 1))`;

/**
 * Lo que vive dentro de un esquema. Los objetos que el servidor marca como suyos no cuentan, como
 * en la revisión objeto por objeto.
 */
const SCHEMA_CONTENTS = [
  "sys.objects WHERE is_ms_shipped = 0 AND",
  "sys.types WHERE",
  "sys.xml_schema_collections WHERE",
] as const;

const OWN_SCHEMAS =
  "FROM sys.schemas s JOIN sys.user_token t ON t.principal_id = s.principal_id WHERE";

/**
 * ¿Es dueña la cuenta, o uno de sus roles, de algo que pueda cambiar o borrar? Va en sentencias
 * separadas: juntas en una, el servidor recorre los objetos de la base y tarda según cuántos haya.
 *
 * Un esquema propio cuenta aunque esté vacío, porque se puede borrar; uno de los que vienen con la
 * base, solo si tiene algo dentro. Una vista del catálogo que no exista en esa versión se salta:
 * ahí no hay nada de qué ser dueña.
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
    `  IF EXISTS (SELECT 1 FROM ${from} schema_id = @esquema) SELECT N'${OWNS}', N'schemas', NULL, SCHEMA_NAME(@esquema), NULL;`,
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

/** Lo que contesta la consulta cuando hay que mirar además objeto por objeto. */
export const CHECK_OBJECTS = "CHECK OBJECTS";

/**
 * Los permisos sobre la base donde corre, los concedidos en ella y lo que es de la cuenta. Y una
 * fila más si está en un rol fijo que no es de solo leer: eso le da permisos que no quedan
 * anotados.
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
${OWNERSHIP_SQL}`;

const can = (permission: string) => `HAS_PERMS_BY_NAME(n.name, 'OBJECT', '${permission}') = 1`;

/**
 * Nombra un objeto que la cuenta puede cambiar, si lo hay: una tabla o vista (entera o una columna),
 * una secuencia, una cola de mensajes de la que puede sacar, o un procedimiento que puede ejecutar
 * (puede escribir lo que la cuenta no puede).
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

/** Las otras bases a las que la cuenta puede entrar, también las del sistema. */
export const OTHER_DATABASES_SQL = `
SELECT name FROM sys.databases
WHERE name <> DB_NAME() AND state = 0 AND HAS_DBACCESS(name) = 1`;

/**
 * Los otros servidores a los que este llega. Los ve cualquier cuenta; con qué clave la llevaría
 * cada uno, no: el enlace por defecto le queda oculto.
 */
export const LINKED_SERVERS_SQL = `
SELECT COUNT(*) FROM sys.servers
WHERE server_id <> 0 AND (is_data_access_enabled = 1 OR is_rpc_out_enabled = 1)`;

/** Corre la consulta de permisos dentro de otra base. */
export function inDatabase(database: string, sql: string): string {
  const name = `[${database.replaceAll("]", "]]")}]`;
  return `EXEC ${name}.sys.sp_executesql N'${sql.replaceAll("'", "''")}'`;
}

/** Cómo preguntar: una consulta propia del conector, con sus filas como listas. */
export type Ask = (sql: string) => Promise<readonly (readonly unknown[])[]>;

/** El motor es el servicio administrado de una sola base, que no tiene permisos de servidor. */
export const SINGLE_DATABASE_ENGINE = 5;

/** Una de las cosas por las que una cuenta puede escribir. */
export type Reason =
  | { readonly permission: string }
  | { readonly writable: string }
  | {
      readonly owned: string;
      readonly schema: string | null;
      readonly name: string;
      readonly newOwner: string | null;
    };

/** Lo que se encontró, y dónde: en una base, o en el servidor (`null`). */
export interface Writing {
  readonly database: string | null;
  readonly reasons: readonly Reason[];
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function reasonsOf(rows: readonly (readonly unknown[])[]): Reason[] {
  return rows.flatMap((row): Reason[] => {
    const value = String(row[0]);
    if (value === OWNS) {
      const [, view, schema, name, newOwner] = row;
      return [
        {
          owned: String(view),
          schema: text(schema),
          name: String(name),
          newOwner: text(newOwner),
        },
      ];
    }
    if (value === WRITABLE_OBJECT) return [{ writable: `${String(row[1])}.${String(row[2])}` }];
    return value === CHECK_OBJECTS || isReadPermission(value) ? [] : [{ permission: value }];
  });
}

/**
 * Por qué la cuenta puede escribir, en el primer lugar donde se encuentre: el servidor, la base de
 * la conexión o las otras a las que entra. `null` si solo lee.
 */
export async function findWriting(
  ask: Ask,
  engineEdition: number,
  database: string,
): Promise<Writing | null> {
  if (engineEdition !== SINGLE_DATABASE_ENGINE) {
    const reasons = reasonsOf(await ask(SERVER_PERMISSIONS_SQL));
    if (reasons.length > 0) return { database: null, reasons };
  }
  const writesIn = async (inside: (sql: string) => string): Promise<Reason[]> => {
    const rows = await ask(inside(DATABASE_PERMISSIONS_SQL));
    const reasons = reasonsOf(rows);
    if (reasons.length > 0 || !rows.some((row) => row[0] === CHECK_OBJECTS)) return reasons;
    return reasonsOf(await ask(inside(WRITABLE_OBJECTS_SQL)));
  };
  const here = await writesIn((sql) => sql);
  if (here.length > 0) return { database, reasons: here };
  for (const [other] of await ask(OTHER_DATABASES_SQL)) {
    const reasons = await writesIn((sql) => inDatabase(String(other), sql));
    if (reasons.length > 0) return { database: String(other), reasons };
  }
  return null;
}

/** ¿El servidor llega a otros? El servicio de una sola base no tiene enlaces. */
export async function reachesOtherServers(ask: Ask, engineEdition: number): Promise<boolean> {
  if (engineEdition === SINGLE_DATABASE_ENGINE) return false;
  const [row] = await ask(LINKED_SERVERS_SQL);
  // Sin un cero claro, como si los hubiera.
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
