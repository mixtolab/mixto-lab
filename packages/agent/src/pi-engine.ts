/**
 * The engine over `pi-ai`. **The only file that imports it** (F5a, task 12).
 *
 * The library would take a key from the server's environment when given none. That must never
 * happen: each workspace pays for its own. So the key is required here, and the library is given
 * an environment with nothing in it. The providers' own libraries below it read the environment
 * by themselves (an organization, a project, extra headers), so what leaves is checked once more
 * at the last step (`guardedFetch`).
 */
import {
  type AssistantMessage,
  createModels,
  type Message,
  type Model,
  type MutableModels,
  type Tool,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import {
  type AnalystEngine,
  ENGINE_PROVIDERS,
  type EngineCatalog,
  type EngineChoice,
  EngineError,
  type EngineFailure,
  type EngineProvider,
  type EngineUsage,
} from "./engine";
import type {
  BuilderEngine,
  StepCall,
  StepMessage,
  StepRejection,
  StepReply,
  StepRequest,
  StepTool,
} from "./step";

const NAMES: Readonly<Record<EngineProvider, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

/** Room for a short reply, and for the thinking some models do before it. */
const MAX_OUTPUT_TOKENS = 4_000;
const TIMEOUT_MS = 60_000;
/** A step of the builder, unless its caller allows another time. */
const STEP_TIMEOUT_MS = 60_000;

let collection: MutableModels | undefined;

function models(): MutableModels {
  if (collection === undefined) {
    collection = createModels({
      authContext: { env: async () => undefined, fileExists: async () => false },
    });
    collection.setProvider(anthropicProvider());
    collection.setProvider(openaiProvider());
    collection.setProvider(googleProvider());
  }
  return collection;
}

/** The providers and the models each offers today, as the library lists them. */
export function engineCatalog(): readonly EngineCatalog[] {
  return ENGINE_PROVIDERS.map((id) => ({
    id,
    name: NAMES[id],
    models: models()
      .getModels(id)
      .map((model) => ({ id: model.id, name: model.name })),
  }));
}

export function isKnownModel(provider: string, model: string): boolean {
  return (
    ENGINE_PROVIDERS.some((one) => one === provider) &&
    models().getModel(provider, model) !== undefined
  );
}

/** The headers a request may carry. Any other one came from the server's environment. */
const HEADERS =
  /^(accept|content-type|user-agent|anthropic-(version|beta|dangerous-direct-browser-access)|x-goog-api-client|x-stainless-.+)$/;

/** Where each provider reads the key from. */
const KEY_HEADER: Readonly<Record<EngineProvider, (key: string) => readonly [string, string]>> = {
  anthropic: (key) => ["x-api-key", key],
  openai: (key) => ["authorization", `Bearer ${key}`],
  google: (key) => ["x-goog-api-key", key],
};

/**
 * The last step before the network: the request goes to the provider's own address, with the
 * workspace's key and with no header that is not named here.
 */
function guardedFetch(
  choice: EngineChoice,
  baseUrl: string,
  send: typeof fetch = globalThis.fetch,
): typeof fetch {
  const { origin } = new URL(baseUrl);
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    if (new URL(request?.url ?? String(input)).origin !== origin) {
      throw new EngineError("unavailable");
    }
    const headers = new Headers();
    for (const [name, value] of new Headers(init?.headers ?? request?.headers)) {
      if (HEADERS.test(name)) headers.set(name, value);
    }
    headers.set(...KEY_HEADER[choice.provider](choice.apiKey));
    // A redirect is not followed: `fetch` would take the key and the body to whatever origin it
    // names, past the check above. It drops `authorization` on the way, not the other key headers.
    return send(input, { ...init, headers, redirect: "error" });
  };
}

const failureOf = (message: string): EngineFailure => {
  if (/\b(401|403)\b|api[ _-]?key|authentication|permission/i.test(message)) return "key_rejected";
  if (/\b429\b|rate.?limit|quota/i.test(message)) return "rate_limited";
  return "unavailable";
};

/** The model to call with the workspace's own key: without either nothing is sent. */
function modelOf(choice: EngineChoice): Model<string> {
  if (choice.apiKey.trim() === "") throw new EngineError("key_rejected");
  const model: Model<string> | undefined = models().getModel(choice.provider, choice.model);
  if (model === undefined) throw new EngineError("unavailable");
  return model;
}

export function piEngine(
  choice: EngineChoice,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): AnalystEngine {
  const model = modelOf(choice);
  return {
    async complete({ instructions, message, signal: cancelled }) {
      // The library's own timeout stops counting once the reply starts to arrive.
      const deadline = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
      const signal = cancelled === undefined ? deadline : AbortSignal.any([deadline, cancelled]);
      const reply = await models()
        .completeSimple(
          model,
          {
            systemPrompt: instructions,
            messages: [{ role: "user", content: message, timestamp: Date.now() }],
          },
          {
            apiKey: choice.apiKey,
            maxTokens: Math.min(MAX_OUTPUT_TOKENS, model.maxTokens),
            maxRetries: 1,
            signal,
            fetch: guardedFetch(choice, model.baseUrl, options.fetch),
          },
        )
        .catch((error: unknown) => {
          throw new EngineError(failureOf(String(error)));
        });
      if (reply.stopReason === "error" || reply.stopReason === "aborted") {
        throw new EngineError(failureOf(reply.errorMessage ?? ""));
      }
      const text = reply.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
      return {
        text: text.join(""),
        complete: reply.stopReason !== "length",
        usage: {
          inputTokens: reply.usage.input,
          outputTokens: reply.usage.output,
          costUsd: reply.usage.cost.total,
        },
      };
    },
  };
}

const NO_USAGE: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** What `replay` holds: the reply as the library had it, and what it said. */
interface Replay {
  readonly v: 1;
  readonly provider: string;
  readonly model: string;
  readonly content: AssistantMessage["content"];
}

const textOf = (content: AssistantMessage["content"]): string =>
  content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

const callsOf = (content: AssistantMessage["content"]): StepCall[] =>
  content.flatMap((part) =>
    part.type === "toolCall" ? [{ id: part.id, name: part.name, input: part.arguments }] : [],
  );

const said = (text: string, calls: readonly StepCall[]): string =>
  JSON.stringify([text, calls.map(({ id, name, input }) => [id, name, input])]);

/**
 * The content to send back for a reply. Its `replay` is used only if it is from this model and says
 * what the message says: a text or a call that was changed since (a sample taken out) must not
 * travel again inside it.
 */
function assistantContent(
  message: Extract<StepMessage, { role: "assistant" }>,
  model: Model<string>,
): AssistantMessage["content"] {
  if (message.replay !== undefined) {
    let replay: Partial<Replay> | null = null;
    try {
      replay = JSON.parse(message.replay);
    } catch {
      // Not ours: what the message says is sent.
    }
    if (
      replay?.v === 1 &&
      replay.provider === model.provider &&
      replay.model === model.id &&
      Array.isArray(replay.content) &&
      said(textOf(replay.content), callsOf(replay.content)) === said(message.text, message.calls)
    ) {
      return replay.content;
    }
  }
  return [
    ...(message.text === "" ? [] : [{ type: "text" as const, text: message.text }]),
    ...message.calls.map(({ id, name, input }) => ({
      type: "toolCall" as const,
      id,
      name,
      arguments: input as ToolCall["arguments"],
    })),
  ];
}

function wireMessage(message: StepMessage, model: Model<string>): Message {
  const timestamp = Date.now();
  if (message.role === "user") return { role: "user", content: message.text, timestamp };
  if (message.role === "tool") {
    return {
      role: "toolResult",
      toolCallId: message.callId,
      toolName: message.name,
      content: [{ type: "text", text: message.text }],
      isError: message.failed,
      timestamp,
    };
  }
  return {
    role: "assistant",
    content: assistantContent(message, model),
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: NO_USAGE,
    stopReason: message.calls.length > 0 ? "toolUse" : "stop",
    timestamp,
  };
}

const wireTool = (tool: StepTool): Tool => ({
  name: tool.name,
  description: tool.description,
  parameters: tool.inputSchema,
});

/** `finished` holds where in the content are the calls the library saw through to their end. */
function rejectionOf(
  reply: AssistantMessage,
  offered: ReadonlySet<string>,
  finished: ReadonlySet<number>,
): StepRejection | null {
  const ids = new Set<string>();
  let calls = 0;
  for (const [index, part] of reply.content.entries()) {
    if (part.type !== "toolCall") continue;
    calls += 1;
    // A call cut off in the middle keeps whatever could be read of its input: it looks whole.
    if (!finished.has(index)) return "incomplete";
    if (part.argumentsError !== undefined) return "bad_input";
    if (!offered.has(part.name)) return "unknown_tool";
    if (part.id === "" || ids.has(part.id)) return "duplicate_id";
    ids.add(part.id);
  }
  return calls > 0 === (reply.stopReason === "toolUse") ? null : "incomplete";
}

function stepReply(
  reply: AssistantMessage,
  model: Model<string>,
  offered: ReadonlySet<string>,
  finished: ReadonlySet<number>,
): StepReply {
  const text = textOf(reply.content);
  // The provider counts apart what it read from its cache and wrote to it: a budget needs all.
  const usage: EngineUsage = {
    inputTokens: reply.usage.input + reply.usage.cacheRead + reply.usage.cacheWrite,
    outputTokens: reply.usage.output,
    costUsd: reply.usage.cost.total,
  };
  const replay = JSON.stringify({
    v: 1,
    provider: model.provider,
    model: model.id,
    content: reply.content,
  } satisfies Replay);
  // Out of room, whatever it was asking for is not whole: the text is all there is to keep.
  if (reply.stopReason === "length") return { stop: "length", text, usage, replay };
  const reason = rejectionOf(reply, offered, finished);
  if (reason !== null) return { stop: "rejected", reason, text, usage };
  const calls = callsOf(reply.content);
  return calls.length === 0
    ? { stop: "done", text, usage, replay }
    : { stop: "tools", text, calls, usage, replay };
}

export function piBuilderEngine(
  choice: EngineChoice,
  options: { fetch?: typeof fetch } = {},
): BuilderEngine {
  const model = modelOf(choice);
  return {
    async step(request: StepRequest) {
      // The library's own timeout stops counting once the reply starts to arrive.
      const deadline = AbortSignal.timeout(request.timeoutMs ?? STEP_TIMEOUT_MS);
      const abandoned = new AbortController();
      const signal = AbortSignal.any([
        deadline,
        abandoned.signal,
        ...(request.signal === undefined ? [] : [request.signal]),
      ]);
      const finished = new Set<number>();
      let reply: AssistantMessage | undefined;
      try {
        signal.throwIfAborted();
        const stream = models().streamSimple(
          model,
          {
            systemPrompt: request.instructions,
            messages: request.messages.map((message) => wireMessage(message, model)),
            tools: request.tools.map(wireTool),
          },
          {
            apiKey: choice.apiKey,
            maxTokens: Math.max(
              1,
              Math.min(
                request.maxOutputTokens ?? MAX_OUTPUT_TOKENS,
                MAX_OUTPUT_TOKENS,
                model.maxTokens,
              ),
            ),
            // Each attempt is reserved and counted by whoever holds the loop, so none is hidden.
            maxRetries: 0,
            signal,
            fetch: guardedFetch(choice, model.baseUrl, options.fetch),
          },
        );
        for await (const event of stream) {
          if (event.type === "text_delta") request.onText?.(event.delta);
          else if (event.type === "toolcall_end") finished.add(event.contentIndex);
          else if (event.type === "done") reply = event.message;
          else if (event.type === "error") reply = event.error;
        }
      } catch (error) {
        // Whoever was reading the text failed: the request is not left running.
        abandoned.abort();
        if (error instanceof EngineError) throw error;
        throw new EngineError(failureOf(String(error)));
      }
      if (reply === undefined || signal.aborted) throw new EngineError("unavailable");
      if (reply.stopReason === "error" || reply.stopReason === "aborted") {
        throw new EngineError(failureOf(reply.errorMessage ?? ""));
      }
      return stepReply(reply, model, new Set(request.tools.map((tool) => tool.name)), finished);
    },
  };
}
