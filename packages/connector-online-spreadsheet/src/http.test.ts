import { reusedChunkBody } from "@mixto/connectors/testing";
import { describe, expect, it } from "vitest";
import { readBody } from "./http";

describe("leer el cuerpo de una respuesta", () => {
  it("copia cada trozo al recibirlo, así unos pocos bytes por trozo no gastan de más", async () => {
    const text = '{"valores":["niño","café"]}';
    const sent = new TextEncoder().encode(text);
    const read = await readBody(
      new Response(reusedChunkBody(sent)),
      1024,
      new AbortController().signal,
    );
    expect(read).toEqual({ text, bytes: sent.byteLength });
  });
});
