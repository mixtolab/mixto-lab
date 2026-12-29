/**
 * Ejecutar una llamada. Es el único camino: ni el servidor de la puerta ni el ciclo de un agente
 * llaman a `run` de una herramienta por su cuenta. Lo que es igual para todas vive aquí, y así una
 * herramienta no lo puede olvidar (ADR 0258). En orden:
 *
 * 1. Se lee quién llama, de nuevo en cada llamada: una llave revocada o un permiso quitado cortan
 *    la siguiente.
 * 2. Turno. Una llamada sin turno se suma a una cuenta, no deja su propia nota: si la dejara, un
 *    agente en bucle escribiría sin tope justo cuando el límite lo frena.
 * 3. La llamada queda anotada antes de hacer nada más. Si no se puede anotar, no se hace.
 *    Después, ámbito, permisos y entrada. Con cualquiera de ellos en contra, `run` no corre.
 * 4. `run`, con su plazo.
 * 5. La salida se valida, se acorta si hace falta y se avisa el corte.
 * 6. Se anota cómo terminó. Si no se puede anotar, los datos no salen.
 *
 * `runTool` no lanza: todo termina en una respuesta para el agente.
 */
import { type Logger, problemsFromZod, uuidv7 } from "@mixto/core";
import {
  scopeAllows,
  TOOL_MAX_ROWS,
  type ToolEffect,
  type ToolSource,
  toolSourcesSchema,
} from "./manifest";
import { closestNames } from "./names";
import {
  missingPermission,
  type RegisteredTool,
  type ToolCaller,
  type ToolRegistry,
} from "./registry";
import {
  errorText,
  fitReply,
  isRejection,
  jsonBytes,
  replyError,
  type ToolReply,
  type ToolReplyError,
  toolError,
} from "./reply";
import { RUNNER } from "./runner";

/** Quién llamó y a qué. */
export interface ToolCallSubject {
  /** Nulo si el agente nombró una herramienta que no existe. */
  readonly tool: string | null;
  readonly effect: ToolEffect | null;
  readonly userId: string;
  readonly workspaceId: string;
  readonly grantId: string | null;
}

/** Una llamada recién empezada, como se anota. Nunca lleva la entrada ni un valor. */
export interface ToolCallStart extends ToolCallSubject {
  readonly callId: string;
  /** Huella con llave de la entrada (`ToolHost.fingerprint`): sirve para ver repetidas. */
  readonly inputFingerprint: string;
}

export const TOOL_CALL_OUTCOMES = [
  "ok",
  /** La persona o el ámbito no alcanzan. */
  "denied",
  /** Un servicio pidió esperar. La que pasa el límite de llamadas no llega aquí: va a la cuenta. */
  "limited",
  /** La entrada está mal, o el servicio la rechazó con un motivo. */
  "rejected",
  /** Venció el plazo, o quien pidió se fue. */
  "interrupted",
  /** Salió bien, pero quien atiende al agente retuvo la respuesta (`ToolHost.holdReply`). */
  "withheld",
  /** Una falla de la app. */
  "failed",
] as const;
export type ToolCallOutcome = (typeof TOOL_CALL_OUTCOMES)[number];

export interface ToolCallEnd {
  readonly callId: string;
  readonly outcome: ToolCallOutcome;
  /** Nulo si salió bien. */
  readonly reason: string | null;
  readonly durationMs: number;
  readonly replyBytes: number;
  /** Filas de datos que salieron. */
  readonly rows: number;
  readonly cut: boolean;
  readonly sources: readonly ToolSource[];
  /** Una escritura que falló después de empezar: el borrador pudo quedar guardado. */
  readonly uncertain: boolean;
}

/** Dónde quedan anotadas las llamadas. Una que empezó y no terminó es una que se cortó. */
export interface ToolJournal {
  /**
   * Suma una llamada sin turno a la cuenta de su autorización, su herramienta y su minuto. Escribe
   * siempre sobre la misma cuenta: nunca una fila por llamada.
   */
  limited(call: ToolCallSubject): Promise<void>;
  start(call: ToolCallStart): Promise<void>;
  finish(call: ToolCallEnd): Promise<void>;
}

/** Por qué quien atiende al agente no entrega una respuesta que ya se calculó. */
export interface ToolHold {
  readonly reason: string;
  readonly message: string;
  readonly hint: string;
}

export type ToolTurn =
  | { readonly granted: true }
  | { readonly granted: false; readonly retryAfterSeconds: number };

/** Lo que pone quien atiende al agente. */
export interface ToolHost<Services> {
  /** Quién llama, leído ahora. Lanza `unauthenticated` si la autorización ya no vale. */
  caller(): Promise<ToolCaller>;
  readonly services: Services;
  readonly journal: ToolJournal;
  /** Cuenta la llamada y dice si cabe. `perMinute` es nulo si la herramienta no existe. */
  takeTurn(use: {
    readonly caller: ToolCaller;
    readonly tool: string | null;
    readonly perMinute: number | null;
  }): Promise<ToolTurn>;
  /**
   * Se pregunta con la respuesta ya lista y antes de anotar el final. Si contesta una retención, la
   * respuesta no sale: el agente recibe el motivo y la nota dice `withheld`, con lo que se leyó. No es
   * una falla de la nota, ni se loguea como tal. Es lo que deja cortar el acceso con una llamada en marcha.
   */
  holdReply?(caller: ToolCaller): Promise<ToolHold | null>;
  /** Una huella con llave: sin ella, una entrada corta se adivina probando. */
  fingerprint(text: string): string;
  /** Se corta si quien pidió se va. */
  readonly signal: AbortSignal;
  readonly logger: Logger;
}

export interface ToolOutcome {
  readonly callId: string;
  readonly reply: ToolReply;
  /** El texto exacto que se midió. Es lo que se le manda al modelo. */
  readonly text: string;
  /** Lo que se dibuja en la app. No se le manda al modelo. */
  readonly screen: unknown;
}

/** Plazo de una llamada a una herramienta que no existe: solo se cuenta, se anota y se rechaza. */
const DEFAULT_TIMEOUT_MS = 30_000;
/** Plazo propio para anotar el final: el de la llamada puede estar ya vencido. */
const FINISH_TIMEOUT_MS = 10_000;

const UNCERTAIN_HINT =
  "The draft may have been saved anyway. Read it before trying again, so it is not written twice.";

/** La espera se cortó por su señal. */
class Interrupted extends Error {}

/** Espera `work`, y deja de esperar cuando se corta la señal aunque `work` no le haga caso. */
function within<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Interrupted());
      return;
    }
    const stop = () => reject(new Interrupted());
    signal.addEventListener("abort", stop, { once: true });
    Promise.resolve()
      .then(work)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Un plazo que se puede soltar. */
function deadline(ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, release: () => clearTimeout(timer) };
}

/** Cómo quedó una llamada antes de anotarla. */
interface Settled {
  readonly outcome: ToolCallOutcome;
  readonly reply: string;
  readonly reason: string | null;
  readonly screen?: unknown;
  readonly rows?: number;
  readonly cut?: boolean;
  readonly sources?: readonly ToolSource[];
  readonly uncertain?: boolean;
}

const refused = (outcome: ToolCallOutcome, error: ToolReplyError): Settled => ({
  outcome,
  reply: errorText(error),
  reason: error.reason,
});

/** Un resultado de `run` que no cumple lo que su manifiesto promete. */
const badResult = (detail: string) => new Error(`The tool returned a bad result: ${detail}`);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function parseInput<S>(tool: RegisteredTool<S>, input: unknown, bytes: number): unknown {
  const { maxInputBytes } = tool.manifest.limits;
  if (bytes > maxInputBytes) {
    throw toolError("validation_failed", "The input is too large", {
      reason: "input_too_large",
      hint: `Send at most ${maxInputBytes} bytes.`,
    });
  }
  const parsed = tool.definition.input.safeParse(input);
  if (parsed.success) return parsed.data;
  throw toolError("validation_failed", "The input is not valid", {
    reason: "invalid_input",
    hint: "Fix each field listed in problems and call the tool again.",
    problems: problemsFromZod(parsed.error.issues, input),
  });
}

/** Valida lo que devolvió `run` contra lo que la herramienta declara, y arma la respuesta. */
function settle<S>(tool: RegisteredTool<S>, raw: unknown): Settled {
  const { manifest, definition } = tool;
  const { list, effect } = manifest;
  if (raw === null || typeof raw !== "object") throw badResult("not an object");
  const result = raw as Partial<
    Record<"output" | "total" | "rows" | "sources" | "screen", unknown>
  >;
  const output = definition.output.safeParse(result.output);
  if (!output.success) {
    const at = problemsFromZod(output.error.issues, result.output).map((p) => p.path || "/");
    throw badResult(`the output does not match its schema at ${at.slice(0, 5).join(", ")}`);
  }
  // Como va a viajar: lo que JSON no sabe decir se resuelve aquí, antes de medir.
  const data = JSON.parse(JSON.stringify(output.data)) as Record<string, unknown>;

  const listed = list ? data[list.field] : [];
  const count = Array.isArray(listed) ? listed.length : 0;
  const { total } = result;
  if (list && total !== null && !(isCount(total) && total >= count)) {
    throw badResult("total is missing or lower than the list");
  }
  const parsedSources = toolSourcesSchema.safeParse(result.sources ?? []);
  if (!parsedSources.success) throw badResult("a source is not a known kind with its id");
  const sources = parsedSources.data;
  if (effect === "read_data" && sources.length === 0) throw badResult("no sources");
  const countsRows = list?.holds === "rows";
  if (effect === "read_data" && !countsRows) {
    if (!isCount(result.rows)) throw badResult("no rows");
    if (result.rows > TOOL_MAX_ROWS) throw badResult(`more than ${TOOL_MAX_ROWS} rows`);
  }
  if (effect !== "read_data" && isCount(result.rows) && result.rows > 0) {
    throw badResult("rows in a tool that does not read data");
  }

  let screen: unknown = null;
  if (result.screen !== undefined) {
    if (!definition.screen) throw badResult("a screen that is not declared");
    const drawn = definition.screen.schema.safeParse(result.screen);
    if (!drawn.success) throw badResult("the screen does not match its schema");
    screen = drawn.data;
  }

  const fitted = fitReply(manifest, data, isCount(total) ? total : null);
  if (!fitted.fits) {
    throw toolError("validation_failed", "The reply does not fit in this tool's size limit", {
      reason: "reply_too_large",
      hint: "Ask for less: fewer columns, a narrower filter or a smaller object.",
    });
  }
  return {
    outcome: "ok",
    reply: fitted.text,
    reason: null,
    screen,
    rows: countsRows ? fitted.items : isCount(result.rows) ? result.rows : 0,
    cut: fitted.cut !== null,
    sources,
  };
}

export async function runTool<Services>(
  registry: ToolRegistry<Services>,
  call: { readonly name: string; readonly input: unknown },
  host: ToolHost<Services>,
): Promise<ToolOutcome> {
  const callId = uuidv7();
  const started = performance.now();
  const tool = registry.get(call.name);
  const write = tool?.manifest.effect === "write_draft";
  const limit = deadline(tool?.manifest.limits.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = AbortSignal.any([limit.signal, host.signal]);
  const log = host.logger.child({ callId, tool: tool?.manifest.name ?? null });
  let recorded = false;
  let running = false;

  const failed = (error: unknown): Settled => {
    if (error instanceof Interrupted) {
      const late = limit.signal.aborted;
      // Sin nota de comienzo, el registro es lo único que cuenta que la llamada existió.
      if (!recorded) log.warn("tool.interrupted_before_start", { late });
      return {
        ...refused("interrupted", {
          code: "internal",
          reason: late ? "timeout" : "cancelled",
          message: late ? "The tool took too long and was stopped" : "The call was cancelled",
          hint: running && write ? UNCERTAIN_HINT : "Ask for less, or try again later.",
        }),
        uncertain: running && write,
      };
    }
    if (isRejection(error)) {
      const outcome =
        error.code === "rate_limited"
          ? "limited"
          : error.code === "forbidden" || error.code === "unauthenticated"
            ? "denied"
            : "rejected";
      return refused(outcome, replyError(error));
    }
    log.error("tool.failed", { error });
    const uncertain = running && write;
    const reply = replyError(error);
    return {
      ...refused("failed", uncertain ? { ...reply, hint: UNCERTAIN_HINT } : reply),
      uncertain,
    };
  };

  const attempt = async (): Promise<Settled> => {
    const caller = await within(signal, () => host.caller());
    const subject: ToolCallSubject = {
      tool: tool?.manifest.name ?? null,
      effect: tool?.manifest.effect ?? null,
      userId: caller.actor.userId,
      workspaceId: caller.actor.workspaceId,
      grantId: caller.grantId,
    };
    const turn = await within(signal, () =>
      host.takeTurn({
        caller,
        tool: subject.tool,
        perMinute: tool?.manifest.limits.perMinute ?? null,
      }),
    );
    if (!turn.granted) {
      try {
        await within(signal, () => host.journal.limited(subject));
      } catch (error) {
        // No se hizo nada ni salen datos: el rechazo vale igual, y la falta queda en el registro.
        log.error("tool.not_recorded", { error, outcome: "limited" });
      }
      throw toolError("rate_limited", "Too many calls", {
        reason: "too_many_calls",
        hint: "Wait before calling again.",
        retryAfterSeconds: turn.retryAfterSeconds,
      });
    }

    const input = call.input === undefined ? {} : call.input;
    const inputText = JSON.stringify(input) ?? "null";
    const start = { callId, ...subject, inputFingerprint: host.fingerprint(inputText) };
    await within(signal, () => host.journal.start(start));
    recorded = true;

    if (!tool) {
      const names = registry.offered(caller).map((offered) => offered.name);
      throw toolError("not_found", "There is no tool with that name", {
        reason: "unknown_tool",
        hint: "List the tools again and use one of their names.",
        suggestions: closestNames(call.name, names),
      });
    }
    const { manifest } = tool;
    if (!scopeAllows(caller.scope, manifest.effect)) {
      throw toolError("forbidden", "This authorization does not include that kind of tool", {
        reason: "missing_scope",
        hint: "Ask the person to authorize this agent with a wider scope.",
      });
    }
    const missing = missingPermission(caller.actor, manifest);
    if (missing !== null) {
      throw toolError("forbidden", `This person does not have the permission ${missing}`, {
        reason: "missing_permission",
        hint: "Tell the person. Someone who manages members can grant it.",
      });
    }
    const parsed = parseInput(tool, input, jsonBytes(inputText));
    const run = registry[RUNNER](manifest.name);
    if (!run) throw new Error(`The registry has no runner for "${manifest.name}"`);
    running = true;
    const result = await within(signal, () =>
      run(parsed, {
        actor: caller.actor,
        services: host.services,
        signal,
        maxItems: manifest.limits.maxItems,
        callId,
      }),
    );
    let ready: Settled;
    try {
      ready = settle(tool, result);
    } catch (error) {
      // La escritura ya se hizo: que la respuesta no quepa no la deshace, y hay que decirlo.
      if (write && isRejection(error)) throw badResult(error.message);
      throw error;
    }
    const hold = await within(signal, async () => host.holdReply?.(caller) ?? null);
    if (hold === null) return ready;
    // Lo leído queda anotado; lo que sale es el motivo. Una escritura ya se hizo: se dice.
    return {
      ...ready,
      ...refused("withheld", {
        code: "forbidden",
        reason: hold.reason,
        message: hold.message,
        hint: write ? `${hold.hint} ${UNCERTAIN_HINT}` : hold.hint,
      }),
      screen: null,
      uncertain: write,
    };
  };

  let settled: Settled;
  try {
    settled = await attempt();
  } catch (error) {
    settled = failed(error);
  } finally {
    limit.release();
  }

  if (recorded) {
    const end: ToolCallEnd = {
      callId,
      outcome: settled.outcome,
      reason: settled.reason,
      durationMs: Math.round(performance.now() - started),
      replyBytes: jsonBytes(settled.reply),
      rows: settled.rows ?? 0,
      cut: settled.cut ?? false,
      sources: settled.sources ?? [],
      uncertain: settled.uncertain ?? false,
    };
    const finish = deadline(FINISH_TIMEOUT_MS);
    try {
      await within(finish.signal, () => host.journal.finish(end));
    } catch (error) {
      log.error("tool.not_recorded", { error, outcome: end.outcome });
      // Sin nota no salen datos. Un rechazo no los lleva: sale igual.
      if (settled.outcome === "ok") {
        settled = refused("failed", {
          ...replyError(null),
          ...(write ? { hint: UNCERTAIN_HINT } : {}),
        });
      }
    } finally {
      finish.release();
    }
  }
  return {
    callId,
    reply: JSON.parse(settled.reply) as ToolReply,
    text: settled.reply,
    screen: settled.screen ?? null,
  };
}
