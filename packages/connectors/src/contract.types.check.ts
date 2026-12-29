/**
 * What the contract demands on compiling, and no code runs. Each `expectTypeOf` and each
 * `@ts-expect-error` of this file is a `tsc` check: if a line stopped holding (or the one that must
 * fail stopped failing), `pnpm typecheck` goes red. They are not vitest tests because there is
 * nothing to execute: a test without assertions passes without checking anything, and the test gate
 * (ADR 0119) does not let them in. Those that do execute something are in `contract.types.test.ts`.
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

/** the connection data carries the type of each field */
export function tipoDelManifiesto1() {
  expectTypeOf<ConfigOf<SqlManifest>>().toEqualTypeOf<{
    readonly host: string;
    readonly port: number;
    readonly user: string;
    readonly password: string;
  }>();
}

/** an optional field without a default value may be missing */
export function tipoDelManifiesto2() {
  expectTypeOf<ConfigOf<typeof BASE>>().toEqualTypeOf<{
    readonly host: string;
    readonly port?: number;
  }>();
}

/** a closed list is the union of its options */
export function tipoDelManifiesto3() {
  expectTypeOf<ResourceOptionsOf<RowsManifest>>().toEqualTypeOf<{
    readonly separator: "comma" | "semicolon";
    readonly firstRows?: number;
  }>();
}

/** a conditional field may be missing even if required */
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

/** a sql connector has no resource options */
export function tipoDelManifiesto5() {
  expectTypeOf<ResourceOptionsOf<SqlManifest>>().toEqualTypeOf<Record<string, never>>();
}

/** without knowing the manifest in detail, the values go loose */
export function tipoDelManifiesto6() {
  expectTypeOf<ConfigOf<ConnectorManifest>>().toEqualTypeOf<FieldValues>();
  expectTypeOf<SessionOf<ConnectorManifest>>().toEqualTypeOf<ConnectorSession>();
}

/** it has exactly the declared methods */
export function sesionDelManifiesto1() {
  expectTypeOf<keyof SessionOf<SqlManifest>>().toEqualTypeOf<
    "execute" | "introspect" | "estimate" | "start" | "check" | "collect" | "stop" | "close"
  >();
  expectTypeOf<keyof SessionOf<RowsManifest>>().toEqualTypeOf<"read" | "introspect" | "close">();
  expectTypeOf<keyof SessionOf<typeof BASE>>().toEqualTypeOf<"execute" | "close">();
}

/** reading a resource receives the options with their type */
export function sesionDelManifiesto2() {
  expectTypeOf<SessionOf<RowsManifest>["read"]>()
    .parameter(0)
    .toEqualTypeOf<ReadRequest<ResourceOptionsOf<RowsManifest>>>();
}

/** the fake connectors come out with the type of their manifest */
export function sesionDelManifiesto3() {
  expectTypeOf(createMemorySqlConnector([])).toEqualTypeOf<Connector<SqlManifest>>();
  expectTypeOf(createMemoryRowsConnector([])).toEqualTypeOf<Connector<RowsManifest>>();
}

/** every connector serves where any one is expected */
export function sesionDelManifiesto4() {
  expectTypeOf<Connector<SqlManifest>>().toExtend<AnyConnector>();
  expectTypeOf<Connector<RowsManifest>>().toExtend<AnyConnector>();
  expectTypeOf<Connector<typeof BASE>>().toExtend<AnyConnector>();
  expectTypeOf<SessionOf<SqlManifest>>().toExtend<ConnectorSession>();
  expectTypeOf<SessionOf<RowsManifest>>().toExtend<ConnectorSession>();
}

/** a sql connector without `execute`, or a row one without `read` */
export function noCompila1() {
  defineConnector({
    manifest: BASE,
    test,
    // @ts-expect-error The session of a sql connector is missing `execute`.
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
    // @ts-expect-error The session of a row connector is missing `read`.
    open: async () => ({ execute, close }),
  });
}

/** a session without `close` */
export function noCompila2() {
  defineConnector({
    manifest: BASE,
    test,
    // @ts-expect-error Every session is closed.
    open: async () => ({ execute }),
  });
}

/** reading from the connection a field the manifest does not declare */
export function noCompila3() {
  defineConnector({
    manifest: BASE,
    test: async (config) => {
      expectTypeOf(config.host).toEqualTypeOf<string>();
      expectTypeOf(config.port).toEqualTypeOf<number | undefined>();
      // @ts-expect-error `password` is not among the fields.
      void config.password;
      return testReport([]);
    },
    open: async () => ({ execute, close }),
  });
}

/** an integer is a number or text, a decimal always text, and all can be null */
export function viajaCadaTipo1() {
  expectTypeOf<CommonValue<"integer">>().toEqualTypeOf<number | string | null>();
  expectTypeOf<CommonValue<"decimal">>().toEqualTypeOf<string | null>();
  expectTypeOf<CommonValue<"float">>().toEqualTypeOf<number | null>();
  expectTypeOf<CommonValue<"boolean">>().toEqualTypeOf<boolean | null>();
  expectTypeOf<CommonValue<"binary">>().toEqualTypeOf<string | null>();
}
