/**
 * La ficha de acceso compartida: varios llamados a la vez piden una sola, y si el que la pidió
 * se cancela, los demás no se quedan con su cancelación.
 */
import { generateKeyPairSync } from "node:crypto";
import type { ConnectorNetwork } from "@mixto/connectors";
import { reusedChunkBody } from "@mixto/connectors/testing";
import { parseCredentials } from "@mixto/source-kit/service-account";
import { describe, expect, it, vi } from "vitest";
import { createScrubber, createTokens } from "./api";

function keyFile(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    type: "service_account",
    project_id: "proyecto-de-prueba",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    client_email: "lectora@proyecto-de-prueba.cuentas.test",
  });
}

/** Una red que contesta la ficha solo cuando se le pide, y respeta la cancelación. */
function slowTokenNetwork() {
  const waiting: (() => void)[] = [];
  let issued = 0;
  const network: ConnectorNetwork = {
    async endpoint(target) {
      return { host: "10.20.30.40", port: target.port, serverName: target.host };
    },
    fetch(_url, init) {
      const signal = init?.signal;
      return new Promise<Response>((resolve, reject) => {
        const answer = () => {
          issued += 1;
          resolve(
            new Response(JSON.stringify({ access_token: `ficha-${issued}`, expires_in: 3600 }), {
              status: 200,
            }),
          );
        };
        waiting.push(answer);
        signal?.addEventListener(
          "abort",
          () => {
            waiting.splice(waiting.indexOf(answer), 1);
            reject(signal.reason);
          },
          { once: true },
        );
      });
    },
  };
  return {
    network,
    pending: () => waiting.length,
    answer: () => waiting.shift()?.(),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("la ficha de acceso", () => {
  it("varios llamados a la vez comparten un solo pedido", async () => {
    const fake = slowTokenNetwork();
    const tokens = createTokens({
      network: fake.network,
      key: parseCredentials(keyFile()),
      tokenUrl: new URL("https://acceso.bodega.test/token"),
      scrubber: createScrubber([]),
    });
    const first = tokens.get(new AbortController().signal);
    const second = tokens.get(new AbortController().signal);
    await settle();
    expect(fake.pending()).toBe(1);
    fake.answer();
    expect(await first).toBe("ficha-1");
    expect(await second).toBe("ficha-1");
  });

  it("si el llamado que pidió la ficha se cancela, el otro la pide de nuevo con su señal", async () => {
    const fake = slowTokenNetwork();
    const tokens = createTokens({
      network: fake.network,
      key: parseCredentials(keyFile()),
      tokenUrl: new URL("https://acceso.bodega.test/token"),
      scrubber: createScrubber([]),
    });
    const leaving = new AbortController();
    const first = tokens.get(leaving.signal).catch((error: unknown) => error);
    const second = tokens.get(new AbortController().signal);
    await settle();
    leaving.abort(new Error("quien pidió se fue"));
    expect(String(await first)).toContain("quien pidió se fue");
    await settle();
    // El segundo llamado no recibe la cancelación del primero: hizo su propio pedido.
    expect(fake.pending()).toBe(1);
    fake.answer();
    expect(await second).toBe("ficha-1");
  });
});

describe("leer la respuesta", () => {
  // Sumar el texto trozo a trozo guarda un pedazo de texto por trozo, y el tamaño de los trozos lo
  // elige quien contesta (ADR 0231): se juntan los bytes y se decodifica una sola vez.
  it("junta los bytes y decodifica una sola vez", async () => {
    const answer = JSON.stringify({ access_token: "ficha-niño", expires_in: 3600 });
    const tokens = createTokens({
      network: {
        endpoint: async (target) => ({
          host: "10.20.30.40",
          port: target.port,
          serverName: target.host,
        }),
        fetch: async () => new Response(reusedChunkBody(new TextEncoder().encode(answer))),
      },
      key: parseCredentials(keyFile()),
      tokenUrl: new URL("https://acceso.bodega.test/token"),
      scrubber: createScrubber([]),
    });
    const decode = vi.spyOn(TextDecoder.prototype, "decode");
    try {
      expect(await tokens.get(new AbortController().signal)).toBe("ficha-niño");
      expect(decode).toHaveBeenCalledTimes(1);
    } finally {
      decode.mockRestore();
    }
  });
});
