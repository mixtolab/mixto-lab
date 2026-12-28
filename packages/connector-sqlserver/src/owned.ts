/**
 * Lo que puede ser de una cuenta, por la vista del catálogo que anota a su dueña. Quien es dueña
 * puede al menos borrarlo sin que quede ningún permiso anotado, así que no se usa para consultar
 * (ADR 0253). Una prueba compara estas listas con las vistas del servidor.
 */
export interface OwnedKind {
  /** Cómo se llama en el aviso. */
  readonly es: string;
  readonly en: string;
  /** La clase con que se le cambia la dueña. Sin ella, solo se arregla borrándolo y creándolo. */
  readonly securable?: string;
  /** La columna del nombre, si no es `name`. */
  readonly column?: string;
  /** Vive dentro de un esquema y se nombra con él. */
  readonly inSchema?: boolean;
}

/** Las vistas de una base que anotan, en `principal_id`, un dueño puesto a mano. */
export const PLACED_BY_HAND = {
  objects: { es: "el objeto", en: "the object", securable: "object", inSchema: true },
  types: { es: "el tipo", en: "the type", securable: "type", inSchema: true },
  xml_schema_collections: {
    es: "la colección de esquemas XML",
    en: "the XML schema collection",
    securable: "xml schema collection",
    inSchema: true,
  },
  assemblies: { es: "el ensamblado", en: "the assembly", securable: "assembly" },
  certificates: { es: "el certificado", en: "the certificate", securable: "certificate" },
  asymmetric_keys: {
    es: "la clave asimétrica",
    en: "the asymmetric key",
    securable: "asymmetric key",
  },
  symmetric_keys: { es: "la clave simétrica", en: "the symmetric key", securable: "symmetric key" },
  service_message_types: {
    es: "el tipo de mensaje",
    en: "the message type",
    securable: "message type",
  },
  service_contracts: { es: "el contrato de mensajes", en: "the contract", securable: "contract" },
  services: { es: "el servicio de mensajes", en: "the service", securable: "service" },
  routes: { es: "la ruta", en: "the route", securable: "route" },
  remote_service_bindings: {
    es: "el enlace a un servicio remoto",
    en: "the remote service binding",
    securable: "remote service binding",
  },
  fulltext_catalogs: {
    es: "el catálogo de texto completo",
    en: "the full-text catalog",
    securable: "fulltext catalog",
  },
  fulltext_stoplists: {
    es: "la lista de palabras de búsqueda",
    en: "the stoplist",
    securable: "fulltext stoplist",
  },
  registered_search_property_lists: {
    es: "la lista de propiedades de búsqueda",
    en: "the search property list",
    securable: "search property list",
  },
  database_scoped_credentials: { es: "la credencial de la base", en: "the database credential" },
  event_notifications: { es: "el aviso de eventos", en: "the event notification" },
  external_libraries: { es: "la biblioteca externa", en: "the external library" },
  external_languages: {
    es: "el lenguaje externo",
    en: "the external language",
    column: "language",
  },
} satisfies Record<string, OwnedKind>;

/** Las que se preguntan de otra manera: por otra columna, o en el servidor. */
export const ASKED_APART = {
  schemas: { es: "el esquema", en: "the schema", securable: "schema" },
  database_principals: { es: "el rol", en: "the role", securable: "role" },
  server_principals: { es: "el rol de servidor", en: "the server role", securable: "server role" },
  endpoints: { es: "el punto de entrada", en: "the endpoint", securable: "endpoint" },
  databases: { es: "la base", en: "the database", securable: "database" },
  availability_replicas: {
    es: "el grupo de disponibilidad",
    en: "the availability group",
    securable: "availability group",
  },
  server_event_notifications: {
    es: "el aviso de eventos del servidor",
    en: "the server event notification",
  },
} satisfies Record<string, OwnedKind>;

export const OWNED_KINDS: Readonly<Record<string, OwnedKind>> = {
  ...PLACED_BY_HAND,
  ...ASKED_APART,
};
