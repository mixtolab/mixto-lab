/**
 * La firma contra los ejemplos publicados, no contra la fuente simulada (que firma con este mismo
 * código y no probaría nada si los dos se equivocaran igual).
 *
 * Dos fuentes, copiadas como datos (las llaves son las de ejemplo que publican, no sirven para
 * nada):
 * - Los ejemplos de la documentación pública del almacén de objetos para la firma en la cabecera
 *   con el cuerpo en un solo trozo: un `GET` con `range`, un `PUT` y un listado.
 * - El juego de pruebas público de la firma versión 4 (el de la biblioteca `aws-c-auth`, carpeta
 *   `tests/aws-signing-test-suite/v4`), los casos de firma en la cabecera que aplican a un `GET`.
 *   Los casos "unnormalized" son los de un almacén de objetos: la ruta no se normaliza.
 */
import { describe, expect, it } from "vitest";
import {
  ALGORITHM,
  amzDate,
  canonicalQuery,
  EMPTY_PAYLOAD_HASH,
  encodePath,
  type SigningKey,
  signRequest,
} from "./sigv4";

describe("los ejemplos de la documentación del almacén", () => {
  const key: SigningKey = {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  };
  const time = new Date("2013-05-24T00:00:00Z");
  const host = "examplebucket.s3.amazonaws.com";

  it("GET de un archivo con range", () => {
    const signed = signRequest(
      {
        method: "GET",
        canonicalUri: encodePath("/test.txt"),
        query: [],
        headers: { Host: host, Range: "bytes=0-9", "x-amz-content-sha256": EMPTY_PAYLOAD_HASH },
        payloadHash: EMPTY_PAYLOAD_HASH,
        region: "us-east-1",
        service: "s3",
        time,
      },
      key,
    );
    expect(signed.canonicalRequest).toBe(
      [
        "GET",
        "/test.txt",
        "",
        `host:${host}`,
        "range:bytes=0-9",
        `x-amz-content-sha256:${EMPTY_PAYLOAD_HASH}`,
        "x-amz-date:20130524T000000Z",
        "",
        "host;range;x-amz-content-sha256;x-amz-date",
        EMPTY_PAYLOAD_HASH,
      ].join("\n"),
    );
    expect(signed.stringToSign).toBe(
      [
        ALGORITHM,
        "20130524T000000Z",
        "20130524/us-east-1/s3/aws4_request",
        "7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972",
      ].join("\n"),
    );
    expect(signed.signature).toBe(
      "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    expect(signed.headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    expect(signed.headers["x-amz-date"]).toBe("20130524T000000Z");
  });

  it("PUT con un nombre que hay que codificar", () => {
    const payloadHash = "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072";
    const canonicalUri = encodePath("/test$file.text");
    expect(canonicalUri).toBe("/test%24file.text");
    const signed = signRequest(
      {
        method: "PUT",
        canonicalUri,
        query: [],
        headers: {
          Date: "Fri, 24 May 2013 00:00:00 GMT",
          Host: host,
          "x-amz-storage-class": "REDUCED_REDUNDANCY",
          "x-amz-content-sha256": payloadHash,
        },
        payloadHash,
        region: "us-east-1",
        service: "s3",
        time,
      },
      key,
    );
    expect(signed.signature).toBe(
      "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
    );
  });

  it("un listado: los parámetros se ordenan", () => {
    const query = [
      ["prefix", "J"],
      ["max-keys", "2"],
    ] as const;
    expect(canonicalQuery(query)).toBe("max-keys=2&prefix=J");
    const signed = signRequest(
      {
        method: "GET",
        canonicalUri: "/",
        query,
        headers: { host, "x-amz-content-sha256": EMPTY_PAYLOAD_HASH },
        payloadHash: EMPTY_PAYLOAD_HASH,
        region: "us-east-1",
        service: "s3",
        time,
      },
      key,
    );
    expect(signed.signature).toBe(
      "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
    );
  });
});

describe("el juego de pruebas público de la firma", () => {
  const key: SigningKey = {
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  };
  const time = new Date("2015-08-30T12:36:00Z");
  const host = "example.amazonaws.com";

  interface Case {
    readonly name: string;
    /** La ruta como va en la petición, sin codificar. */
    readonly path: string;
    readonly query?: readonly (readonly [string, string])[];
    readonly headers?: Readonly<Record<string, string>>;
    readonly sessionToken?: string;
    /** La ruta y los parámetros como los firma el caso. */
    readonly canonicalUri: string;
    readonly canonicalQuery: string;
    readonly stringToSignHash?: string;
    readonly signature: string;
  }

  const unreserved = "-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const cases: readonly Case[] = [
    {
      name: "get-vanilla",
      path: "/",
      canonicalUri: "/",
      canonicalQuery: "",
      stringToSignHash: "bb579772317eb040ac9ed261061d46c1f17a8133879d6129b6e1c25292927e63",
      signature: "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    },
    {
      name: "get-unreserved",
      path: `/${unreserved}`,
      canonicalUri: `/${unreserved}`,
      canonicalQuery: "",
      signature: "07ef7494c76fa4850883e2b006601f940f8a34d404d0cfa977f52a65bbf5f24f",
    },
    {
      name: "get-utf8",
      path: "/ሴ",
      canonicalUri: "/%E1%88%B4",
      canonicalQuery: "",
      signature: "8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85",
    },
    {
      name: "get-space-unnormalized",
      path: "/example space/",
      canonicalUri: "/example%20space/",
      canonicalQuery: "",
      signature: "652487583200325589f1fba4c7e578f72c47cb61beeca81406b39ddec1366741",
    },
    {
      name: "get-slashes-unnormalized",
      path: "//example//",
      canonicalUri: "//example//",
      canonicalQuery: "",
      signature: "87cca117541a147f6df867677d98a7d80dff226d2bfca9e4ffa899665623c7e5",
    },
    {
      name: "get-relative-unnormalized",
      path: "/example/..",
      canonicalUri: "/example/..",
      canonicalQuery: "",
      signature: "eca7ead57bb5aa5c8e28007acd4ff04e1ff9a0ff3b237ec1554a184887ff9282",
    },
    {
      name: "get-vanilla-query-order-key-case",
      path: "/",
      query: [
        ["Param2", "value2"],
        ["Param1", "value1"],
      ],
      canonicalUri: "/",
      canonicalQuery: "Param1=value1&Param2=value2",
      signature: "b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500",
    },
    {
      name: "get-vanilla-query-unreserved",
      path: "/",
      query: [[unreserved, unreserved]],
      canonicalUri: "/",
      canonicalQuery: `${unreserved}=${unreserved}`,
      signature: "9c3e54bfcdf0b19771a7f523ee5669cdf59bc7cc0884027167c21bb143a40197",
    },
    {
      name: "get-vanilla-utf8-query",
      path: "/",
      query: [["ሴ", "bar"]],
      canonicalUri: "/",
      canonicalQuery: "%E1%88%B4=bar",
      signature: "2cdec8eed098649ff3a119c94853b13c643bcf08f8b0a1d91e12c9027818dd04",
    },
    {
      name: "get-vanilla-empty-query-key",
      path: "/",
      query: [["Param1", "value1"]],
      canonicalUri: "/",
      canonicalQuery: "Param1=value1",
      signature: "a67d582fa61cc504c4bae71f336f98b97f1ea3c7a6bfe1b6e45aec72011b9aeb",
    },
    {
      name: "get-vanilla-with-session-token",
      path: "/",
      sessionToken: "6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267",
      canonicalUri: "/",
      canonicalQuery: "",
      stringToSignHash: "067b36aa60031588cea4a4cde1f21215227a047690c72247f1d70b32fbbfad2b",
      signature: "07ec1639c89043aa0e3e2de82b96708f198cceab042d4a97044c66dd9f74e7f8",
    },
    {
      name: "get-header-value-trim",
      path: "/",
      headers: { "My-Header1": " value1", "My-Header2": ' "a   b   c"' },
      canonicalUri: "/",
      canonicalQuery: "",
      stringToSignHash: "a726db9b0df21c14f559d0a978e563112acb1b9e05476f0a6a1c7d68f28605c7",
      signature: "acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736",
    },
  ];

  for (const item of cases) {
    it(item.name, () => {
      const canonicalUri = encodePath(item.path);
      expect(canonicalUri).toBe(item.canonicalUri);
      const query = item.query ?? [];
      expect(canonicalQuery(query)).toBe(item.canonicalQuery);
      const signed = signRequest(
        {
          method: "GET",
          canonicalUri,
          query,
          headers: { Host: host, ...item.headers },
          payloadHash: EMPTY_PAYLOAD_HASH,
          region: "us-east-1",
          service: "service",
          time,
        },
        item.sessionToken === undefined ? key : { ...key, sessionToken: item.sessionToken },
      );
      const lines = signed.stringToSign.split("\n");
      expect(lines.slice(0, 3)).toEqual([
        ALGORITHM,
        "20150830T123600Z",
        "20150830/us-east-1/service/aws4_request",
      ]);
      if (item.stringToSignHash !== undefined) expect(lines[3]).toBe(item.stringToSignHash);
      expect(signed.signature).toBe(item.signature);
    });
  }

  it("las cabeceras recortadas, como las firma el caso", () => {
    const signed = signRequest(
      {
        method: "GET",
        canonicalUri: "/",
        query: [],
        headers: { Host: host, "My-Header1": " value1", "My-Header2": ' "a   b   c"' },
        payloadHash: EMPTY_PAYLOAD_HASH,
        region: "us-east-1",
        service: "service",
        time,
      },
      key,
    );
    expect(signed.canonicalRequest).toBe(
      [
        "GET",
        "/",
        "",
        `host:${host}`,
        "my-header1:value1",
        'my-header2:"a b c"',
        "x-amz-date:20150830T123600Z",
        "",
        "host;my-header1;my-header2;x-amz-date",
        EMPTY_PAYLOAD_HASH,
      ].join("\n"),
    );
  });

  it("la credencial temporal viaja firmada", () => {
    const sessionToken = "6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267";
    const signed = signRequest(
      {
        method: "GET",
        canonicalUri: "/",
        query: [],
        headers: { Host: host },
        payloadHash: EMPTY_PAYLOAD_HASH,
        region: "us-east-1",
        service: "service",
        time,
      },
      { ...key, sessionToken },
    );
    expect(signed.headers["x-amz-security-token"]).toBe(sessionToken);
    expect(signed.headers.authorization).toContain(
      "SignedHeaders=host;x-amz-date;x-amz-security-token,",
    );
  });
});

describe("lo propio de la firma", () => {
  it("la fecha va en UTC, sin importar la zona de la máquina", () => {
    expect(amzDate(new Date("2031-03-09T23:59:58.123-05:00"))).toBe("20310310T045958Z");
  });

  it("el secreto no aparece en lo que viaja", () => {
    const secretAccessKey = "secreto-inventado-para-la-prueba";
    const signed = signRequest(
      {
        method: "GET",
        canonicalUri: "/datos/ventas.csv",
        query: [],
        headers: { host: "almacen.ejemplo.test" },
        payloadHash: EMPTY_PAYLOAD_HASH,
        region: "region-inventada",
        service: "s3",
        time: new Date("2031-01-01T00:00:00Z"),
      },
      { accessKeyId: "LLAVEINVENTADA", secretAccessKey },
    );
    const sent = JSON.stringify(signed);
    expect(sent).not.toContain(secretAccessKey);
    expect(signed.headers.authorization).toContain("Credential=LLAVEINVENTADA/20310101/");
  });

  it("codifica lo que la firma pide codificado", () => {
    expect(encodePath("/a b/c+d/e~f/(x)!*'")).toBe("/a%20b/c%2Bd/e~f/%28x%29%21%2A%27");
  });
});
