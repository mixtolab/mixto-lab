/**
 * The server the S3 store connects to (ADR 0121). The connector rule uses it so as not to let them
 * reach the installation's store: it has to be the same one the store sends each request to. The
 * addresses and keys are made up.
 */
import { describe, expect, it } from "vitest";
import { createS3FileStore, s3RequestHost } from "./s3";

/** The server of the first request the store sends. */
async function hostOfRequests(urlStyle: "path" | "virtual"): Promise<string> {
  const seen: string[] = [];
  const store = createS3FileStore({
    endpoint: "http://almacen.ejemplo.test:9000",
    region: "region-1",
    bucket: "mixto",
    accessKeyId: "id",
    secretAccessKey: "secreto-inventado",
    urlStyle,
    fetch: async (input) => {
      seen.push(new URL(String(input)).host);
      return new Response(null, { status: 404 });
    },
  });
  await store.get("a.txt");
  return seen[0] ?? "";
}

describe("s3RequestHost", () => {
  it("en estilo path, el servidor de la dirección con su puerto", async () => {
    const options = { endpoint: "http://almacen.ejemplo.test:9000", bucket: "mixto" };
    expect(s3RequestHost(options)).toBe("almacen.ejemplo.test:9000");
    expect(s3RequestHost({ ...options, urlStyle: "path" })).toBe(await hostOfRequests("path"));
  });

  it("en estilo virtual, el contenedor delante del servidor, como manda el almacén", async () => {
    const options = {
      endpoint: "http://almacen.ejemplo.test:9000",
      bucket: "mixto",
      urlStyle: "virtual" as const,
    };
    expect(s3RequestHost(options)).toBe("mixto.almacen.ejemplo.test:9000");
    expect(s3RequestHost(options)).toBe(await hostOfRequests("virtual"));
  });
});
