/**
 * Lo que el contrato exige al compilar, y que ningún código corre. Cada `expectTypeOf` y cada
 * `@ts-expect-error` de este archivo es una comprobación de `tsc`: si una línea dejara de cumplirse
 * (o la que debe fallar dejara de fallar), `pnpm typecheck` se pone en rojo. No son pruebas de
 * vitest porque no hay nada que ejecutar: una prueba sin aserciones pasa sin comprobar nada, y la
 * compuerta de pruebas (ADR 0119) no las deja entrar. Las que sí ejecutan algo están en
 * `contract.types.test.ts`.
 */
import { expectTypeOf } from "vitest";
import {
  type AnyConnector,
  type Connector,
  type ConnectorSession,
  defineConnector,
  type ReadRequest,
  type ResultCursor,
  type SessionOf,
  testReport,
} from "./connector";
import type { FieldValues, FieldValuesOf } from "./fields";
import type { ConfigOf, ConnectorManifest, ResourceOptionsOf } from "./manifest";
import {
  createMemoryRowsConnector,
  createMemorySqlConnector,
  type MEMORY_ROWS_MANIFEST,
  type MEMORY_SQL_MANIFEST,
} from "./testing";
import type { CommonValue } from "./values";

type SqlManifest = typeof MEMORY_SQL_MANIFEST;
type RowsManifest = typeof MEMORY_ROWS_MANIFEST;

const label = { en: "Label", es: "Etiqueta" };

const BASE = {
  contract: 3,
  id: "ejemplo",
  version: "1.0.0",
  name: { en: "Example", es: "Ejemplo" },
  family: "sql",
  settingsVersion: 1,
  config: {
    fields: [
      { key: "host", kind: "text", label, required: true },
      { key: "port", kind: "integer", label, required: false },
    ],
  },
  dialect: {
    name: "ejemplo",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "positional" },
    rowLimit: "limit",
  },
  capabilities: [],
  requirements: [],
} as const satisfies ConnectorManifest;

const test = async () => testReport([]);
const close = async () => {};
const execute = async (): Promise<ResultCursor> => {
  throw new Error("sin uso");
};

/** los datos de la conexión llevan el tipo de cada campo */
export function tipoDelManifiesto1() {
  expectTypeOf<ConfigOf<SqlManifest>>().toEqualTypeOf<{
    readonly host: string;
    readonly port: number;
    readonly user: string;
    readonly password: string;
  }>();
}

/** un campo opcional sin valor por defecto puede faltar */
export function tipoDelManifiesto2() {
  expectTypeOf<ConfigOf<typeof BASE>>().toEqualTypeOf<{
    readonly host: string;
    readonly port?: number;
  }>();
}

/** una lista cerrada es la unión de sus opciones */
export function tipoDelManifiesto3() {
  expectTypeOf<ResourceOptionsOf<RowsManifest>>().toEqualTypeOf<{
    readonly separator: "comma" | "semicolon";
    readonly firstRows?: number;
  }>();
}

/** un campo condicional puede faltar aunque sea obligatorio */
export function tipoDelManifiesto4() {
  const fields = [
    { key: "secure", kind: "boolean", label, required: false, default: true },
    {
      key: "certificate",
      kind: "secret",
      label,
      required: true,
      visibleWhen: { field: "secure", equals: true },
    },
  ] as const;
  expectTypeOf<FieldValuesOf<typeof fields>>().toEqualTypeOf<{
    readonly secure: boolean;
    readonly certificate?: string;
  }>();
}

/** un conector sql no tiene opciones de recurso */
export function tipoDelManifiesto5() {
  expectTypeOf<ResourceOptionsOf<SqlManifest>>().toEqualTypeOf<Record<string, never>>();
}

/** sin conocer el manifiesto al detalle, los valores van sueltos */
export function tipoDelManifiesto6() {
  expectTypeOf<ConfigOf<ConnectorManifest>>().toEqualTypeOf<FieldValues>();
  expectTypeOf<SessionOf<ConnectorManifest>>().toEqualTypeOf<ConnectorSession>();
}

/** tiene exactamente los métodos declarados */
export function sesionDelManifiesto1() {
  expectTypeOf<keyof SessionOf<SqlManifest>>().toEqualTypeOf<
    "execute" | "introspect" | "estimate" | "start" | "check" | "collect" | "stop" | "close"
  >();
  expectTypeOf<keyof SessionOf<RowsManifest>>().toEqualTypeOf<"read" | "introspect" | "close">();
  expectTypeOf<keyof SessionOf<typeof BASE>>().toEqualTypeOf<"execute" | "close">();
}

/** leer un recurso recibe las opciones con su tipo */
export function sesionDelManifiesto2() {
  expectTypeOf<SessionOf<RowsManifest>["read"]>()
    .parameter(0)
    .toEqualTypeOf<ReadRequest<ResourceOptionsOf<RowsManifest>>>();
}

/** los conectores de mentira salen con el tipo de su manifiesto */
export function sesionDelManifiesto3() {
  expectTypeOf(createMemorySqlConnector([])).toEqualTypeOf<Connector<SqlManifest>>();
  expectTypeOf(createMemoryRowsConnector([])).toEqualTypeOf<Connector<RowsManifest>>();
}

/** todo conector sirve donde se espera uno cualquiera */
export function sesionDelManifiesto4() {
  expectTypeOf<Connector<SqlManifest>>().toExtend<AnyConnector>();
  expectTypeOf<Connector<RowsManifest>>().toExtend<AnyConnector>();
  expectTypeOf<Connector<typeof BASE>>().toExtend<AnyConnector>();
  expectTypeOf<SessionOf<SqlManifest>>().toExtend<ConnectorSession>();
  expectTypeOf<SessionOf<RowsManifest>>().toExtend<ConnectorSession>();
}

/** un conector sql sin `execute`, o uno de filas sin `read` */
export function noCompila1() {
  defineConnector({
    manifest: BASE,
    test,
    // @ts-expect-error A la sesión de un conector sql le falta `execute`.
    open: async () => ({ close }),
  });
  const rows = {
    ...BASE,
    family: "tabular",
    dialect: undefined,
    resource: { fields: [] },
  } as const;
  const { dialect: _dialect, ...manifest } = rows;
  defineConnector({
    manifest,
    test,
    // @ts-expect-error A la sesión de un conector de filas le falta `read`.
    open: async () => ({ execute, close }),
  });
}

/** una sesión sin `close` */
export function noCompila2() {
  defineConnector({
    manifest: BASE,
    test,
    // @ts-expect-error Toda sesión se cierra.
    open: async () => ({ execute }),
  });
}

/** leer de la conexión un campo que el manifiesto no declara */
export function noCompila3() {
  defineConnector({
    manifest: BASE,
    test: async (config) => {
      expectTypeOf(config.host).toEqualTypeOf<string>();
      expectTypeOf(config.port).toEqualTypeOf<number | undefined>();
      // @ts-expect-error `password` no está entre los campos.
      void config.password;
      return testReport([]);
    },
    open: async () => ({ execute, close }),
  });
}

/** un entero es número o texto, un decimal siempre texto, y todos pueden ser nulos */
export function viajaCadaTipo1() {
  expectTypeOf<CommonValue<"integer">>().toEqualTypeOf<number | string | null>();
  expectTypeOf<CommonValue<"decimal">>().toEqualTypeOf<string | null>();
  expectTypeOf<CommonValue<"float">>().toEqualTypeOf<number | null>();
  expectTypeOf<CommonValue<"boolean">>().toEqualTypeOf<boolean | null>();
  expectTypeOf<CommonValue<"binary">>().toEqualTypeOf<string | null>();
}
