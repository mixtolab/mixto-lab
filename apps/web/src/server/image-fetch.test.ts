/**
 * The images door (ADR 0212). Internal addresses are tested with the real door and its production
 * rule (`imageNetworkOptions`), with a fake resolver: the rejection arrives before connecting. The
 * content, the caps and the redirects, with a fake network that notes each request.
 */
import type { ConnectorNetwork } from "@mixto/connectors";
import { createGuardedNetwork, type Resolver } from "@mixto/connectors/network";
import { createLogger, isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  fetchImage,
  IMAGE_MAX_BYTES,
  IMAGE_MAX_PIXELS,
  imageNetworkOptions,
  imageNetworkPolicy,
  imageSizeOf,
  sniffImageType,
} from "./image-fetch";

// Image headers built by hand, with the width and height where each format puts them.
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const le32 = (n: number) => [...le16(n & 0xffff), ...le16(n >>> 16)];
const bytes = (...parts: readonly (string | readonly number[])[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : [...p])),
  );
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (w: number, h: number) =>
  bytes(PNG_SIGNATURE, be32(13), "IHDR", be32(w), be32(h), [8, 6, 0, 0, 0]);
// SOI, an APP0 (JFIF) that has to be skipped and the SOF0 with height and width.
const jpeg = (w: number, h: number, frame = 0xc0) =>
  bytes(
    [0xff, 0xd8, 0xff, 0xe0, 0, 16],
    "JFIF\0",
    [1, 1, 0, 0, 1, 0, 1, 0, 0],
    [0xff, frame, 0, 17, 8],
    be16(h),
    be16(w),
    [3],
  );
// The descriptor of a frame: where it goes and how much it measures.
const gifFrame = (w: number, h: number, left = 0, top = 0) =>
  bytes([0x2c], le16(left), le16(top), le16(w), le16(h), [0]);
// The canvas and, without palette or extensions, the first frame of the same size.
const gif = (w: number, h: number, frame = gifFrame(w, h)) =>
  bytes("GIF89a", le16(w), le16(h), [0, 0, 0], [...frame]);
const webp = (w: number, h: number) =>
  bytes(
    "RIFF",
    [0, 0, 0, 0],
    "WEBP",
    "VP8 ",
    [0, 0, 0, 0],
    [0, 0, 0],
    [0x9d, 0x01, 0x2a],
    le16(w),
    le16(h),
  );
const webpLossless = (w: number, h: number) =>
  bytes(
    "RIFF",
    [0, 0, 0, 0],
    "WEBP",
    "VP8L",
    [0, 0, 0, 0],
    [0x2f],
    le32((w - 1) | ((h - 1) << 14)),
  );
const webpExtended = (w: number, h: number) =>
  bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8X", [0, 0, 0, 0], [0, 0, 0, 0], le24(w - 1), le24(h - 1));

const PNG = png(3, 2);
const JPEG = jpeg(3, 2);
const GIF = gif(3, 2);
const WEBP = webp(3, 2);
const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
);

const CONFIG: Parameters<typeof imageNetworkOptions>[0] = {
  CONNECTOR_PRIVATE_NETWORKS: "allow",
  CONNECTOR_BLOCKED_NETWORKS: [],
  DATABASE_URL: "postgres://u:p@db.instalacion.test:5432/mixto",
  S3_ENDPOINT: undefined,
  S3_BUCKET: undefined,
  S3_URL_STYLE: "path",
  REDIS_URL: undefined,
  APP_URL: "https://mixto.instalacion.test",
  PORT: 3000,
  CONNECTOR_INSTALLATION_SERVICES: [],
  CONNECTOR_INSTALLATION_ALLOW: [],
};

/** A public address set on an interface of this machine, as on a rented server. */
const PUBLIC_OF_THIS_MACHINE = "203.1.113.77";

/** As the system responds: `localhost` is this machine. */
const NAMES: Readonly<Record<string, readonly string[]>> = {
  localhost: ["127.0.0.1", "::1"],
  "interno.ejemplo.test": ["10.1.2.3"],
  "mixto.instalacion.test": ["203.0.113.9"],
  "db.instalacion.test": ["10.9.9.9"],
  "esta-maquina.ejemplo.test": [PUBLIC_OF_THIS_MACHINE],
};
const resolve: Resolver = async (host) => {
  const found = NAMES[host];
  if (!found) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  return found;
};

/** The production door of images, with a fake resolver. */
const guarded = () =>
  createGuardedNetwork({
    ...imageNetworkOptions(CONFIG, createLogger({ level: "error" })),
    resolve,
    localAddresses: () => ["127.0.0.1", "::1", PUBLIC_OF_THIS_MACHINE],
  });

async function reasonOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error) && error.code === "source_error") return error.details.reason;
    throw error;
  }
  return "fetched";
}

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** A fake network: each address responds what `routes` says; it notes each request. */
function fakeNetwork(routes: Record<string, () => Response>, fallback?: ConnectorNetwork) {
  const calls: Call[] = [];
  const network: ConnectorNetwork = {
    endpoint: () => Promise.reject(new Error("not used")),
    fetch: async (url, init) => {
      const href = String(url);
      calls.push({ url: href, init });
      const route = routes[href];
      if (route) return route();
      if (fallback) return fallback.fetch(url, init);
      throw new Error("unexpected request");
    },
  };
  return { network, calls };
}

const image = (body: Uint8Array, type = "image/png", headers: Record<string, string> = {}) =>
  new Response(new Blob([body.slice().buffer]), {
    status: 200,
    headers: { "content-type": type, ...headers },
  });

describe("las direcciones internas no se alcanzan", () => {
  const internal = [
    "https://localhost/a.png",
    "https://127.0.0.1/a.png",
    "https://127.8.9.10/a.png",
    "https://10.0.0.1/a.png",
    "https://172.16.0.1/a.png",
    "https://172.31.255.254/a.png",
    "https://192.168.1.1/a.png",
    "https://169.254.169.254/latest/meta-data",
    "https://169.254.1.1/a.png",
    "https://100.100.100.200/a.png",
    "https://[::1]/a.png",
    "https://[fd00:ec2::254]/a.png",
    "https://[fc00::1]/a.png",
    "https://[fe80::1]/a.png",
    "https://[::ffff:10.0.0.1]/a.png",
    "https://2130706433/a.png",
    "https://0x7f.1/a.png",
    "https://interno.ejemplo.test/a.png",
    "https://db.instalacion.test/a.png",
  ];
  for (const url of internal) {
    it(`rechaza ${new URL(url).host}`, async () => {
      expect(await reasonOf(fetchImage(guarded(), url))).toBe("blocked_destination");
    });
  }

  // The machine itself by its public address. The door is looked at without connecting: without the
  // rejection, what happens next depends on the network of the machine running the test.
  for (const host of [
    PUBLIC_OF_THIS_MACHINE,
    "esta-maquina.ejemplo.test",
    `::ffff:${PUBLIC_OF_THIS_MACHINE}`,
  ]) {
    it(`no llega a esta máquina por su dirección pública: ${host}`, async () => {
      await expect(guarded().endpoint({ host, port: 443 })).rejects.toMatchObject({
        errorClass: "configuration",
        sourceMessage: expect.stringContaining("this machine"),
      });
    });
  }

  it("cierra las redes privadas aunque la instalación las abra a los conectores", () => {
    expect(
      imageNetworkPolicy({ ...CONFIG, CONNECTOR_PRIVATE_NETWORKS: "allow" }).privateNetworks,
    ).toBe("deny");
  });

  it("rechaza una redirección hacia una dirección interna: el salto pasa otra vez por la puerta", async () => {
    const { network, calls } = fakeNetwork(
      {
        "https://publico.ejemplo.test/a.png": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://interno.ejemplo.test/b" },
          }),
      },
      guarded(),
    );
    expect(await reasonOf(fetchImage(network, "https://publico.ejemplo.test/a.png"))).toBe(
      "blocked_destination",
    );
    expect(calls.map((c) => c.url)).toEqual([
      "https://publico.ejemplo.test/a.png",
      "https://interno.ejemplo.test/b",
    ]);
  });

  it("rechaza una redirección hacia http sin pedirla", async () => {
    const { network, calls } = fakeNetwork({
      "https://publico.ejemplo.test/a.png": () =>
        new Response(null, {
          status: 301,
          headers: { location: "http://publico.ejemplo.test/a.png" },
        }),
    });
    expect(await reasonOf(fetchImage(network, "https://publico.ejemplo.test/a.png"))).toBe(
      "not_https",
    );
    expect(calls).toHaveLength(1);
  });

  it("corta una cadena de redirecciones larga", async () => {
    const routes: Record<string, () => Response> = {};
    for (let i = 0; i < 6; i++) {
      routes[`https://publico.ejemplo.test/${i}`] = () =>
        new Response(null, { status: 307, headers: { location: `/${i + 1}` } });
    }
    const { network, calls } = fakeNetwork(routes);
    expect(await reasonOf(fetchImage(network, "https://publico.ejemplo.test/0"))).toBe(
      "bad_status",
    );
    expect(calls).toHaveLength(4);
  });
});

describe("solo https", () => {
  for (const url of [
    "http://publico.ejemplo.test/a.png",
    "ftp://publico.ejemplo.test/a.png",
    "data:image/png;base64,iVBORw0KGgo=",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://usuario:clave@publico.ejemplo.test/a.png",
    "no es una dirección",
    `https://publico.ejemplo.test/${"a".repeat(3000)}`,
  ]) {
    it(`rechaza ${url.slice(0, 40)} sin salir a la red`, async () => {
      const { network, calls } = fakeNetwork({});
      expect(await reasonOf(fetchImage(network, url))).toBe("not_https");
      expect(calls).toHaveLength(0);
    });
  }
});

describe("solo el puerto 443", () => {
  // With another port, the reason of the rejection (which goes back to whoever looks) would say
  // which services a public server has open: the app would serve to probe them from its IP.
  for (const port of [22, 80, 444, 5432, 6379, 8443, 65535]) {
    it(`rechaza el puerto ${port} sin salir a la red`, async () => {
      const { network, calls } = fakeNetwork({});
      expect(
        await reasonOf(fetchImage(network, `https://publico.ejemplo.test:${port}/a.png`)),
      ).toBe("bad_port");
      expect(calls).toHaveLength(0);
    });
  }

  it("acepta el 443 escrito: es el de https", async () => {
    const { network, calls } = fakeNetwork({
      "https://publico.ejemplo.test/a.png": () => image(PNG),
    });
    expect(await reasonOf(fetchImage(network, "https://publico.ejemplo.test:443/a.png"))).toBe(
      "fetched",
    );
    expect(calls).toHaveLength(1);
  });

  it("rechaza una redirección a otro puerto", async () => {
    const { network, calls } = fakeNetwork({
      "https://publico.ejemplo.test/a.png": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://publico.ejemplo.test:8443/a.png" },
        }),
    });
    expect(await reasonOf(fetchImage(network, "https://publico.ejemplo.test/a.png"))).toBe(
      "bad_port",
    );
    expect(calls).toHaveLength(1);
  });
});

describe("tope de píxeles, leído de la cabecera", () => {
  const url = "https://publico.ejemplo.test/a";
  const over = { w: 10_000, h: Math.floor(IMAGE_MAX_PIXELS / 10_000) + 1 };

  it("lee ancho y alto de cada formato", () => {
    expect(imageSizeOf("image/png", png(640, 480))).toEqual({ width: 640, height: 480 });
    expect(imageSizeOf("image/jpeg", jpeg(640, 480))).toEqual({ width: 640, height: 480 });
    // Progressive (SOF2).
    expect(imageSizeOf("image/jpeg", jpeg(640, 480, 0xc2))).toEqual({ width: 640, height: 480 });
    expect(imageSizeOf("image/gif", gif(640, 480))).toEqual({ width: 640, height: 480 });
    expect(imageSizeOf("image/webp", webp(640, 480))).toEqual({ width: 640, height: 480 });
    expect(imageSizeOf("image/webp", webpLossless(640, 480))).toEqual({ width: 640, height: 480 });
    expect(imageSizeOf("image/webp", webpExtended(640, 480))).toEqual({ width: 640, height: 480 });
  });

  for (const [name, body] of [
    ["PNG", png(over.w, over.h)],
    ["JPEG", jpeg(over.w, over.h)],
    ["GIF", gif(over.w, over.h)],
    ["WebP", webp(over.w, over.h)],
    ["WebP sin pérdida", webpLossless(over.w, over.h)],
    ["WebP extendido", webpExtended(over.w, over.h)],
  ] as const) {
    it(`rechaza un ${name} que mide de más, aunque pese poco`, async () => {
      expect(body.byteLength).toBeLessThan(64);
      const { network } = fakeNetwork({ [url]: () => image(body) });
      expect(await reasonOf(fetchImage(network, url))).toBe("too_many_pixels");
    });
  }

  // Both cases were checked in Chromium: it opens the large size (review).
  it("cuenta el primer cuadro de un GIF, que agranda el lienzo en el navegador", async () => {
    expect(imageSizeOf("image/gif", gif(1, 1, gifFrame(3000, 2000)))).toEqual({
      width: 3000,
      height: 2000,
    });
    expect(imageSizeOf("image/gif", gif(10, 10, gifFrame(10, 10, 3000, 3000)))).toEqual({
      width: 3010,
      height: 3010,
    });
    // With palette, graphic control and a comment before the frame.
    const full = bytes(
      "GIF89a",
      le16(1),
      le16(1),
      [0x80, 0, 0, 0, 0, 0, 255, 255, 255],
      [0x21, 0xf9, 4, 0, 0, 0, 0, 0],
      [0x21, 0xfe, 2, 65, 66, 0],
      [...gifFrame(over.w, over.h)],
    );
    const { network } = fakeNetwork({ [url]: () => image(full) });
    expect(await reasonOf(fetchImage(network, url))).toBe("too_many_pixels");
  });

  it("no lee un JPEG que esconde su tamaño detrás de un `FF 00`", async () => {
    // `FF 00 00 06`: for libjpeg, junk; read as a chunk with length, it jumps inside the comment,
    // where there is a 1×1 frame. The browser skips the whole comment and opens the real one.
    const fake = [0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0];
    const body = bytes(
      [0xff, 0xd8, 0xff, 0x00, 0x00, 0x06],
      [0xff, 0xfe, 0, fake.length + 2],
      fake,
      [...jpeg(over.w, over.h).subarray(2)],
    );
    expect(imageSizeOf("image/jpeg", body)).toBeNull();
    const { network } = fakeNetwork({ [url]: () => image(body) });
    expect(await reasonOf(fetchImage(network, url))).toBe("not_an_image");
  });

  it("acepta una que mide justo el tope", async () => {
    const { network } = fakeNetwork({ [url]: () => image(png(8000, IMAGE_MAX_PIXELS / 8000)) });
    expect(await reasonOf(fetchImage(network, url))).toBe("fetched");
  });

  it("rechaza una imagen cuyo tamaño no se puede leer, o que mide cero", async () => {
    for (const body of [
      // The PNG signature without its IHDR.
      bytes(PNG_SIGNATURE, be32(13), "tEXt", [0, 0, 0, 0, 0, 0, 0, 0]),
      // A JPEG that starts the image without having said its size.
      bytes([0xff, 0xd8, 0xff, 0xda, 0, 2], [0, 0, 0, 0]),
      png(0, 480),
      gif(640, 0),
      // A GIF without any frame.
      bytes("GIF89a", le16(3), le16(2), [0, 0, 0, 0x3b]),
      // A graphic control that says it measures nothing: each decoder reads something else.
      bytes("GIF89a", le16(3), le16(2), [0, 0, 0], [0x21, 0xf9, 0], [...gifFrame(3, 2)]),
    ]) {
      const { network } = fakeNetwork({ [url]: () => image(body) });
      expect(await reasonOf(fetchImage(network, url))).toBe("not_an_image");
    }
  });
});

describe("solo imágenes, por su contenido", () => {
  const url = "https://publico.ejemplo.test/a";
  for (const [name, body, type] of [
    ["PNG", PNG, "image/png"],
    ["JPEG", JPEG, "image/jpeg"],
    ["GIF", GIF, "image/gif"],
    ["WebP", WEBP, "image/webp"],
  ] as const) {
    it(`acepta ${name} y la sirve con el tipo que se reconoció`, async () => {
      // The header lies about the image type: the content rules.
      const { network } = fakeNetwork({ [url]: () => image(body, "image/x-cualquiera") });
      const got = await fetchImage(network, url);
      expect(got.type).toBe(type);
      expect(got.body).toEqual(body);
    });
  }

  it("rechaza SVG aunque la cabecera diga imagen", async () => {
    const { network } = fakeNetwork({ [url]: () => image(SVG, "image/svg+xml") });
    expect(await reasonOf(fetchImage(network, url))).toBe("not_an_image");
  });

  it("rechaza un SVG que dice ser PNG", async () => {
    const { network } = fakeNetwork({ [url]: () => image(SVG, "image/png") });
    expect(await reasonOf(fetchImage(network, url))).toBe("not_an_image");
  });

  it("rechaza HTML", async () => {
    const html = new TextEncoder().encode("<html><script>1</script></html>");
    const { network } = fakeNetwork({ [url]: () => image(html, "text/html") });
    expect(await reasonOf(fetchImage(network, url))).toBe("not_an_image");
  });

  it("rechaza un PNG que llega como texto", async () => {
    const { network } = fakeNetwork({ [url]: () => image(PNG, "text/plain") });
    expect(await reasonOf(fetchImage(network, url))).toBe("not_an_image");
  });

  it("rechaza lo que no responde 200", async () => {
    const { network } = fakeNetwork({ [url]: () => new Response("no", { status: 404 }) });
    expect(await reasonOf(fetchImage(network, url))).toBe("bad_status");
  });

  it("reconoce solo las cabeceras completas", () => {
    expect(sniffImageType(PNG.subarray(0, 4))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("RIFF\x10\x00\x00\x00WAVE"))).toBeNull();
  });
});

describe("topes", () => {
  const url = "https://publico.ejemplo.test/grande";

  it("rechaza una imagen que declara pasar del tope, sin leerla", async () => {
    const { network } = fakeNetwork({
      [url]: () => image(PNG, "image/png", { "content-length": String(IMAGE_MAX_BYTES + 1) }),
    });
    expect(await reasonOf(fetchImage(network, url))).toBe("too_large");
  });

  it("corta una imagen sin largo declarado al pasar del tope", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = new Uint8Array(256 * 1024);
        if (sent === 0) chunk.set(PNG);
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const { network } = fakeNetwork({
      [url]: () => new Response(body, { status: 200, headers: { "content-type": "image/png" } }),
    });
    expect(await reasonOf(fetchImage(network, url))).toBe("too_large");
    // It stopped reading as soon as it passed: it did not swallow the response (which never ends).
    // At most the chunk that passed the cap was asked for and the one the stream leaves asked
    // ahead.
    expect(sent).toBeLessThanOrEqual(IMAGE_MAX_BYTES + 2 * 256 * 1024);
  });

  // Keeping each chunk cost more than 1 GiB per image when it arrives one byte at a time (review).
  // If it is copied as soon as it arrives, the sender can be reused the same chunk without it
  // showing.
  it("copia cada trozo apenas llega, sin guardarlo", async () => {
    const whole = png(3, 2);
    const chunk = new Uint8Array(1);
    let at = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const byte = whole[at++];
          if (byte === undefined) return controller.close();
          chunk[0] = byte;
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const { network } = fakeNetwork({
      [url]: () => new Response(body, { status: 200, headers: { "content-type": "image/png" } }),
    });
    expect((await fetchImage(network, url)).body).toEqual(whole);
  });

  it("corta una imagen que no termina de llegar", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(PNG);
      },
    });
    const { network } = fakeNetwork({
      [url]: () => new Response(body, { status: 200, headers: { "content-type": "image/png" } }),
    });
    expect(await reasonOf(fetchImage(network, url, { timeoutMs: 50 }))).toBe("timeout");
  });
});

describe("sin nada de quien mira", () => {
  it("pide sin cookies, sin credenciales y sin la página de origen", async () => {
    const url = "https://publico.ejemplo.test/a.png";
    const { network, calls } = fakeNetwork({ [url]: () => image(PNG) });
    await fetchImage(network, url);
    const headers = new Headers(calls[0]?.init?.headers);
    expect([...headers.keys()].sort()).toEqual(["accept", "user-agent"]);
    expect(calls[0]?.init?.redirect).toBe("manual");
    expect(calls[0]?.init?.credentials).toBeUndefined();
  });

  it("ningún rechazo lleva la ruta ni los parámetros de la dirección", async () => {
    const { network } = fakeNetwork({}, guarded());
    try {
      await fetchImage(network, "https://interno.ejemplo.test/ruta-secreta?token=abc123");
    } catch (error) {
      expect(JSON.stringify(error)).not.toMatch(/ruta-secreta|abc123/);
      expect(String(error)).not.toMatch(/ruta-secreta|abc123/);
      return;
    }
    throw new Error("no se rechazó");
  });
});
