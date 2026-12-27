/**
 * La línea de comandos. Las direcciones con clave y las fichas entran por variables de entorno,
 * nunca como argumento: los argumentos de un proceso los ve cualquiera en el equipo.
 *
 *   pnpm --filter @mixto/reference-data generate resumen --config ruta.json
 *   pnpm --filter @mixto/reference-data generate csv|json|xlsx --config ruta.json --salida carpeta
 *     (con `--tablas a,b` solo esas)
 *   REFERENCE_DATA_DATABASE_URL=... pnpm ... generate postgres --config ruta.json --esquema nombre
 *   REFERENCE_DATA_API_TOKEN=... pnpm ... generate api --config ruta.json --puerto N
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createApiService, listen } from "./api-service";
import { parseConfigDocument } from "./config-document";
import { writeCsv } from "./csv-sink";
import { generate, type Manifest } from "./generate";
import { writeJson } from "./json-sink";
import { loadIntoPostgres } from "./postgres-sink";
import { TABLE_NAMES, type TableName } from "./schema";
import { writeXlsx } from "./xlsx-sink";

const USAGE = "Uso: generate <resumen|csv|json|xlsx|postgres|api> --config <archivo.json>";

const FOLDER_SINKS = { csv: writeCsv, json: writeJson, xlsx: writeXlsx } as const;

const isFolderSink = (name: string): name is keyof typeof FOLDER_SINKS =>
  Object.hasOwn(FOLDER_SINKS, name);

function required(value: string | undefined, what: string): string {
  if (value === undefined || value === "") throw new Error(`Falta ${what}. ${USAGE}`);
  return value;
}

function isTable(name: string): name is TableName {
  return (TABLE_NAMES as readonly string[]).includes(name);
}

const print = (manifest: Manifest): void => {
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
};

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    // `pnpm run` deja un `--` suelto delante de los argumentos.
    args: process.argv.slice(2).filter((argument) => argument !== "--"),
    allowPositionals: true,
    options: {
      config: { type: "string" },
      salida: { type: "string" },
      esquema: { type: "string" },
      puerto: { type: "string" },
      tablas: { type: "string" },
    },
  });
  // `pnpm --filter` corre dentro del paquete: las rutas se miden desde donde se pidió.
  const from = (path: string): string => resolve(process.env.INIT_CWD ?? process.cwd(), path);
  const config = parseConfigDocument(
    readFileSync(from(required(values.config, "--config")), "utf8"),
  );
  const [command = ""] = positionals;
  const tables = values.tablas?.split(",").map((name) => {
    if (!isTable(name)) throw new Error(`No existe la tabla "${name}"`);
    return name;
  });
  if (command === "resumen") {
    print(await generate(config, { write: async () => {} }));
  } else if (isFolderSink(command)) {
    const folder = from(required(values.salida, "--salida"));
    print(await FOLDER_SINKS[command](config, folder, tables ? { tables } : {}));
  } else if (command === "postgres") {
    print(
      await loadIntoPostgres(config, {
        connectionString: required(
          process.env.REFERENCE_DATA_DATABASE_URL,
          "REFERENCE_DATA_DATABASE_URL",
        ),
        schema: required(values.esquema, "--esquema"),
      }),
    );
  } else if (command === "api") {
    const port = Number(required(values.puerto, "--puerto"));
    const service = await createApiService(config, {
      token: required(process.env.REFERENCE_DATA_API_TOKEN, "REFERENCE_DATA_API_TOKEN"),
      ...(tables ? { tables } : {}),
    });
    await listen(service, port);
    process.stdout.write(`Sirviendo en el puerto ${port}, solo en este equipo\n`);
  } else {
    throw new Error(USAGE);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
