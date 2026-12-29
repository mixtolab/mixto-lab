import { afterEach, describe, expect, it, vi } from "vitest";
import { ENGINE_PROVIDERS, EngineError } from "./engine";
import { engineCatalog, isKnownModel, piEngine } from "./pi-engine";

afterEach(() => vi.unstubAllEnvs());

const [anthropic] = engineCatalog();
const model = anthropic?.models[0]?.id ?? "";

describe("the engine over pi-ai", () => {
  it("lists the providers of the contract, each with models", () => {
    expect(engineCatalog().map((p) => p.id)).toEqual([...ENGINE_PROVIDERS]);
    for (const provider of engineCatalog()) expect(provider.models.length).toBeGreaterThan(0);
    expect(isKnownModel("anthropic", model)).toBe(true);
    expect(isKnownModel("anthropic", "no-such-model")).toBe(false);
    expect(isKnownModel("elsewhere", model)).toBe(false);
  });

  it("sends nothing without the workspace's own key, whatever the server has", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "key-of-the-server");
    const sent = vi.fn();
    expect(() => piEngine({ provider: "anthropic", model, apiKey: " " }, { fetch: sent })).toThrow(
      EngineError,
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends the workspace's key and none of the server's", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "key-of-the-server");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "token-of-the-server");
    const headers: string[] = [];
    const rejected: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      headers.push(JSON.stringify([...request.headers]));
      return new Response('{"error":{"message":"invalid x-api-key 4711"}}', { status: 401 });
    };
    const engine = piEngine(
      { provider: "anthropic", model, apiKey: "key-of-the-workspace" },
      { fetch: rejected },
    );
    const failure = await engine
      .complete({ instructions: "rules", message: "question" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EngineError);
    expect((failure as EngineError).failure).toBe("key_rejected");
    expect(String(failure)).not.toContain("4711");
    expect(headers.join()).toContain("key-of-the-workspace");
    expect(headers.join()).not.toContain("of-the-server");
  });

  it("sends nothing the provider's own library takes from the server's environment", async () => {
    const server = {
      ANTHROPIC_API_KEY: "of-the-server-1",
      ANTHROPIC_BASE_URL: "http://of-the-server-2.test",
      ANTHROPIC_CUSTOM_HEADERS:
        "X-Extra: of-the-server-3\nAuthorization: Bearer of-the-server-4\nX-Api-Key: of-the-server-5",
      OPENAI_API_KEY: "of-the-server-6",
      OPENAI_ORG_ID: "of-the-server-7",
      OPENAI_PROJECT_ID: "of-the-server-8",
      OPENAI_BASE_URL: "http://of-the-server-9.test",
      OPENAI_CUSTOM_HEADERS: "X-Extra: of-the-server-10",
      GOOGLE_API_KEY: "of-the-server-11",
      GEMINI_API_KEY: "of-the-server-12",
      GOOGLE_GEMINI_BASE_URL: "http://of-the-server-13.test",
    };
    for (const [name, value] of Object.entries(server)) vi.stubEnv(name, value);
    for (const { id, models } of engineCatalog()) {
      const left: string[] = [];
      const record: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        left.push(`${request.url} ${JSON.stringify([...request.headers])}`);
        return new Response("{}", { status: 401 });
      };
      await expect(
        piEngine(
          { provider: id, model: models[0]?.id ?? "", apiKey: "key-of-the-workspace" },
          { fetch: record },
        ).complete({ instructions: "rules", message: "question" }),
      ).rejects.toBeInstanceOf(EngineError);
      expect(left.length, id).toBeGreaterThan(0);
      expect(left.join(), id).toContain("key-of-the-workspace");
      expect(left.join(), id).not.toContain("of-the-server");
    }
  });

  it("says when the model ran out of room", async () => {
    const reply = (reason: string) => {
      const events = [
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            content: [],
            model,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Sales were 1,2" },
        },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ];
      const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
      return async () =>
        new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const ask = (reason: string) =>
      piEngine({ provider: "anthropic", model, apiKey: "key" }, { fetch: reply(reason) }).complete({
        instructions: "rules",
        message: "question",
      });
    expect(await ask("max_tokens")).toMatchObject({ text: "Sales were 1,2", complete: false });
    expect(await ask("end_turn")).toMatchObject({ text: "Sales were 1,2", complete: true });
  });
});
