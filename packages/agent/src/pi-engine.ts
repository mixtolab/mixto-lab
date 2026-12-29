/**
 * The engine over `pi-ai`. **The only file that imports it** (F5a, task 12).
 *
 * The library would take a key from the server's environment when given none. That must never
 * happen: each workspace pays for its own. So the key is required here, and the library is given
 * an environment with nothing in it. The providers' own libraries below it read the environment
 * by themselves (an organization, a project, extra headers), so what leaves is checked once more
 * at the last step (`guardedFetch`).
 */
import { createModels, type Model, type MutableModels } from "@earendil-works/pi-ai";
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
} from "./engine";

const NAMES: Readonly<Record<EngineProvider, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

/** Room for a short reply, and for the thinking some models do before it. */
const MAX_OUTPUT_TOKENS = 4_000;
const TIMEOUT_MS = 60_000;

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
    return send(input, { ...init, headers });
  };
}

const failureOf = (message: string): EngineFailure => {
  if (/\b(401|403)\b|api[ _-]?key|authentication|permission/i.test(message)) return "key_rejected";
  if (/\b429\b|rate.?limit|quota/i.test(message)) return "rate_limited";
  return "unavailable";
};

export function piEngine(
  choice: EngineChoice,
  options: { fetch?: typeof fetch } = {},
): AnalystEngine {
  if (choice.apiKey.trim() === "") throw new EngineError("key_rejected");
  const model: Model<string> | undefined = models().getModel(choice.provider, choice.model);
  if (model === undefined) throw new EngineError("unavailable");
  return {
    async complete({ instructions, message, signal }) {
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
            timeoutMs: TIMEOUT_MS,
            maxRetries: 1,
            ...(signal === undefined ? {} : { signal }),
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
