import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startFakeS3Server } from "../testing/fake-s3-server";
import { describeFileStoreConformance } from "../testing/files-conformance";
import { serviceSuite } from "../testing/services";
import { S3_TEST_VARIABLES } from "../testing/services-env";
import { createDiskFileStore } from "./disk";
import { createS3FileStore, parseListPage } from "./s3";

describeFileStoreConformance("en disco", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mixto-archivos-"));
  return {
    store: createDiskFileStore(dir),
    sibling: () => createDiskFileStore(dir),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
});

describeFileStoreConformance("S3 (servidor de prueba, páginas de 2)", async () => {
  const server = await startFakeS3Server({ pageSize: 2 });
  const options = { ...server, urlStyle: "path" as const };
  return {
    store: createS3FileStore(options),
    sibling: () => createS3FileStore(options),
    cleanup: async () => {
      await server.close();
      expect(server.rejected).toEqual([]);
    },
  };
});

// Against a real service with the S3 protocol. The automatic check raises one; locally it runs if
// the variables are there, and the run can demand it (`MIXTO_TEST_REQUIRE_SERVICES=s3`, ADR 0107):
// without the variables and demanding it, the suite fails instead of being skipped.
serviceSuite("s3", S3_TEST_VARIABLES, "archivos S3 (servicio real)", () => {
  const options = {
    endpoint: process.env.TEST_S3_ENDPOINT ?? "",
    region: process.env.TEST_S3_REGION ?? "",
    bucket: process.env.TEST_S3_BUCKET ?? "",
    accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? "",
  };
  describeFileStoreConformance("S3 (servicio real)", async () => {
    const store = createS3FileStore(options);
    // Each test starts from an empty store.
    for (const file of await store.list()) await store.delete(file.key);
    return { store, sibling: () => createS3FileStore(options) };
  });
});

describe("archivos en disco", () => {
  it("no deja temporales y no lista lo que no sigue las reglas", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mixto-archivos-"));
    try {
      const store = createDiskFileStore(dir);
      await store.put("a/b.txt", new TextEncoder().encode("x"));
      expect(await readdir(join(dir, ".tmp"))).toEqual([]);
      // Something another tool left in the folder.
      await writeFile(join(dir, "Ajeno.TXT"), "y");
      await mkdir(join(dir, ".oculta"));
      await writeFile(join(dir, ".oculta", "z.txt"), "z");
      expect(await store.list()).toEqual([{ key: "a/b.txt", size: 1 }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("la limpieza borra solo los temporales viejos de escrituras cortadas", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mixto-archivos-"));
    try {
      const store = createDiskFileStore(dir);
      // Without writes yet there is no temporary folder: it is not an error.
      expect(await store.prune?.(new Date())).toBe(0);
      await store.put("informes/enero.csv", new TextEncoder().encode("a,b"));
      // What a process that crashed halfway through writing leaves: an old one and one in progress.
      const now = new Date("2030-01-02T00:00:00.000Z");
      const old = new Date("2030-01-01T00:00:00.000Z");
      await writeFile(join(dir, ".tmp", "cortada"), "medio");
      await utimes(join(dir, ".tmp", "cortada"), old, old);
      await writeFile(join(dir, ".tmp", "en-curso"), "medio");
      await utimes(join(dir, ".tmp", "en-curso"), now, now);

      expect(await store.prune?.(new Date("2030-01-01T12:00:00.000Z"))).toBe(1);
      expect(await readdir(join(dir, ".tmp"))).toEqual(["en-curso"]);
      expect(await store.get("informes/enero.csv")).toEqual(new TextEncoder().encode("a,b"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("crea la carpeta raíz si no existe", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mixto-archivos-"));
    try {
      const store = createDiskFileStore(join(dir, "nueva", "raiz"));
      expect(await store.list()).toEqual([]);
      await store.put("x.txt", new Uint8Array([1]));
      expect(await store.get("x.txt")).toEqual(new Uint8Array([1]));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("archivos S3", () => {
  it("con estilo virtual pone el contenedor en el nombre del servidor", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const store = createS3FileStore({
      endpoint: "https://files.example.test",
      region: "region-1",
      bucket: "mixto",
      accessKeyId: "id",
      secretAccessKey: "secreto",
      urlStyle: "virtual",
      now: () => new Date("2030-01-02T03:04:05.678Z"),
      fetch: async (input, init) => {
        seen.push({ url: String(input), headers: new Headers(init?.headers) });
        return new Response(null, { status: 404 });
      },
    });
    expect(await store.get("carpeta/archivo.txt")).toBeUndefined();
    expect(seen[0]?.url).toBe("https://mixto.files.example.test/carpeta/archivo.txt");
    expect(seen[0]?.headers.get("x-amz-date")).toBe("20300102T030405Z");
    expect(seen[0]?.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=id\/20300102\/region-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
  });

  it("un error del servicio dice el estado y el código, sin la llave", async () => {
    const store = createS3FileStore({
      endpoint: "https://files.example.test",
      region: "region-1",
      bucket: "mixto",
      accessKeyId: "id",
      secretAccessKey: "secreto-que-no-debe-salir",
      fetch: async () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }),
    });
    const error = await store.put("a.txt", new Uint8Array()).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "internal",
      details: { status: 403, storageCode: "AccessDenied" },
    });
    expect(JSON.stringify(error) + String(error)).not.toContain("secreto-que-no-debe-salir");
  });

  it("el servidor de prueba rechaza una firma hecha con otra llave", async () => {
    const server = await startFakeS3Server();
    try {
      const store = createS3FileStore({ ...server, secretAccessKey: "otra-llave" });
      await expect(store.put("a.txt", new Uint8Array([1]))).rejects.toMatchObject({
        details: { status: 403 },
      });
      expect(server.rejected).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("si el contenedor no existe, todo falla: no se confunde con un archivo que falta", async () => {
    const server = await startFakeS3Server();
    try {
      const store = createS3FileStore({ ...server, bucket: "no-existe" });
      const missing = { details: { status: 404, storageCode: "NoSuchBucket" } };
      await expect(store.get("a.txt")).rejects.toMatchObject(missing);
      await expect(store.delete("a.txt")).rejects.toMatchObject(missing);
      await expect(store.put("a.txt", new Uint8Array([1]))).rejects.toMatchObject(missing);
      await expect(store.list()).rejects.toMatchObject(missing);
      expect(server.rejected).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("lee las páginas de la lista y salta lo que no sigue las reglas", () => {
    const page = parseListPage(
      "<ListBucketResult><IsTruncated>true</IsTruncated>" +
        "<Contents><Key>a/b.txt</Key><Size>3</Size></Contents>" +
        "<Contents><Key>Ajeno &amp; raro</Key><Size>1</Size></Contents>" +
        "<NextContinuationToken>tok&amp;en</NextContinuationToken></ListBucketResult>",
    );
    expect(page).toEqual({ items: [{ key: "a/b.txt", size: 3 }], nextToken: "tok&en" });
    expect(
      parseListPage("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"),
    ).toEqual({
      items: [],
      nextToken: undefined,
    });
  });
});
