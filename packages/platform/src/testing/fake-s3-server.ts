/**
 * A test server that speaks just enough of the S3 protocol (save, read, delete and list by pages),
 * with the objects in memory. It serves to test the adapter without a real service.
 *
 * It checks each request as a service would: it builds the signature again from what arrived over
 * the network and compares it, and verifies the body hash. Since the signature is computed by the
 * adapter's own code, this detects that what was sent does not match what was signed, not an error
 * in the computation; that is tested by the published vectors and the run against a real service.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { authorizationHeader, sha256Hex } from "../files/signature";

export interface FakeS3Server {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Requests rejected by signature or hash, for the test to see. */
  rejected: string[];
  close(): Promise<void>;
}

const escapeXml = (text: string) => text.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

async function readBody(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}

export async function startFakeS3Server(
  options: { pageSize?: number } = {},
): Promise<FakeS3Server> {
  const bucket = "mixto-prueba";
  const region = "region-prueba";
  const accessKeyId = "llave-prueba";
  const secretAccessKey = "secreto-de-prueba-inventado";
  const pageSize = options.pageSize ?? 1000;
  const objects = new Map<string, Uint8Array>();
  const rejected: string[] = [];

  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request);
      const url = new URL(request.url ?? "/", "http://placeholder");
      const amzDate = String(request.headers["x-amz-date"] ?? "");
      const payloadHash = String(request.headers["x-amz-content-sha256"] ?? "");
      const query: Record<string, string> = {};
      for (const [k, v] of url.searchParams) query[k] = v;
      const expected = authorizationHeader(
        {
          method: request.method ?? "GET",
          path: url.pathname,
          query,
          headers: {
            host: String(request.headers.host ?? ""),
            "x-amz-content-sha256": payloadHash,
            "x-amz-date": amzDate,
          },
          payloadHash,
          amzDate,
        },
        { accessKeyId, secretAccessKey, region, service: "s3" },
      );
      const deny = (why: string) => {
        rejected.push(`${request.method} ${url.pathname}: ${why}`);
        response.writeHead(403, { "content-type": "application/xml" });
        response.end(`<Error><Code>AccessDenied</Code><Message>${why}</Message></Error>`);
      };
      if (request.headers.authorization !== expected) return deny("signature mismatch");
      if (payloadHash !== sha256Hex(body)) return deny("payload hash mismatch");

      const [, first, ...rest] = url.pathname.split("/");
      if (first !== bucket) {
        response.writeHead(404, { "content-type": "application/xml" });
        response.end("<Error><Code>NoSuchBucket</Code></Error>");
        return;
      }
      const key = rest.map(decodeURIComponent).join("/");

      if (request.method === "GET" && key === "" && query["list-type"] === "2") {
        const prefix = query.prefix ?? "";
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const start = query["continuation-token"] ? Number(query["continuation-token"]) : 0;
        const page = keys.slice(start, start + pageSize);
        const more = start + pageSize < keys.length;
        const contents = page
          .map(
            (k) =>
              `<Contents><Key>${escapeXml(k)}</Key><Size>${objects.get(k)?.length ?? 0}</Size></Contents>`,
          )
          .join("");
        response.writeHead(200, { "content-type": "application/xml" });
        response.end(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name>` +
            `<IsTruncated>${more}</IsTruncated>${contents}` +
            (more ? `<NextContinuationToken>${start + pageSize}</NextContinuationToken>` : "") +
            "</ListBucketResult>",
        );
        return;
      }
      if (request.method === "PUT" && key !== "") {
        objects.set(key, body);
        response.writeHead(200);
        response.end();
        return;
      }
      if (request.method === "GET" && key !== "") {
        const found = objects.get(key);
        if (!found) {
          response.writeHead(404, { "content-type": "application/xml" });
          response.end("<Error><Code>NoSuchKey</Code></Error>");
          return;
        }
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(Buffer.from(found));
        return;
      }
      if (request.method === "DELETE" && key !== "") {
        objects.delete(key);
        response.writeHead(204);
        response.end();
        return;
      }
      response.writeHead(400);
      response.end();
    })().catch((error: unknown) => {
      response.writeHead(500);
      response.end(String(error));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    rejected,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
