/**
 * The network gateway over a secure connection: it connects to the checked address and verifies the
 * certificate against the typed name.
 *
 * The certificate and its key are test ones, made for this file with a made-up name
 * (`seguro.ejemplo.test`). They protect nothing: they only serve to raise a server on the machine
 * itself. It goes in a separate file because it changes, while it lasts, the authorities the
 * process trusts.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import tls, { type TLSSocket } from "node:tls";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sourceErrorClass, toSourceErrorData } from "../errors";
import { textsIn } from "../testing/leaks";
import { createGuardedNetwork, type Resolver } from "./guarded-network";
import { DEFAULT_NETWORK_POLICY } from "./policy";

const TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBszCCAVmgAwIBAgIUXC9UrdUw1HDMMzsxQaqkP5qgczEwCgYIKoZIzj0EAwIw
HjEcMBoGA1UEAwwTc2VndXJvLmVqZW1wbG8udGVzdDAgFw0yNjExMTgxNTA4Mjha
GA8yMTI2MTAyNTE1MDgyOFowHjEcMBoGA1UEAwwTc2VndXJvLmVqZW1wbG8udGVz
dDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABF+admwXcxr24Evm16ha+2rmQrLM
wtSPeTLcn2r7lbgQ1+9I0oVYxi+mniXlw7BxD+kuEn+icYmr+e8JyoHMvi2jczBx
MB0GA1UdDgQWBBS3CwGVrZh4lh9LuPbjxs5Qhh911zAfBgNVHSMEGDAWgBS3CwGV
rZh4lh9LuPbjxs5Qhh911zAeBgNVHREEFzAVghNzZWd1cm8uZWplbXBsby50ZXN0
MA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIhALvpHGb5k+/vUHSe
VUY0sErHYj+oguB/KPpqyRs38DrtAiBrwykBpRvBFXvZxoMMAAmN+GYPg9yOI3zg
uhqGwDXD0Q==
-----END CERTIFICATE-----`;

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgBijxAw8aqo1NyRMX
g9RtNhbgCcDjMZW8kqVHAPE6ndehRANCAARfmnZsF3Ma9uBL5teoWvtq5kKyzMLU
j3ky3J9q+5W4ENfvSNKFWMYvpp4l5cOwcQ/pLhJ/onGJq/nvCcqBzL4t
-----END PRIVATE KEY-----`;

const NAMES: Readonly<Record<string, readonly string[]>> = {
  "seguro.ejemplo.test": ["127.0.0.1"],
  "otro.ejemplo.test": ["127.0.0.1"],
  "metadatos.ejemplo.test": ["169.254.169.254"],
};

const resolve: Resolver = async (host) => {
  const found = NAMES[host];
  if (!found)
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
  return found;
};

let server: Server;
let port: number;
let trusted: string[];
let serverNames: (string | false | null)[];
let requests: string[];

function handle(req: IncomingMessage, res: ServerResponse): void {
  requests.push(`${req.headers.host ?? ""} ${req.url ?? ""}`);
  if (req.url?.startsWith("/a-metadatos")) {
    res.writeHead(302, { location: "https://metadatos.ejemplo.test/latest/" });
    res.end();
    return;
  }
  res.end("seguro");
}

beforeAll(async () => {
  trusted = tls.getCACertificates("default");
  tls.setDefaultCACertificates([...trusted, TEST_CERTIFICATE]);
  server = createServer({ key: TEST_KEY, cert: TEST_CERTIFICATE }, handle);
  server.on("secureConnection", (socket: TLSSocket) => serverNames.push(socket.servername));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  tls.setDefaultCACertificates(trusted);
  await new Promise<void>((done) => server.close(() => done()));
});
beforeEach(() => {
  serverNames = [];
  requests = [];
});

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("conexión segura", () => {
  const SECRET = "ficha-que-no-sale";
  const network = () =>
    createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, resolve, timeoutMs: 5_000 });

  it("conecta a la dirección revisada y presenta el nombre que se escribió", async () => {
    const response = await network().fetch(`https://seguro.ejemplo.test:${port}/datos?x=1`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("seguro");
    expect(serverNames).toEqual(["seguro.ejemplo.test"]);
    expect(requests).toEqual([`seguro.ejemplo.test:${port} /datos?x=1`]);
  });

  it("el certificado se comprueba contra el nombre escrito, no contra la dirección", async () => {
    // Another name, and the address alone, reach the same server: its certificate is not theirs.
    for (const origin of [`https://otro.ejemplo.test:${port}`, `https://127.0.0.1:${port}`]) {
      const error = await failure(() => network().fetch(`${origin}/ruta-privada?token=${SECRET}`));
      expect(toSourceErrorData(error), origin).toMatchObject({
        errorClass: "configuration",
        message: "The server's certificate could not be verified",
      });
      const text = textsIn(error).join("\n");
      expect(text, origin).not.toContain(SECRET);
      expect(text, origin).not.toContain("/ruta-privada");
    }
    expect(requests).toEqual([]);
  });

  it("una redirección segura a una dirección de metadatos se bloquea igual", async () => {
    const error = await failure(() =>
      network().fetch(`https://seguro.ejemplo.test:${port}/a-metadatos`),
    );
    expect(sourceErrorClass(error)).toBe("configuration");
    expect(toSourceErrorData(error)?.message).toBe("That destination is not allowed");
    expect(requests).toHaveLength(1);
  });
});
