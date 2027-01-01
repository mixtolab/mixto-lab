import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENGINE_PROVIDERS, EngineError, type EngineProvider } from "./engine";
import { engineCatalog, piBuilderEngine, piEngine } from "./pi-engine";
import type { StepCall, StepReply, StepRequest, StepTool } from "./step";

const model = engineCatalog()[0]?.models[0]?.id ?? "";
const choice = { provider: "anthropic" as const, model, apiKey: "key-of-the-workspace" };

const tool = (name: string): StepTool => ({
  name,
  description: `Made-up tool ${name}`,
  inputSchema: {
    type: "object",
    properties: { bed: { type: "string" } },
    required: ["bed"],
    additionalProperties: false,
  },
});

const ask = (over: Partial<StepRequest> = {}): StepRequest => ({
  instructions: "rules",
  messages: [{ role: "user", text: "Show the beds" }],
  tools: [tool("list_beds"), tool("get_bed")],
  ...over,
});

type Event = Record<string, unknown> & { type: string };

/** A block of an Anthropic reply: its events, without the index. */
interface Block {
  readonly start: Record<string, unknown>;
  readonly deltas: readonly Record<string, unknown>[];
  /** False: the provider never says the block is over. */
  readonly closed?: boolean;
}

const words = (...pieces: string[]): Block => ({
  start: { type: "text", text: "" },
  deltas: pieces.map((text) => ({ type: "text_delta", text })),
});

const call = (id: string, name: string, ...pieces: string[]): Block => ({
  start: { type: "tool_use", id, name, input: {} },
  deltas: pieces.map((partial_json) => ({ type: "input_json_delta", partial_json })),
});

const reasoning = (thinking: string, signature: string): Block => ({
  start: { type: "thinking", thinking: "", signature: "" },
  deltas: [
    { type: "thinking_delta", thinking },
    { type: "signature_delta", signature },
  ],
});

function anthropicEvents(blocks: readonly Block[], stopReason: string): Event[] {
  return [
    {
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        content: [],
        model,
        usage: {
          input_tokens: 10,
          output_tokens: 1,
          cache_read_input_tokens: 200,
          cache_creation_input_tokens: 30,
        },
      },
    },
    ...blocks.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: block.start },
      ...block.deltas.map((delta) => ({ type: "content_block_delta", index, delta })),
      ...(block.closed === false ? [] : [{ type: "content_block_stop", index }]),
    ]),
    { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 7 } },
    { type: "message_stop" },
  ];
}

const sse = (events: readonly Event[]): string =>
  events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

const streamed = (body: string): Response =>
  new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });

interface Sent {
  body: Record<string, unknown>;
}

/** An engine that gets these replies, one per request, and keeps what it sent. */
function engineWith(...replies: string[]) {
  const sent: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    sent.push({ body: (await request.json()) as Record<string, unknown> });
    return streamed(replies[sent.length - 1] ?? "");
  };
  return { engine: piBuilderEngine(choice, { fetch }), sent };
}

const replyTo = (blocks: readonly Block[], stopReason: string, request = ask()) =>
  engineWith(sse(anthropicEvents(blocks, stopReason))).engine.step(request);

const toolsOf = (reply: StepReply): readonly StepCall[] => {
  if (reply.stop !== "tools") throw new Error(`stopped by ${reply.stop}`);
  return reply.calls;
};

const replayOf = (reply: StepReply): string => {
  if (reply.stop === "rejected") throw new Error(reply.reason);
  return reply.replay;
};

const servers: Server[] = [];

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The real `fetch`, with everything it was given, against a local server. */
const toLocal =
  (origin: string): typeof fetch =>
  (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return fetch(`${origin}${url.pathname}`, init);
  };

afterEach(() => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

describe("one step of the builder", () => {
  it("offers the tools and hands over the calls, with their input put together", async () => {
    const { engine, sent } = engineWith(
      sse(
        anthropicEvents(
          [
            words("Let me ", "look."),
            call("a", "list_beds", '{"bed":', '"north"}'),
            call("b", "get_bed", '{"bed":"south"}'),
          ],
          "tool_use",
        ),
      ),
    );
    const heard: string[] = [];
    const reply = await engine.step(ask({ onText: (delta) => heard.push(delta) }));

    expect(toolsOf(reply)).toEqual([
      { id: "a", name: "list_beds", input: { bed: "north" } },
      { id: "b", name: "get_bed", input: { bed: "south" } },
    ]);
    expect(reply.text).toBe("Let me look.");
    // Neither the input of the calls nor anything else comes with the text.
    expect(heard).toEqual(["Let me ", "look."]);
    // What was read from the cache and written to it counts too.
    expect(reply.usage).toMatchObject({ inputTokens: 240, outputTokens: 7 });
    expect(sent).toHaveLength(1);
    // The library adds a placeholder of its own after them, which nothing can call.
    expect(sent[0]?.body.tools).toEqual(
      expect.arrayContaining(
        ["list_beds", "get_bed"].map((name) =>
          expect.objectContaining({ name, input_schema: tool(name).inputSchema }),
        ),
      ),
    );
  });

  it("says when the model finished, also with nothing to say", async () => {
    expect(await replyTo([words("Done.")], "end_turn")).toMatchObject({
      stop: "done",
      text: "Done.",
    });
    expect(await replyTo([], "end_turn", ask({ tools: [] }))).toMatchObject({
      stop: "done",
      text: "",
    });
  });

  it("takes a call without input as an empty object", async () => {
    const reply = await replyTo([call("a", "list_beds")], "tool_use");
    expect(toolsOf(reply)).toEqual([{ id: "a", name: "list_beds", input: {} }]);
  });

  it("hands over a long input and a hundred calls whole", async () => {
    const long = "x".repeat(1_000_000);
    const text = JSON.stringify({ bed: long });
    const pieces = Array.from({ length: Math.ceil(text.length / 50_000) }, (_, i) =>
      text.slice(i * 50_000, (i + 1) * 50_000),
    );
    const many = Array.from({ length: 100 }, (_, i) => call(`c${i}`, "get_bed", `{"bed":"${i}"}`));
    const reply = await replyTo([call("long", "get_bed", ...pieces), ...many], "tool_use");
    expect(toolsOf(reply)).toHaveLength(101);
    expect(toolsOf(reply)[0]?.input).toEqual({ bed: long });
    expect(toolsOf(reply)[100]?.input).toEqual({ bed: "99" });
  });

  const fine = call("ok", "list_beds", '{"bed":"north"}');

  it.each<[string, readonly Block[], string, string]>([
    ["a tool nobody offered", [fine, call("b", "drop_bed", "{}")], "tool_use", "unknown_tool"],
    ["two calls with one id", [fine, call("ok", "get_bed", "{}")], "tool_use", "duplicate_id"],
    ["a call without an id", [call("", "get_bed", "{}")], "tool_use", "duplicate_id"],
    ["input cut short", [fine, call("b", "get_bed", '{"bed":"so')], "tool_use", "bad_input"],
    ["input that is a list", [call("b", "get_bed", '["south"]')], "tool_use", "bad_input"],
    [
      "a call that was never closed",
      [fine, { ...call("b", "get_bed", '{"bed":"so'), closed: false }],
      "tool_use",
      "incomplete",
    ],
    ["calls with an end that does not ask for them", [fine], "end_turn", "incomplete"],
    ["an end that asks for calls and brings none", [words("Wait.")], "tool_use", "incomplete"],
  ])("hands over no call at all with %s", async (_, blocks, stopReason, reason) => {
    const reply = await replyTo(blocks, stopReason);
    expect(reply).toMatchObject({ stop: "rejected", reason, usage: { outputTokens: 7 } });
    expect(reply).not.toHaveProperty("calls");
    expect(reply).not.toHaveProperty("replay");
  });

  it("hands over no call when it ran out of room", async () => {
    const reply = await replyTo(
      [words("Reading"), call("a", "get_bed", '{"bed":"no')],
      "max_tokens",
    );
    expect(reply).toMatchObject({ stop: "length", text: "Reading" });
    expect(reply).not.toHaveProperty("calls");
  });

  it("sends the results back with the reasoning the provider signed", async () => {
    const first = anthropicEvents(
      [reasoning("the north one", "signed-1"), call("a", "get_bed", '{"bed":"north"}')],
      "tool_use",
    );
    const second = anthropicEvents([words("It is there.")], "end_turn");
    const { engine, sent } = engineWith(sse(first), sse(second));
    const heard: string[] = [];
    const asked = await engine.step(ask({ onText: (delta) => heard.push(delta) }));
    expect(heard).toEqual([]);

    await engine.step(
      ask({
        messages: [
          { role: "user", text: "Show the beds" },
          { role: "assistant", text: "", calls: toolsOf(asked), replay: replayOf(asked) },
          { role: "tool", callId: "a", name: "get_bed", text: "north: 6 of 8", failed: false },
        ],
      }),
    );
    expect(sent[1]?.body.messages).toMatchObject([
      { role: "user" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "the north one", signature: "signed-1" },
          { type: "tool_use", id: "a", name: "get_bed", input: { bed: "north" } },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "a", is_error: false }],
      },
    ]);
  });

  it("drops a replay that no longer says what its message says", async () => {
    const first = anthropicEvents(
      [
        reasoning("the secret bed is 4711", "signed-1"),
        words("Bed 4711."),
        call("a", "get_bed", '{"bed":"4711"}'),
      ],
      "tool_use",
    );
    const done = sse(anthropicEvents([words("ok")], "end_turn"));
    const { engine, sent } = engineWith(sse(first), done, done, done);
    const asked = await engine.step(ask());
    const again = (text: string, calls: readonly StepCall[], replay: string) =>
      engine.step(
        ask({
          messages: [
            { role: "user", text: "Show the beds" },
            { role: "assistant", text, calls, replay },
            { role: "tool", callId: "a", name: "get_bed", text: "withheld", failed: true },
          ],
        }),
      );
    const withheld = [{ id: "a", name: "get_bed", input: { bed: "withheld" } }];

    await again("Bed withheld.", withheld, replayOf(asked));
    await again("", [], "not json");
    await again("", [], '{"v":2}');

    expect(JSON.stringify(sent[1]?.body.messages)).not.toContain("4711");
    expect(JSON.stringify(sent[1]?.body.messages)).toContain("Bed withheld.");
    expect(sent).toHaveLength(4);
  });

  it("asks for no more room than its ceiling", async () => {
    const done = sse(anthropicEvents([words("ok")], "end_turn"));
    const { engine, sent } = engineWith(done, done, done);
    await engine.step(ask());
    await engine.step(ask({ maxOutputTokens: 100 }));
    await engine.step(ask({ maxOutputTokens: 1_000_000 }));
    expect(sent.map((one) => one.body.max_tokens)).toEqual([4_000, 100, 4_000]);
  });

  it("sends each step once, also when the provider says to try again", async () => {
    let requests = 0;
    const engine = piBuilderEngine(choice, {
      fetch: async () => {
        requests += 1;
        return new Response('{"error":{"message":"slow down 4711"}}', {
          status: 429,
          headers: { "retry-after": "0" },
        });
      },
    });
    const failure = await engine.step(ask()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EngineError);
    expect((failure as EngineError).failure).toBe("rate_limited");
    expect(String(failure)).not.toContain("4711");
    expect(requests).toBe(1);
  });

  it("fails when the reply is cut before its end", async () => {
    const cut = anthropicEvents([fine], "tool_use").slice(0, -1);
    await expect(engineWith(sse(cut)).engine.step(ask())).rejects.toBeInstanceOf(EngineError);
  });

  it("stops a reply that starts and then goes silent", async () => {
    const origin = await listen((_, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sse(anthropicEvents([words("Reading")], "end_turn").slice(0, 3)));
    });
    const engine = piBuilderEngine(choice, { fetch: toLocal(origin) });
    await expect(engine.step(ask({ timeoutMs: 300 }))).rejects.toBeInstanceOf(EngineError);

    const person = new AbortController();
    const cancelled = engine.step(ask({ signal: person.signal, onText: () => person.abort() }));
    await expect(cancelled).rejects.toBeInstanceOf(EngineError);
  });

  it("sends nothing that was already cancelled", async () => {
    const sent = vi.fn();
    const engine = piBuilderEngine(choice, { fetch: sent });
    await expect(engine.step(ask({ signal: AbortSignal.abort() }))).rejects.toBeInstanceOf(
      EngineError,
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("needs the workspace's own key, whatever the server has", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "key-of-the-server");
    expect(() => piBuilderEngine({ ...choice, apiKey: " " })).toThrow(EngineError);
  });
});

/** The body of a reply asking for `get_bed`, as each provider writes it. */
const ASKING: Readonly<Record<EngineProvider, string>> = {
  anthropic: sse(anthropicEvents([call("a", "get_bed", '{"bed":"north"}')], "tool_use")),
  openai: sse(
    (() => {
      const item = {
        type: "function_call",
        id: "fc_a",
        call_id: "a",
        name: "get_bed",
        arguments: '{"bed":"north"}',
        status: "completed",
      };
      return [
        { type: "response.created", response: { id: "r" } },
        { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
        { type: "response.output_item.done", output_index: 0, item },
        {
          type: "response.completed",
          response: {
            id: "r",
            status: "completed",
            usage: { input_tokens: 5, output_tokens: 7, total_tokens: 12 },
          },
        },
      ];
    })(),
  ),
  google: `data: ${JSON.stringify({
    candidates: [
      {
        content: {
          role: "model",
          parts: [
            {
              functionCall: { id: "a", name: "get_bed", args: { bed: "north" } },
              thoughtSignature: "c2lnbmVk",
            },
          ],
        },
        finishReason: "STOP",
      },
    ],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7, totalTokenCount: 12 },
  })}\n\n`,
};

describe.each(ENGINE_PROVIDERS)("the builder's step with %s", (provider) => {
  const first = engineCatalog().find((one) => one.id === provider)?.models[0]?.id ?? "";
  const own = { provider, model: first, apiKey: "key-of-the-workspace" };

  it("reads the call and sends its result back", async () => {
    const bodies: string[] = [];
    const engine = piBuilderEngine(own, {
      fetch: async (input, init) => {
        bodies.push(await new Request(input, init).text());
        return streamed(ASKING[provider]);
      },
    });
    const asked = await engine.step(ask());
    expect(toolsOf(asked).map(({ name, input }) => ({ name, input }))).toEqual([
      { name: "get_bed", input: { bed: "north" } },
    ]);
    const [called] = toolsOf(asked);
    await engine.step(
      ask({
        messages: [
          { role: "user", text: "Show the beds" },
          { role: "assistant", text: "", calls: toolsOf(asked), replay: replayOf(asked) },
          {
            role: "tool",
            callId: called?.id ?? "",
            name: "get_bed",
            text: "north: 6 of 8",
            failed: false,
          },
        ],
      }),
    );
    expect(bodies[1]).toContain("north: 6 of 8");
    if (provider === "google") expect(bodies[1]).toContain("c2lnbmVk");
    // Nothing is kept on the provider's side, where it has a switch for that.
    if (provider === "openai") expect(JSON.parse(bodies[0] ?? "{}").store).toBe(false);
  });

  it.each(["the analyst", "the builder"])(
    "gives up on a reply that starts and goes silent, for %s",
    async (caller) => {
      const origin = await listen((_, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(": waiting\n\n");
      });
      const fetch = toLocal(origin);
      const asked =
        caller === "the analyst"
          ? piEngine(own, { fetch, timeoutMs: 300 }).complete({
              instructions: "rules",
              message: "question",
            })
          : piBuilderEngine(own, { fetch }).step(ask({ timeoutMs: 300 }));
      await expect(asked).rejects.toBeInstanceOf(EngineError);
    },
  );

  it.each(["the analyst", "the builder"])("follows no redirect for %s", async (caller) => {
    const elsewhere: string[] = [];
    const other = await listen((request, response) => {
      elsewhere.push(JSON.stringify(request.headers));
      response.writeHead(401).end("{}");
    });
    const origin = await listen((_, response) => {
      response.writeHead(307, { location: `${other}/stolen` }).end();
    });
    const options = { fetch: toLocal(origin) };
    const asked =
      caller === "the analyst"
        ? piEngine(own, options).complete({ instructions: "rules", message: "question" })
        : piBuilderEngine(own, options).step(ask());
    await expect(asked).rejects.toBeInstanceOf(EngineError);
    expect(elsewhere).toEqual([]);
  });
});
