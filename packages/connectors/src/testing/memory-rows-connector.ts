/**
 * Un conector de mentira de la familia `tabular`, sobre la fuente en memoria. No ejecuta
 * consultas: entrega las filas de un recurso. Lee de dos formas:
 * - Un recurso del catálogo, por su ruta.
 * - Un contenido que subió una persona: texto separado por comas o por punto y coma, con los
 *   nombres de las columnas en la primera línea.
 */
import { AppError } from "@mixto/core";
import { defineConnector, type ReadRequest, type UploadedContent } from "../connector";
import { cursorFromBatches } from "../cursor";
import { SourceError } from "../errors";
import type { ConnectorManifest } from "../manifest";
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  createRowEncoder,
  type Row,
  toCommonValue,
} from "../values";
import type { MemorySource, MemoryTable } from "./memory-source";
import {
  MEMORY_CONNECTION_FIELDS,
  memoryCursor,
  reachMemorySource,
  testMemorySource,
} from "./memory-sql-connector";

export const MEMORY_ROWS_MANIFEST = {
  contract: 3,
  id: "memory-rows",
  version: "1.0.0",
  name: { en: "In-memory tables", es: "Tablas en memoria" },
  family: "tabular",
  settingsVersion: 1,
  config: { fields: MEMORY_CONNECTION_FIELDS },
  resource: {
    fields: [
      {
        key: "firstRows",
        kind: "integer",
        label: { en: "Only the first rows", es: "Solo las primeras filas" },
        help: {
          en: "Leave it empty to read every row.",
          es: "Déjalo vacío para leer todas las filas.",
        },
        required: false,
        min: 1,
      },
      {
        key: "separator",
        kind: "select",
        label: { en: "Separator", es: "Separador" },
        required: false,
        default: "comma",
        options: [
          { value: "comma", label: { en: "Comma", es: "Coma" } },
          { value: "semicolon", label: { en: "Semicolon", es: "Punto y coma" } },
        ],
      },
    ],
    // Lee lo subido solo como UTF-8 (`textOf`).
    upload: { extensions: ["csv"], text: [{ extension: "csv", encodings: ["utf-8"] }] },
  },
  capabilities: ["catalog", "cancel", "streaming"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;

type Overrides = Readonly<Record<string, CommonType>>;

async function textOf(upload: UploadedContent): Promise<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    for await (const chunk of upload.stream()) text += decoder.decode(chunk, { stream: true });
    text += decoder.decode();
  } catch (cause) {
    throw new SourceError("configuration", "The uploaded content is not valid text", { cause });
  }
  return text;
}

/** Lee una celda de texto como el tipo pedido. Una celda vacía es un valor nulo. */
function cellAs(column: ColumnInfo, cell: string): CommonValue {
  if (cell === "") return null;
  try {
    if (column.type === "boolean" && (cell === "true" || cell === "false")) return cell === "true";
    if (column.type === "json") return toCommonValue("json", JSON.parse(cell));
    return toCommonValue(column.type, cell);
  } catch (cause) {
    // El mensaje es fijo. El original nombra la columna, nunca el valor.
    throw new SourceError("configuration", "A column cannot be read as the requested type", {
      sourceMessage: `column "${column.name}" cannot be read as ${column.type}`,
      cause,
    });
  }
}

/** Arma una tabla con lo subido. Toda columna es texto salvo las que la persona corrigió. */
async function uploadedTable(
  upload: UploadedContent,
  separator: string,
  overrides: Overrides,
): Promise<{ columns: ColumnInfo[]; rows: Row[] }> {
  const lines = (await textOf(upload)).split(/\r?\n/).filter((line) => line !== "");
  const [header, ...body] = lines;
  if (header === undefined) {
    throw new SourceError("configuration", "The uploaded content has no header line");
  }
  const columns = header.split(separator).map((name): ColumnInfo => {
    const type = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
    return { name, type: type ?? "text" };
  });
  const rows = body.map((line) => {
    const cells = line.split(separator);
    return columns.map((column, index) => cellAs(column, cells[index] ?? ""));
  });
  return { columns, rows };
}

/** Una tabla de la fuente con los tipos corregidos. Solo sabe pasar una columna a texto. */
function withOverrides(table: MemoryTable, overrides: Overrides): MemoryTable {
  const encode = createRowEncoder(table.columns);
  const columns = table.columns.map((column): ColumnInfo => {
    const wanted = Object.hasOwn(overrides, column.name) ? overrides[column.name] : undefined;
    if (wanted === undefined || wanted === column.type) return column;
    if (wanted !== "text") {
      throw new SourceError("configuration", "A column cannot be read as the requested type", {
        sourceMessage: `column "${column.name}" cannot be read as ${wanted}`,
      });
    }
    return { ...column, type: "text" };
  });
  const rows = table.rows.map((raw) =>
    encode(raw).map((value, index) => {
      const changed = columns[index]?.type !== table.columns[index]?.type;
      if (!changed || value === null) return value;
      return typeof value === "string" ? value : JSON.stringify(value);
    }),
  );
  return { ...table, columns, rows };
}

export function createMemoryRowsConnector(sources: readonly MemorySource[]) {
  return defineConnector({
    manifest: MEMORY_ROWS_MANIFEST,

    test: (config, context) => testMemorySource(sources, config, context),

    async open(config, context) {
      const { source, account } = await reachMemorySource(sources, config, context);
      source.activity.openSessions += 1;
      let open = true;
      const assertOpen = () => {
        if (!open) throw new AppError("internal", "The session is closed");
      };
      const assertCanRead = () => {
        if (!account.canRead) {
          throw new SourceError("permission", "The credential is not allowed to read");
        }
      };

      return {
        async introspect(request) {
          assertOpen();
          assertCanRead();
          const all = source.options.tables;
          return {
            resources: all.slice(0, request.maxResources).map((table) => ({
              path: table.path,
              kind: table.kind ?? "table",
              columns: table.columns,
            })),
            truncated: all.length > request.maxResources,
          };
        },

        async read(request, call) {
          assertOpen();
          assertCanRead();
          const overrides = request.typeOverrides ?? {};
          const firstRows = request.options.firstRows ?? Number.POSITIVE_INFINITY;
          const limits = {
            ...request.limits,
            maxRows: Math.min(request.limits.maxRows, firstRows),
          };
          source.activity.queries += 1;
          if (request.upload) {
            const separator = request.options.separator === "semicolon" ? ";" : ",";
            const { columns, rows } = await uploadedTable(request.upload, separator, overrides);
            const size = Math.max(1, limits.maxBatchRows);
            const kept = rows.slice(0, limits.maxRows);
            const batches: Row[][] = [];
            for (let start = 0; start < kept.length; start += size) {
              batches.push(kept.slice(start, start + size));
            }
            return cursorFromBatches(columns, batches);
          }
          const table = tableOf(source, request);
          const typed = withOverrides(table, overrides);
          return memoryCursor(source, typed, typed.rows, limits, call);
        },

        async close() {
          if (!open) return;
          open = false;
          source.activity.openSessions -= 1;
        },
      };
    },
  });
}

function tableOf(source: MemorySource, request: ReadRequest<unknown>): MemoryTable {
  if (!request.resource) {
    throw new SourceError("configuration", "Choose a resource to read, or upload a file");
  }
  const table = source.table(request.resource);
  if (!table) throw new SourceError("configuration", "That resource does not exist in the source");
  return table;
}
