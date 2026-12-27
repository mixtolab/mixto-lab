import { describe, expect, it } from "vitest";
import {
  authorizationHeader,
  canonicalQuery,
  canonicalRequest,
  encodeRfc3986,
  sha256Hex,
  signingKey,
  toAmzDate,
} from "./signature";

describe("firma del protocolo S3", () => {
  it("deriva la llave de firma igual que el ejemplo publicado del protocolo", () => {
    // Ejemplo de la especificación de la firma, versión 4.
    const key = signingKey(
      "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      "20120215",
      "us-east-1",
      "iam",
    );
    expect(key.toString("hex")).toBe(
      "f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d",
    );
  });

  it("codifica todo menos letras, dígitos y -._~", () => {
    expect(encodeRfc3986("a b+c/ñ*()!'~._-")).toBe("a%20b%2Bc%2F%C3%B1%2A%28%29%21%27~._-");
  });

  it("ordena la consulta por nombre codificado y deja vacíos los valores vacíos", () => {
    expect(canonicalQuery({ prefix: "", "list-type": "2", "continuation-token": "a/b=" })).toBe(
      "continuation-token=a%2Fb%3D&list-type=2&prefix=",
    );
  });

  it("arma la petición canónica y la firma como dice el protocolo", () => {
    const empty = sha256Hex("");
    expect(empty).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    const request = {
      method: "get",
      path: "/mixto/carpeta/archivo.txt",
      query: { "list-type": "2", prefix: "" },
      headers: {
        Host: "files.example.test:9000",
        "X-Amz-Date": "20300102T030405Z",
        "x-amz-content-sha256": `  ${empty} `,
      },
      payloadHash: empty,
      amzDate: "20300102T030405Z",
    };
    // Escrita a mano desde la especificación: método, ruta, consulta, cabeceras en minúscula
    // ordenadas y recortadas, línea en blanco, cabeceras firmadas y huella del cuerpo.
    const expected = [
      "GET",
      "/mixto/carpeta/archivo.txt",
      "list-type=2&prefix=",
      "host:files.example.test:9000",
      `x-amz-content-sha256:${empty}`,
      "x-amz-date:20300102T030405Z",
      "",
      "host;x-amz-content-sha256;x-amz-date",
      empty,
    ].join("\n");
    expect(canonicalRequest(request)).toEqual({
      text: expected,
      signedHeaders: "host;x-amz-content-sha256;x-amz-date",
    });
    // La firma esperada se calculó aparte, con openssl, sobre la petición canónica de arriba.
    expect(
      authorizationHeader(request, {
        accessKeyId: "id-prueba",
        secretAccessKey: "secreto-prueba",
        region: "region-1",
        service: "s3",
      }),
    ).toBe(
      "AWS4-HMAC-SHA256 Credential=id-prueba/20300102/region-1/s3/aws4_request, " +
        "SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=a2e479bb54a87ae89cf947c6ba00039c7f96145a1005dc2d7d50b9052fc92d4d",
    );
  });

  it("escribe la fecha del protocolo sin separadores ni milésimas", () => {
    expect(toAmzDate(new Date("2030-01-02T03:04:05.678Z"))).toBe("20300102T030405Z");
  });
});
